package ink.pengfei.lvguo.core;

import android.content.Context;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * 绿果 Core 单文件动态库加载器。
 *
 * 加载策略（单文件无配置）：
 * 1. APK 内置基线 {@code System.loadLibrary("lvguo_core")}；
 * 2. 私有目录 {@code files/core_hot/liblvguo_core.so} 的版本必须严格高于基线版本才会加载；
 * 3. 热更版本等于/低于基线，或缺少版本记录时，自动清理热更文件并回退基线；
 * 4. 使用瞬态 {@code .attempt} 计数实现防崩保护：连续两次未完成初始化即判定新包异常并回退基线。
 */
public final class CoreLoader {
    private static final String TAG = "LvguoCoreLoader";
    private static final String CORE_HOT_DIR = "core_hot";
    private static final String CORE_LIB_FILE = "liblvguo_core.so";
    private static final String CORE_VERSION_FILE = "version.txt";
    private static final String ATTEMPT_FILE = ".attempt";
    private static final String CORE_LIB_NAME = "lvguo_core";

    private static volatile boolean loaded;
    private static volatile boolean loadedFromHot;
    private static volatile Context appCtx;

    private CoreLoader() {}

    public static File hotDir(Context ctx) {
        return new File(ctx.getFilesDir(), CORE_HOT_DIR);
    }

    public static File hotFile(Context ctx) {
        return new File(hotDir(ctx), CORE_LIB_FILE);
    }

    private static File hotVersionFile(Context ctx) {
        return new File(hotDir(ctx), CORE_VERSION_FILE);
    }

    public static boolean isLoadedFromHot() {
        return loadedFromHot;
    }

    /** 按「版本较新者优先 + 防崩回退基线」加载 liblvguo_core.so。 */
    public static synchronized void ensureLoaded(Context ctx) {
        if (loaded) return;
        appCtx = ctx.getApplicationContext();

        File hot = hotFile(ctx);
        File attempt = new File(hotDir(ctx), ATTEMPT_FILE);
        File versionFile = hotVersionFile(ctx);

        if (!hot.isFile()) {
            safeDelete(versionFile);
        } else if (hot.length() <= 16 * 1024L) {
            Log.w(TAG, "[lvguo-core] 热更文件不完整，清理并加载内置基线");
            safeDelete(hot);
            safeDelete(attempt);
            safeDelete(versionFile);
        } else {
            String baselineVer = baselineVersion(ctx);
            String hotVer = readVersion(versionFile);
            boolean newer = !hotVer.isEmpty()
                    && (baselineVer.isEmpty() || isNewer(hotVer, baselineVer));
            if (!newer) {
                if (hotVer.isEmpty()) {
                    Log.w(TAG, "[lvguo-core] 热更版本缺失，清理热更并加载内置基线");
                } else {
                    Log.w(TAG, "[lvguo-core] 热更 " + hotVer + " <= 内置 "
                            + (baselineVer.isEmpty() ? "未知" : baselineVer)
                            + "，清理热更并加载内置基线");
                }
                safeDelete(hot);
                safeDelete(attempt);
                safeDelete(versionFile);
            } else {
                int count = readAttemptCount(attempt);
                if (count >= 2) {
                    Log.w(TAG, "[lvguo-core] 热更连续启动失败 " + count + " 次，清理并加载内置基线");
                    safeDelete(hot);
                    safeDelete(attempt);
                    safeDelete(versionFile);
                } else {
                    writeAttemptCount(attempt, count + 1);
                    try {
                        System.load(hot.getAbsolutePath());
                        loadedFromHot = true;
                        loaded = true;
                        Log.i(TAG, "[lvguo-core] 热更 " + hotVer + " > 内置 "
                                + (baselineVer.isEmpty() ? "未知" : baselineVer)
                                + "，加载热更核心：" + hot.getAbsolutePath());
                        return;
                    } catch (Throwable err) {
                        Log.w(TAG, "[lvguo-core] 热更加载失败：" + err.getMessage()
                                + "，清理并加载内置基线");
                        safeDelete(hot);
                        safeDelete(attempt);
                        safeDelete(versionFile);
                    }
                }
            }
        }

        System.loadLibrary(CORE_LIB_NAME);
        loadedFromHot = false;
        loaded = true;
        Log.i(TAG, "[lvguo-core] 加载内置基线");
    }

