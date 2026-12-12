//! 核心内置基线配置与初始化参数定义。
//!
//! 所有接口基线与路由均编译内置在单个 core 二进制内部，不依赖外置配置文件即可独立运行。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 对外稳定的 C-ABI 版本号；仅当导出函数签名产生破坏性变更时递增。
pub const CORE_ABI_VERSION: u32 = 1;

/// 当前 Core 版本号（默认来自 Cargo.toml，打 `core-v*` 标签时可通过 `LVGUO_CORE_VERSION` 覆盖）。
pub const CORE_VERSION: &str = match option_env!("LVGUO_CORE_VERSION") {
    Some(v) => {
        if v.is_empty() {
            env!("CARGO_PKG_VERSION")
        } else {
            v
        }
    }
    None => env!("CARGO_PKG_VERSION"),
};

/// 默认官方 Core 单文件更新源地址。
pub const DEFAULT_CORE_UPDATE_URL: &str = "https://update.pengfei.ink/api/v1/core/check";

/// 默认官方客户端安装包检查更新地址（Web/PC 桌面端）。
pub const DEFAULT_APP_UPDATE_URL: &str = "https://update.pengfei.ink/api/v1/desktop/check";

/// 默认播放链路端点常量（内置基线，无需外部 JSON）。
pub const LEGACY_MOBILE_ENDPOINT: &str =
    "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/v1/";
pub const DYNAMIC_MULTI_ENDPOINT_PREFIX: &str =
    "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model";
pub const MINI_REEL_SINGLE_ENDPOINT: &str =
    "https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/";
pub const VIDEO_TAB_SINGLE_ENDPOINT: &str =
    "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/video_tab/video_model/v1/";

/// 更新渠道插槽模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannelMode {
    /// 默认接入官方更新服务。
    #[default]
    Default,
    /// 自建更新源：只要返回符合 UPDATE_SPEC 规范的 JSON 即可完成单文件热更。
    Custom,
    /// 完全关闭网络更新，纯离线独立运行。
    Disabled,
}

/// Core 初始化配置（由宿主在调用 lvguo_init 时以 JSON 传入，可全部省略走默认值）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreInitConfig {
    /// 本地数据目录（设备注册信息、登录凭证、本地历史与热更 core 缓存所在目录）。
    #[serde(default)]
    pub data_dir: String,
    /// 宿主类型标识（web / pc / android-tv / custom），用于状态展示与运行时线程调优。
    #[serde(default)]
    pub host_kind: String,
    /// 更新渠道模式：default / custom / disabled。
    #[serde(default)]
    pub update_mode: Option<UpdateChannelMode>,
    /// 自建更新源 URL（仅 update_mode = custom 时生效）。
    #[serde(default)]
    pub custom_update_url: String,
    /// 是否允许低功耗模式（Android TV 默认更节省内存与线程）。
    #[serde(default)]
    pub low_memory: bool,
    /// 宿主客户端版本号（如 `1.0.0`，用于检查客户端安装包更新）。
    #[serde(default)]
    pub app_version: String,
    /// 自定义客户端安装包更新检查地址（留空使用官方默认地址）。
    #[serde(default)]
    pub app_update_url: String,
}

/// 统一的设备画像配置（注册、v5 Query、UA、x-medusa、x-argus 共用同一份画像）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeviceProfile {
    pub version_code: String,
    pub version_name: String,
    pub device_brand: String,
    pub device_manufacturer: String,
    pub device_type: String,
    pub os_version: String,
    pub os_api: String,
    pub channel: String,
    pub resolution: String,
    pub dpi: String,
    pub rom_version: String,
    pub ua: String,
}

impl DeviceProfile {
    /// 将 `1920*1080` 规范化为设备注册体使用的 `1920x1080`。
    pub fn resolution_x(&self) -> String {
        self.resolution.replace('*', "x")
    }
}

/// 生成内置默认统一设备画像。
pub fn default_device_profile() -> DeviceProfile {
    DeviceProfile {
        version_code: "74332".into(),
        version_name: "7.4.3.32".into(),
        device_brand: "HONOR".into(),
        device_manufacturer: "HONOR".into(),
        device_type: "PGT-AN10".into(),
        os_version: "12".into(),
        os_api: "31".into(),
        channel: "vivo_8662_64".into(),
        resolution: "1920*1080".into(),
        dpi: "280".into(),
        rom_version: "V417IR+release-keys".into(),
        ua: "com.phoenix.read/74332 (Linux; U; Android 12; zh_CN_#Hans; PGT-AN10; Build/V417IR;tt-ok/3.12.13.20)".into(),
    }
}

/// 单个播放路由的参数配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackRouteConfig {
    pub endpoint: String,
    #[serde(default)]
    pub dr_scene: String,
    #[serde(default)]
    pub device_level: i32,
    #[serde(default)]
    pub video_platform: i32,
    #[serde(default)]
    pub need_all: Option<bool>,
}

