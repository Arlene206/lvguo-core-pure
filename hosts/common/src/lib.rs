//! 宿主共享基础模块：
//! 1. 单文件 Core 动态库加载器（`core_hot/` 与内置基线比较版本，取较新者；崩溃保护自动回退基线）；
//! 2. 编译期内嵌 `web-ui` 静态资源对外暴露 C-ABI 回调。

use libloading::Library;
use serde_json::Value;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int};
use std::path::{Path, PathBuf};

include!(concat!(env!("OUT_DIR"), "/embedded_web_ui.rs"));

/// 宿主期望的 Core C-ABI 主版本号；热更库 ABI 不一致时拒绝加载并自动回退。
pub const EXPECTED_ABI_VERSION: u32 = 1;

pub type AssetCallback = extern "C" fn(
    path: *const c_char,
    out_ptr: *mut *const u8,
    out_len: *mut usize,
    out_mime: *mut *const c_char,
) -> c_int;

pub type NativePlayCallback =
    extern "C" fn(payload_json: *const c_char, out_buf: *mut c_char, out_cap: usize) -> c_int;

type FnAbiVer = unsafe extern "C" fn() -> u32;
type FnVersion = unsafe extern "C" fn() -> *const c_char;
type FnStr1 = unsafe extern "C" fn(*const c_char) -> *mut c_char;
type FnStr2 = unsafe extern "C" fn(*const c_char, *const c_char) -> *mut c_char;
type FnStr3 = unsafe extern "C" fn(*const c_char, *const c_char, *const c_char) -> *mut c_char;
type FnRegAsset = unsafe extern "C" fn(Option<AssetCallback>) -> c_int;
type FnRegPlay = unsafe extern "C" fn(Option<NativePlayCallback>) -> c_int;
type FnVoid = unsafe extern "C" fn();
type FnFree = unsafe extern "C" fn(*mut c_char);

/// 热更新暂存文件（Windows 正在运行的 DLL 无法覆盖）。
#[cfg(target_os = "windows")]
fn staged_next_path(hot: &Path) -> PathBuf {
    let stem = hot.file_stem().and_then(|s| s.to_str()).unwrap_or("lvguo_core");
    let ext = hot.extension().and_then(|s| s.to_str()).unwrap_or("");
    let name = if ext.is_empty() { format!("{stem}.next") } else { format!("{stem}.next.{ext}") };
    hot.with_file_name(name)
}

/// 当前平台 Core 动态库标准文件名。
pub fn core_filename() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "lvguo_core.dll"
    }
    #[cfg(target_os = "macos")]
    {
        "liblvguo_core.dylib"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        "liblvguo_core.so"
    }
}

/// 统一供给 Core 内嵌 HTTP 服务的 C-ABI 静态资产查找函数（零额外堆分配）。
#[allow(clippy::not_unsafe_ptr_arg_deref)]
pub extern "C" fn embedded_asset_callback(
    path_ptr: *const c_char,
    out_ptr: *mut *const u8,
    out_len: *mut usize,
    out_mime: *mut *const c_char,
) -> c_int {
    if path_ptr.is_null() || out_ptr.is_null() || out_len.is_null() || out_mime.is_null() {
        return 0;
    }
    let req_path = unsafe { CStr::from_ptr(path_ptr) }.to_string_lossy();
    if let Some((bytes, mime_z)) = lookup_embedded_asset(req_path.as_ref()) {
        unsafe {
            *out_ptr = bytes.as_ptr();
            *out_len = bytes.len();
            *out_mime = mime_z.as_ptr() as *const c_char;
        }
        return 1;
    }
    0
}

/// 已加载并完成初始化的 Core 动态库句柄。
pub struct LoadedCore {
    _lib: Library,
    loaded_path: PathBuf,
    is_hot: bool,
    version: String,
    fn_call: FnStr2,
    fn_start_http: FnStr3,
    fn_reg_asset: Option<FnRegAsset>,
    fn_reg_native_player: Option<FnRegPlay>,
    fn_shutdown: FnVoid,
    fn_free: FnFree,
}

