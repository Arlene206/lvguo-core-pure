package ink.pengfei.lvguo.ui.widget;

import android.app.Activity;

import ink.pengfei.lvguo.App;
import ink.pengfei.lvguo.net.Session;

/** Optional sign-in prompt allowing immediate guest browsing and playback. */
public final class LoginPrompt {
    private static final String PREF_DISMISSED = "login_prompt_dismissed";

    private LoginPrompt() {}

    public static void showIfFirstVisit(Activity host, Runnable onDismiss) {
        if (host == null || host.isFinishing() || host.isDestroyed() || Session.loggedIn()) return;
        if (App.prefs().getBoolean(PREF_DISMISSED, false)) return;
        show(host, "登录红果账号",
                "无需登录即可直接免费看剧；登录后可同步手机红果的收藏、追剧进度与预约提醒。",
                "暂不登录，直接看",
                true,
                onDismiss);
    }

    public static void showForFeature(Activity host, String reason) {
        if (host == null || host.isFinishing() || host.isDestroyed()) return;
        show(host, "登录红果账号", reason, "暂不登录", false, null);
    }

}