/// 上游内容接口配置描述。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiEndpointConfig {
    pub method: String,
    pub host: String,
    #[serde(default)]
    pub backup_host: String,
    pub path: String,
    #[serde(default)]
    pub sign: String,
    #[serde(default)]
    pub query: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<serde_json::Value>,
}

/// 内置完整播放与接口策略表。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackConfig {
    pub routes: Vec<String>,
    pub videotab: PlaybackRouteConfig,
    pub single: PlaybackRouteConfig,
    pub dynamic: PlaybackRouteConfig,
    pub legacy: PlaybackRouteConfig,
    #[serde(default = "default_device_profile")]
    pub device_profile: DeviceProfile,
    pub apis: HashMap<String, ApiEndpointConfig>,
}

/// 编译期内置的默认接口表（不依赖任何外部配置服务）。
pub fn default_api_configs() -> HashMap<String, ApiEndpointConfig> {
    let primary = "api5-normal-sinfonlinea.fqnovel.com".to_string();
    let backup = "api3-normal-sinfonlinea.fqnovel.com".to_string();
    let mut m = HashMap::new();

    m.insert(
        "detail".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/player/video_detail/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "biz_param": {
                    "caller_scene": "single_col",
                    "detail_page_version": 0,
                    "from_video_id": "",
                    "need_all_video_definition": false,
                    "need_mp4_align": false,
                    "source": 4,
                    "video_id_type": 1
                }
            })),
        },
    );

    m.insert(
        "detail_batch".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/player/multi_video_detail/player/v1".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "dr_scene": "player",
                "biz_param": {
                    "detail_page_version": 0,
                    "need_all_video_definition": false,
                    "need_mp4_align": false,
                    "source": 7,
                    "use_os_player": false,
                    "use_server_dns": false
                }
            })),
        },
    );

    let mut rank_q = HashMap::new();
    rank_q.insert("tab_type".into(), "26".into());
    rank_q.insert("client_req_type".into(), "2".into());
    rank_q.insert("client_template".into(), "2".into());
    rank_q.insert("screen_width_px".into(), "1350".into());
    m.insert(
        "rank".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/bookapi/bookmall/cell/change/v1/".into(),
            sign: "v5".into(),
            query: rank_q,
            body: None,
        },
    );

    m.insert(
        "album_videos".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/api/novel/origin/album/get_video_list/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "comments_book".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/ugc/novel_comment/book/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "comments_item".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/ugc/novel_comment/item/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "danmaku_list".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/list/{ep}/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "aid": 8662,
                "comment_source": 601,
                "server_channel": 1000,
                "comment_type": 20,
                "compliance_status": 0,
                "group_type": 30,
                "sort": 1
            })),
        },
    );

    m.insert(
        "danmaku_action".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/do_action/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "comment_type": 20,
                "object_type": 2,
                "business_param": {}
            })),
        },
    );

    m.insert(
        "danmaku_add".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/add/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "aid": 8662,
                "comment_source": 601,
                "server_channel": 1000,
                "comment_type": 20,
                "commit_source": 1500,
                "data_type": 20,
                "group_type": 30,
                "rich_text": []
            })),
        },
    );

    // ---------------- 评论区（与弹幕分开的独立形态） ----------------
    m.insert(
        "comment_list".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/list/{group}/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "aid": 8662,
                "comment_source": 4,
                "comment_type": 4,
                "compliance_status": 0,
                "group_type": 30,
                "server_channel": 18,
                "count": 20,
                "cursor": "",
                "sort": 1
            })),
        },
    );

    m.insert(
        "comment_add".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/add/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "aid": 8662,
                "commit_source": 3,
                "data_type": 4,
                "group_type": 30,
                "rich_text": [],
                "image_data": []
            })),
        },
    );

    m.insert(
        "comment_action".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/do_action/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "action_type": 8,
                "comment_type": 4,
                "object_type": 8,
                "business_param": {}
            })),
        },
    );

    m.insert(
        "comment_del".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/comment/del/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "data_type": 9,
                "service_id": 4
            })),
        },
    );

    m.insert(
        "comment_reply_add".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/reply/add/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "aid": 8662,
                "commit_source": 9,
                "data_type": 4,
                "group_type": 30,
                "rich_text": [],
                "image_data": []
            })),
        },
    );

    m.insert(
        "search_tab".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/bookapi/search/tab/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "search_suggest".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/bookapi/search/suggest/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "comment_reply_list".into(),
        ApiEndpointConfig {
            method: "POST".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/novel/commentapi/reply/list/{comment}/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: Some(serde_json::json!({
                "aid": 8662,
                "comment_source": 504,
                "comment_type": 4,
                "group_type": 30,
                "count": 10,
                "cursor": ""
            })),
        },
    );

    m.insert(
        "celebrity_list".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/user/celebrity/list/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "celebrity_homepage".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/user/celebrity/homepage/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m.insert(
        "celebrity_works".into(),
        ApiEndpointConfig {
            method: "GET".into(),
            host: primary.clone(),
            backup_host: backup.clone(),
            path: "/reading/user/celebrity/works/v1/".into(),
            sign: "v5".into(),
            query: HashMap::new(),
            body: None,
        },
    );

    m
}