impl LoadedCore {
    /// 按顺序尝试加载单个 Core 动态库（热更新版优先，带崩溃保护自动回退内置基线版）。
    pub fn open_and_init(
        data_dir: &Path,
        host_kind: &str,
        update_mode: Option<&str>,
        custom_update_url: Option<&str>,
        explicit_core_path: Option<&Path>,
    ) -> Result<Self, String> {
        let mut init_obj = serde_json::json!({
            "dataDir": data_dir.to_string_lossy(),
            "hostKind": host_kind,
            "appVersion": env!("CARGO_PKG_VERSION"),
        });
        if let Some(m) = update_mode {
            if !m.trim().is_empty() {
                init_obj["updateMode"] = Value::String(m.trim().to_string());
            }
        }
        if let Some(u) = custom_update_url {
            if !u.trim().is_empty() {
                init_obj["customUpdateUrl"] = Value::String(u.trim().to_string());
            }
        }
        let init_json = init_obj.to_string();

        if let Some(p) = explicit_core_path {
            return Self::try_load_single(p, false, &init_json);
        }

        let filename = core_filename();
        #[allow(unused_mut)]
        let mut hot_path = data_dir.join("core_hot").join(filename);
        #[cfg(target_os = "windows")]
        {
            let next = staged_next_path(&hot_path);
            if next.is_file() && std::fs::rename(&next, &hot_path).is_err() {
                hot_path = next;
            }
        }
        let attempt_flag = hot_path.with_extension("attempt");

        // 先找宿主同目录 / 系统路径下的基线 core，并读取版本用于和热更 core 比较。
        let mut candidates = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join(filename));
                candidates.push(dir.join("lib").join(filename));
                #[cfg(target_os = "macos")]
                if let Some(contents) = dir.parent() {
                    candidates.push(contents.join("Frameworks").join(filename));
                }
            }
        }
        candidates.push(PathBuf::from(filename));

        let mut baseline: Option<(PathBuf, String)> = None;
        let mut errs = Vec::new();
        for c in candidates {
            if c.is_file() || c == Path::new(filename) {
                match Self::probe_version(&c) {
                    Ok(ver) => {
                        baseline = Some((c, ver));
                        break;
                    }
                    Err(e) => errs.push(format!("{}: {e}", c.display())),
                }
            }
        }

        // 热更文件只有在“比基线更新”时才允许覆盖；旧版本/同版本直接清理。
        if hot_path.is_file() {
            if attempt_flag.exists() {
                eprintln!("[lvguo-core] 上次热更启动未完成，清理并加载内置基线");
                let _ = std::fs::remove_file(&hot_path);
                let _ = std::fs::remove_file(&attempt_flag);
            } else {
                match Self::probe_version(&hot_path) {
                    Ok(hot_ver) => {
                        let base_ver = baseline
                            .as_ref()
                            .map(|(_, v)| v.as_str())
                            .unwrap_or("");
                        let use_hot = base_ver.is_empty() || is_version_newer(&hot_ver, base_ver);
                        if use_hot {
                            let _ = std::fs::write(&attempt_flag, b"1");
                            match Self::try_load_single(&hot_path, true, &init_json) {
                                Ok(loaded) => {
                                    if base_ver.is_empty() {
                                        eprintln!(
                                            "[lvguo-core] 未找到内置基线，加载热更核心 {hot_ver}"
                                        );
                                    } else {
                                        eprintln!(
                                            "[lvguo-core] 热更 {hot_ver} > 内置 {base_ver}，加载热更核心"
                                        );
                                    }
                                    let _ = std::fs::remove_file(&attempt_flag);
                                    return Ok(loaded);
                                }
                                Err(e) => {
                                    eprintln!(
                                        "[lvguo-core] 热更加载失败：{e}，清理并加载内置基线"
                                    );
                                    let _ = std::fs::remove_file(&hot_path);
                                    let _ = std::fs::remove_file(&attempt_flag);
                                }
                            }
                        } else {
                            eprintln!(
                                "[lvguo-core] 热更 {hot_ver} <= 内置 {base_ver}，清理热更并加载内置基线"
                            );
                            let _ = std::fs::remove_file(&hot_path);
                            let _ = std::fs::remove_file(&attempt_flag);
                        }
                    }
                    Err(e) => {
                        eprintln!("[lvguo-core] 热更版本读取失败：{e}，改用内置基线");
                    }
                }
            }
        }

        // 加载基线；若没有基线（例如纯热更部署），再尝试热更文件。
        if let Some((path, _)) = baseline {
            match Self::try_load_single(&path, false, &init_json) {
                Ok(loaded) => {
                    eprintln!("[lvguo-core] 加载内置基线：{}", path.display());
                    return Ok(loaded);
                }
                Err(e) => errs.push(format!("{}: {e}", path.display())),
            }
        }
        if hot_path.is_file() {
            eprintln!("[lvguo-core] 内置基线不可用，尝试加载热更核心");
            let _ = std::fs::write(&attempt_flag, b"1");
            match Self::try_load_single(&hot_path, true, &init_json) {
                Ok(loaded) => {
                    eprintln!("[lvguo-core] 加载热更核心：{}", hot_path.display());
                    let _ = std::fs::remove_file(&attempt_flag);
                    return Ok(loaded);
                }
                Err(e) => {
                    errs.push(format!("{}: {e}", hot_path.display()));
                    let _ = std::fs::remove_file(&hot_path);
                    let _ = std::fs::remove_file(&attempt_flag);
                }
            }
        }
        Err(format!("[lvguo-core] 未能加载 {filename}：{}", errs.join("; ")))
    }

    /// 只读取 ABI/版本符号，不执行 core 初始化；用于在加载前比较基线版与热更版。
    fn probe_version(path: &Path) -> Result<String, String> {
        let lib = unsafe { Library::new(path) }.map_err(|e| format!("打开动态库失败: {e}"))?;

        let abi_ver: u32 = unsafe {
            let f: libloading::Symbol<FnAbiVer> = lib
                .get(b"lvguo_core_abi_version\0")
                .map_err(|e| format!("缺少 ABI 版本符号: {e}"))?;
            f()
        };
        if abi_ver != EXPECTED_ABI_VERSION {
            return Err(format!(
                "ABI 版本不兼容（核心 ABI v{abi_ver}，宿主期望 v{EXPECTED_ABI_VERSION}）"
            ));
        }

        let version = unsafe {
            let f: libloading::Symbol<FnVersion> = lib
                .get(b"lvguo_core_version\0")
                .map_err(|e| format!("缺少版本符号: {e}"))?;
            CStr::from_ptr(f()).to_string_lossy().into_owned()
        };
        Ok(version)
    }

    fn try_load_single(path: &Path, is_hot: bool, init_json: &str) -> Result<Self, String> {
        let lib = unsafe { Library::new(path) }.map_err(|e| format!("打开动态库失败: {e}"))?;

        let abi_ver: u32 = unsafe {
            let f: libloading::Symbol<FnAbiVer> = lib
                .get(b"lvguo_core_abi_version\0")
                .map_err(|e| format!("缺少 ABI 版本符号: {e}"))?;
            f()
        };
        if abi_ver != EXPECTED_ABI_VERSION {
            return Err(format!(
                "ABI 版本不兼容（核心 ABI v{abi_ver}，宿主期望 v{EXPECTED_ABI_VERSION}）"
            ));
        }

        let version = unsafe {
            let f: libloading::Symbol<FnVersion> = lib
                .get(b"lvguo_core_version\0")
                .map_err(|e| format!("缺少版本符号: {e}"))?;
            CStr::from_ptr(f()).to_string_lossy().into_owned()
        };

        let fn_free: FnFree = unsafe {
            *lib.get::<FnFree>(b"lvguo_free\0")
                .map_err(|e| format!("缺少 lvguo_free 符号: {e}"))?
        };
        let fn_init: FnStr1 = unsafe {
            *lib.get::<FnStr1>(b"lvguo_init\0")
                .map_err(|e| format!("缺少 lvguo_init 符号: {e}"))?
        };
        let fn_call: FnStr2 = unsafe {
            *lib.get::<FnStr2>(b"lvguo_call\0")
                .map_err(|e| format!("缺少 lvguo_call 符号: {e}"))?
        };
        let fn_start_http: FnStr3 = unsafe {
            *lib.get::<FnStr3>(b"lvguo_start_http\0")
                .map_err(|e| format!("缺少 lvguo_start_http 符号: {e}"))?
        };
        let fn_shutdown: FnVoid = unsafe {
            *lib.get::<FnVoid>(b"lvguo_shutdown\0")
                .map_err(|e| format!("缺少 lvguo_shutdown 符号: {e}"))?
        };
        let fn_reg_asset = unsafe {
            lib.get::<FnRegAsset>(b"lvguo_register_asset_provider\0")
                .ok()
                .map(|s| *s)
        };
        let fn_reg_native_player = unsafe {
            lib.get::<FnRegPlay>(b"lvguo_register_native_player\0")
                .ok()
                .map(|s| *s)
        };

        let c_init = CString::new(init_json).map_err(|e| e.to_string())?;
        let raw_ptr = unsafe { fn_init(c_init.as_ptr()) };
        let resp_str = take_c_string(raw_ptr, fn_free)?;
        let resp: Value =
            serde_json::from_str(&resp_str).map_err(|e| format!("解析初始化响应失败: {e}"))?;
        if resp["ok"].as_bool() != Some(true) {
            return Err(resp["error"]
                .as_str()
                .unwrap_or("核心初始化失败")
                .to_string());
        }

        Ok(Self {
            _lib: lib,
            loaded_path: path.to_path_buf(),
            is_hot,
            version,
            fn_call,
            fn_start_http,
            fn_reg_asset,
            fn_reg_native_player,
            fn_shutdown,
            fn_free,
        })
    }

    pub fn loaded_path(&self) -> &Path {
        &self.loaded_path
    }

    pub fn is_hot_loaded(&self) -> bool {
        self.is_hot
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    /// 注入内嵌静态前端资产回调。
    pub fn register_embedded_assets(&self) -> bool {
        if let Some(f) = self.fn_reg_asset {
            unsafe { f(Some(embedded_asset_callback)) == 1 }
        } else {
            false
        }
    }

    /// 注入原生播放回调（PC 端专用）。
    pub fn register_native_player(&self, cb: NativePlayCallback) -> bool {
        if let Some(f) = self.fn_reg_native_player {
            unsafe { f(Some(cb)) == 1 }
        } else {
            false
        }
    }

    /// 调用 Core 业务接口。
    pub fn call(&self, action: &str, params: Value) -> Result<Value, String> {
        let c_act = CString::new(action).map_err(|e| e.to_string())?;
        let c_par = CString::new(params.to_string()).map_err(|e| e.to_string())?;
        let ptr = unsafe { (self.fn_call)(c_act.as_ptr(), c_par.as_ptr()) };
        let s = take_c_string(ptr, self.fn_free)?;
        let v: Value = serde_json::from_str(&s).map_err(|e| e.to_string())?;
        if v["ok"].as_bool() == Some(true) {
            Ok(v["data"].clone())
        } else {
            Err(v["error"].as_str().unwrap_or("调用失败").to_string())
        }
    }

    /// 启动核心内嵌 HTTP 服务并返回 `http://addr`。
    pub fn start_http(&self, bind_addr: &str, caps_json: &str) -> Result<String, String> {
        let c_bind = CString::new(bind_addr).map_err(|e| e.to_string())?;
        let c_dir = CString::new("").unwrap();
        let c_caps = CString::new(caps_json).map_err(|e| e.to_string())?;
        let ptr = unsafe { (self.fn_start_http)(c_bind.as_ptr(), c_dir.as_ptr(), c_caps.as_ptr()) };
        let s = take_c_string(ptr, self.fn_free)?;
        let v: Value = serde_json::from_str(&s).map_err(|e| e.to_string())?;
        if v["ok"].as_bool() == Some(true) {
            Ok(v["data"]["baseUrl"]
                .as_str()
                .unwrap_or("")
                .to_string())
        } else {
            Err(v["error"]
                .as_str()
                .unwrap_or("启动 HTTP 服务失败")
                .to_string())
        }
    }
}