    /** 在 nativeInit 成功返回后调用，清理防崩计数。 */
    public static void markHealthy(Context ctx) {
        File attempt = new File(hotDir(ctx), ATTEMPT_FILE);
        safeDelete(attempt);
    }

    /** 热更包与当前宿主 ABI 不一致时清理，下次冷启动恢复基线。 */
    public static void invalidateHot(Context ctx) {
        safeDelete(hotFile(ctx));
        safeDelete(new File(hotDir(ctx), ATTEMPT_FILE));
        safeDelete(hotVersionFile(ctx));
    }

    /**
     * 记录刚下载完成、等待重启生效的热更 Core 版本。
     * 由 CoreUpdateManager 在 core.update.status 返回 stagedVersion 后调用。
     */
    public static void recordHotVersion(String version) {
        Context ctx = appCtx;
        String v = version == null ? "" : version.trim();
        if (ctx == null || v.isEmpty() || !hotFile(ctx).isFile()) return;
        writeVersion(hotVersionFile(ctx), v);
    }

    private static String baselineVersion(Context ctx) {
        try (InputStream in = ctx.getAssets().open("core_version.txt")) {
            byte[] buf = new byte[32];
            int n = in.read(buf);
            return n <= 0 ? "" : new String(buf, 0, n, StandardCharsets.UTF_8).trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static String readVersion(File f) {
        if (f == null || !f.isFile()) return "";
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[32];
            int n = in.read(buf);
            return n <= 0 ? "" : new String(buf, 0, n, StandardCharsets.UTF_8).trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    private static void writeVersion(File f, String version) {
        try {
            File dir = f.getParentFile();
            if (dir != null && !dir.exists()) //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
            File tmp = new File(dir, f.getName() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp, false)) {
                out.write(version.getBytes(StandardCharsets.UTF_8));
            }
            if (!tmp.renameTo(f)) {
                safeDelete(f);
                tmp.renameTo(f);
            }
        } catch (Throwable ignored) {
        }
    }

    static boolean isNewer(String candidate, String current) {
        int[] a = versionParts(candidate);
        int[] b = versionParts(current);
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return a[i] > b[i];
        }
        return false;
    }

    private static int[] versionParts(String v) {
        int[] out = new int[]{0, 0, 0};
        if (v == null) return out;
        String head = v.trim();
        if (head.startsWith("v") || head.startsWith("V")) head = head.substring(1);
        int cut = head.indexOf('-');
        if (cut < 0) cut = head.indexOf('+');
        if (cut >= 0) head = head.substring(0, cut);
        String[] parts = head.split("\\.");
        for (int i = 0; i < 3 && i < parts.length; i++) {
            try {
                out[i] = Integer.parseInt(parts[i].trim());
            } catch (Throwable ignored) {
                out[i] = 0;
            }
        }
        return out;
    }

    private static int readAttemptCount(File f) {
        if (!f.isFile()) return 0;
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[16];
            int n = in.read(buf);
            if (n <= 0) return 0;
            String s = new String(buf, 0, n, StandardCharsets.UTF_8).trim();
            return Integer.parseInt(s);
        } catch (Throwable ignored) {
            return 0;
        }
    }

    private static void writeAttemptCount(File f, int count) {
        try {
            File p = f.getParentFile();
            if (p != null && !p.exists()) //noinspection ResultOfMethodCallIgnored
                p.mkdirs();
            try (FileOutputStream out = new FileOutputStream(f, false)) {
                out.write(String.valueOf(count).getBytes(StandardCharsets.UTF_8));
            }
        } catch (Throwable ignored) {}
    }

    @SuppressWarnings("ResultOfMethodCallIgnored")
    private static void safeDelete(File f) {
        if (f != null && f.exists()) f.delete();
    }
}
