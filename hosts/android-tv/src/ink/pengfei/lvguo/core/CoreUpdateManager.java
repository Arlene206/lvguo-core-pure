package ink.pengfei.lvguo.core;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import ink.pengfei.lvguo.core.CoreBridge;
import ink.pengfei.lvguo.core.CoreLoader;

import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 单文件 Core 自更新管理器（仅下载与校验唯一 {@code liblvguo_core.so}，不下载任何外部配置或 DEX）。
 */
public final class CoreUpdateManager {
    private CoreUpdateManager() {}

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ExecutorService POOL = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "core-update");
        t.setDaemon(true);
        return t;
    });

    private static volatile boolean checking;
    private static volatile String latestVersion = "";
    private static volatile boolean restartRequired;
    private static volatile String mode = "default";
    private static volatile String customUrl = "";
    private static volatile String lastError = "";
    private static volatile boolean prompted;

    public static void cleanup(Context c) {
        POOL.execute(CoreUpdateManager::refreshStatusSync);
    }

    public static void onHomeResume(Activity host) {
        POOL.execute(() -> {
            refreshStatusSync();
            if ("disabled".equals(mode)) return;
            maybePrompt(host);
            CoreBridge.callQuiet("core.update.check", quietBool("autoDownload", true));
            refreshStatusSync();
            if (restartRequired) maybePrompt(host);
        });
    }

    /** 启动/回前台时若已就绪新版 Core，弹窗提示重启。 */
    private static void maybePrompt(Activity host) {
        if (!restartRequired || prompted || host == null || host.isFinishing()) return;
        prompted = true;
        final String ver = latestVersion;
        MAIN.post(() -> {
            if (host.isFinishing()) return;
            new AlertDialog.Builder(host)
                    .setTitle("Core 已更新")
                    .setMessage("核心已更新到 " + (ver.isEmpty() ? "新版本" : ver) + "，重启应用后生效。")
                    .setPositiveButton("立即重启", (d, w) -> restart(host))
                    .setNegativeButton("稍后", null)
                    .show();
        });
    }

    private static void restart(Activity host) {
        try {
            Intent i = host.getPackageManager().getLaunchIntentForPackage(host.getPackageName());
            if (i != null) {
                i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
                host.startActivity(i);
            }
            host.finishAffinity();
            android.os.Process.killProcess(android.os.Process.myPid());
        } catch (Throwable ignored) {
        }
    }

    public static void onItemClick(Activity host) {
        if (checking) {
            toast(host, "正在检查 Core 更新…");
            return;
        }
        checking = true;
        toast(host, "正在检查 Core 更新…");
        POOL.execute(() -> {
            String msg;
            try {
                JSONObject st = CoreBridge.call("core.update.check", quietBool("autoDownload", true));
                applyStatus(st);
                if (restartRequired) {
                    msg = "已就绪新版 Core " + (latestVersion.isEmpty() ? "" : latestVersion) + "，重启应用后生效";
                } else if (!lastError.isEmpty()) {
                    msg = lastError;
                } else {
                    msg = "当前 Core 已是最新";
                }
            } catch (Throwable e) {
                msg = "检查失败: " + (e.getMessage() == null ? "网络异常" : e.getMessage());
            } finally {
                checking = false;
            }
            final String fmsg = msg;
            MAIN.post(() -> toast(host, fmsg));
        });
    }

    public static String statusLabel() {
        refreshAsyncIfNeeded();
        if (checking) return "检查中…";
        if (restartRequired) {
            return "重启生效";
        }
        String v = CoreBridge.version();
        if (v.isEmpty()) return "已是最新";
        return (v.startsWith("v") || v.startsWith("V")) ? v.substring(1) : v;
    }

    public static String availableVersion() {
        return restartRequired && !latestVersion.isEmpty() ? latestVersion : null;
    }

    public static String currentMode() {
        return mode;
    }

    public static String currentCustomUrl() {
        return customUrl;
    }

    public static String modeLabel() {
        if ("custom".equals(mode)) return "自建渠道";
        if ("disabled".equals(mode)) return "已关闭";
        return "官方默认";
    }

    public static void setChannel(Context ctx, String nextMode, String nextCustomUrl, Runnable onDone) {
        POOL.execute(() -> {
            try {
                CoreBridge.saveUpdateChannelPref(ctx, nextMode, nextCustomUrl);
                JSONObject p = new JSONObject().put("mode", nextMode);
                if (nextCustomUrl != null) p.put("customUrl", nextCustomUrl);
                JSONObject st = CoreBridge.call("core.update.channel", p);
                applyStatus(st);
            } catch (Throwable ignored) {}
            if (onDone != null) MAIN.post(onDone);
        });
    }

    public static void rollback(Runnable onDone) {
        POOL.execute(() -> {
            JSONObject st = CoreBridge.callQuiet("core.update.rollback", null);
            if (st != null) applyStatus(st);
            if (onDone != null) MAIN.post(onDone);
        });
    }

    private static void refreshAsyncIfNeeded() {
        if (latestVersion.isEmpty() && !checking) {
            POOL.execute(CoreUpdateManager::refreshStatusSync);
        }
    }

    public static void refreshStatusSync() {
        JSONObject st = CoreBridge.callQuiet("core.update.status", null);
        if (st != null) applyStatus(st);
    }

    private static void applyStatus(JSONObject st) {
        if (st == null) return;
        mode = st.optString("mode", "default");
        customUrl = st.optString("customUrl", "");
        latestVersion = st.optString("latestVersion", "");
        restartRequired = st.optBoolean("restartRequired", false);
        lastError = st.optString("lastError", "");
        String staged = st.optString("stagedVersion", "");
        if (!staged.isEmpty()) CoreLoader.recordHotVersion(staged);
    }

    private static JSONObject quietBool(String key, boolean v) {
        JSONObject o = new JSONObject();
        try { o.put(key, v); } catch (Exception ignored) {}
        return o;
    }

    private static void toast(Activity host, String msg) {
        if (host == null || host.isFinishing() || host.isDestroyed()) return;
        MAIN.post(() -> Toast.makeText(host, msg, Toast.LENGTH_SHORT).show());
    }
}
