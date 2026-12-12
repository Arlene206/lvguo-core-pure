package ink.pengfei.lvguo.update;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/** 交给系统安装器安装。优先直接调起系统「安装包安装器」Activity，失败再走 PackageInstaller 会话。 */
final class UpdateInstaller {
    private static final String MIME_APK = "application/vnd.android.package-archive";
    private UpdateInstaller() {}

    /** 已经把用户带去开权限、回来后要继续安装的 apk（未知来源授权路径用）。 */
    static volatile File pending;

    /** @return 是否已成功把安装交给系统（确认界面由系统安装器负责） */
    static boolean install(Activity a, File apk) {
        if (systemInstall(a, apk)) return true;
        return sessionInstall(a, apk);
    }

    /**
     * 首选：直接拉起系统安装器 Activity。
     * 小米/红米电视上 PackageInstaller 会话经常「提交成功但没有任何确认界面」，
     * 所以先交给系统安装器；Android 6 用外部私有目录的 file://，
     * 避免部分 ROM 的安装器不认第三方 content:// 地址。
     */
    private static boolean systemInstall(Activity a, File apk) {
        try {
            if (apk == null || !apk.isFile() || apk.length() <= 0) return false;
            if (Build.VERSION.SDK_INT >= 26 && !a.getPackageManager().canRequestPackageInstalls()) {
                pending = apk;
                Toast.makeText(a, "请允许安装未知应用，返回后自动继续", Toast.LENGTH_LONG).show();
                a.startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + a.getPackageName())));
                return true;
            }
            pending = null;
            int flags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK;
            // 主流 TV 应用（如 FongMi/TV）都用 FileProvider + ACTION_VIEW 调系统安装器；
            // Android 6 上也一样可行，content:// 优先，个别 ROM 不认时再退 file://。
            Uri content = UpdateFileProvider.uriFor(a, apk);
            if (startIfHandled(a, new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(content, MIME_APK).addFlags(flags))) return true;
            if (Build.VERSION.SDK_INT < 24) {
                File shared = publishToExternal(a, apk);
                if (shared != null && startIfHandled(a, new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(Uri.fromFile(shared), MIME_APK).addFlags(flags))) return true;
            }
            if (startIfHandled(a, new Intent(Intent.ACTION_INSTALL_PACKAGE).setData(content)
                    .putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true).addFlags(flags))) return true;
            return false;
        } catch (Throwable e) {
            return false;
        }
    }

    private static boolean startIfHandled(Activity a, Intent intent) {
        try {
            if (intent.resolveActivity(a.getPackageManager()) == null) return false;
            a.startActivity(intent);
            return true;
        } catch (Throwable e) {
            return false;
        }
    }

    /** Android 6 把安装包复制到外部私有目录，系统安装器才能直接按 file:// 读取。 */
    private static File publishToExternal(Activity a, File apk) {
        try {
            File dir = a.getExternalFilesDir("updates");
            if (dir == null || (!dir.isDirectory() && !dir.mkdirs())) return null;
            File out = new File(dir, apk.getName());
            if (out.isFile() && out.length() == apk.length()) return out;
            try (InputStream in = new FileInputStream(apk);
                 OutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            }
            return out;
        } catch (Throwable e) {
            return null;
        }
    }

    /** 兜底：PackageInstaller 会话安装（设备没有可用的安装器 Activity 时）。 */
    private static boolean sessionInstall(Activity a, File apk) {
        try {
            if (apk == null || !apk.isFile() || apk.length() <= 0) return false;
            PackageInstaller pi = a.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params =
                    new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            try { params.setAppPackageName(a.getPackageName()); } catch (Throwable ignored) {}
            int sessionId = pi.createSession(params);
            PackageInstaller.Session session = pi.openSession(sessionId);
            try {
                try (InputStream in = new FileInputStream(apk);
                     OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    session.fsync(out);
                }
                Intent cb = new Intent(a.getApplicationContext(), UpdateInstallReceiver.class);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT
                        | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                PendingIntent intent = PendingIntent.getBroadcast(a.getApplicationContext(), sessionId, cb, flags);
                session.commit(intent.getIntentSender());
                return true;
            } catch (Throwable inner) {
                try { session.abandon(); } catch (Throwable ignored) {}
                throw inner;
            } finally {
                try { session.close(); } catch (Throwable ignored) {}
            }
        } catch (Throwable e) {
            return false;
        }
    }
}