impl Drop for LoadedCore {
    fn drop(&mut self) {
        unsafe {
            (self.fn_shutdown)();
        }
    }
}

/// 比较语义化版本号（只取 major.minor.patch，忽略 pre-release/build 后缀）。
fn version_parts(v: &str) -> (u64, u64, u64) {
    let head = v
        .trim()
        .split(['-', '+'])
        .next()
        .unwrap_or("")
        .trim_start_matches('v');
    let mut it = head.split('.');
    let major = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let minor = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let patch = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor, patch)
}

fn is_version_newer(candidate: &str, current: &str) -> bool {
    version_parts(candidate) > version_parts(current)
}

fn take_c_string(ptr: *mut c_char, free_fn: FnFree) -> Result<String, String> {
    if ptr.is_null() {
        return Err("核心返回空指针".into());
    }
    let text = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
    unsafe {
        free_fn(ptr);
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::is_version_newer;

    #[test]
    fn hot_core_only_wins_when_newer() {
        assert!(is_version_newer("1.1.1", "1.0.1"));
        assert!(!is_version_newer("1.0.1", "1.1.1"));
        assert!(!is_version_newer("1.1.1", "1.1.1"));
        assert!(is_version_newer("v1.2.0", "1.1.9"));
        assert!(!is_version_newer("1.1", "1.1.0"));
    }
}