/// 生成内置默认播放配置。
pub fn default_playback_config() -> PlaybackConfig {
    PlaybackConfig {
        routes: vec![
            "videotab".into(),
            "single".into(),
            "dynamic".into(),
            "legacy".into(),
        ],
        videotab: PlaybackRouteConfig {
            endpoint: VIDEO_TAB_SINGLE_ENDPOINT.into(),
            dr_scene: String::new(),
            device_level: 1,
            video_platform: 1024,
            need_all: Some(true),
        },
        single: PlaybackRouteConfig {
            endpoint: MINI_REEL_SINGLE_ENDPOINT.into(),
            dr_scene: String::new(),
            device_level: 1,
            video_platform: 3,
            need_all: Some(true),
        },
        dynamic: PlaybackRouteConfig {
            endpoint: DYNAMIC_MULTI_ENDPOINT_PREFIX.into(),
            dr_scene: "player".into(),
            device_level: 1,
            video_platform: 1024,
            need_all: Some(true),
        },
        legacy: PlaybackRouteConfig {
            endpoint: LEGACY_MOBILE_ENDPOINT.into(),
            dr_scene: String::new(),
            device_level: 1,
            video_platform: 1024,
            need_all: Some(true),
        },
        device_profile: default_device_profile(),
        apis: default_api_configs(),
    }
}

/// 当前编译目标的标准化平台标识，供单文件更新清单匹配对应产物的唯一键。
pub fn current_target_id() -> &'static str {
    #[cfg(all(target_os = "android", target_arch = "aarch64"))]
    {
        "android-arm64-v8a"
    }
    #[cfg(all(target_os = "android", target_arch = "arm"))]
    {
        "android-armeabi-v7a"
    }
    #[cfg(all(target_env = "ohos", target_arch = "aarch64"))]
    {
        "ohos-arm64-v8a"
    }
    #[cfg(all(target_env = "ohos", target_arch = "x86_64"))]
    {
        "ohos-x86_64"
    }
    #[cfg(all(target_os = "ios", target_arch = "aarch64", not(target_abi = "sim")))]
    {
        "ios-aarch64"
    }
    #[cfg(all(target_os = "ios", target_arch = "aarch64", target_abi = "sim"))]
    {
        "ios-aarch64-sim"
    }
    #[cfg(all(target_os = "ios", target_arch = "x86_64"))]
    {
        "ios-x86_64-sim"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "windows-x86_64"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86"))]
    {
        "windows-x86"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "macos-aarch64"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "macos-x86_64"
    }
    #[cfg(all(target_os = "linux", not(target_env = "ohos"), target_arch = "x86_64"))]
    {
        "linux-x86_64"
    }
    #[cfg(all(target_os = "linux", not(target_env = "ohos"), target_arch = "x86"))]
    {
        "linux-x86"
    }
    #[cfg(all(target_os = "linux", not(target_env = "ohos"), target_arch = "aarch64"))]
    {
        "linux-aarch64"
    }
    #[cfg(all(target_os = "linux", not(target_env = "ohos"), target_arch = "arm"))]
    {
        "linux-armv7"
    }
    #[cfg(not(any(
        all(target_os = "android", target_arch = "aarch64"),
        all(target_os = "android", target_arch = "arm"),
        all(target_env = "ohos", target_arch = "aarch64"),
        all(target_env = "ohos", target_arch = "x86_64"),
        all(target_os = "ios", target_arch = "aarch64"),
        all(target_os = "ios", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", not(target_env = "ohos"), target_arch = "x86_64"),
        all(target_os = "linux", not(target_env = "ohos"), target_arch = "x86"),
        all(target_os = "linux", not(target_env = "ohos"), target_arch = "aarch64"),
        all(target_os = "linux", not(target_env = "ohos"), target_arch = "arm"),
    )))]
    {
        "unknown"
    }
}

/// 当前平台对应的单文件动态库（或 iOS 静态库）标准文件名。
pub fn core_library_filename() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "lvguo_core.dll"
    }
    #[cfg(target_os = "macos")]
    {
        "liblvguo_core.dylib"
    }
    #[cfg(target_os = "ios")]
    {
        "liblvguo_core.a"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "ios")))]
    {
        "liblvguo_core.so"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_device_profile_is_internally_consistent() {
        let p = default_device_profile();
        assert!(p.ua.contains(&p.version_code));
        assert!(p.ua.contains(&p.device_type));
        assert!(p.ua.contains(&format!("Android {}", p.os_version)));
        assert_eq!(p.resolution_x(), "1920x1080");
    }
}
