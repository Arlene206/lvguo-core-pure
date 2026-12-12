package ink.pengfei.lvguo.media;

import android.app.ActivityManager;
import android.content.Context;
import android.media.*;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.os.Build;
import android.os.StatFs;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.WindowManager;
import ink.pengfei.lvguo.App;
import ink.pengfei.lvguo.img.ImageLoader;
import ink.pengfei.lvguo.model.Gear;
import org.json.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/** Local-only bounded diagnostic snapshot. No media URLs, keys or device IDs. */
public final class PlaybackDiagnostics {
    private PlaybackDiagnostics(){}
    public static synchronized void event(String stage,String message){
        try{
            JSONArray events=new JSONArray(App.prefs().getString("playback_diagnostics","[]"));
            events.put(new JSONObject().put("time",System.currentTimeMillis()).put("stage",stage).put("detail",message==null?"":message.replaceAll("https?://[^\\s]+","[media-url]")));
            JSONArray bounded=new JSONArray();for(int i=Math.max(0,events.length()-200);i<events.length();i++)bounded.put(events.get(i));
            App.prefs().edit().putString("playback_diagnostics",bounded.toString()).apply();
        }catch(Exception ignored){}
    }
    public static void source(Gear gear,String engine){if(gear!=null)event("source",engine+" "+gear.definition+" "+gear.width+"x"+gear.height+" codec="+gear.codec+" fps="+gear.fps);}
    public static JSONObject snapshot()throws JSONException{
        int appVersionCode=0;String appVersionName="";
        try{
            android.content.pm.PackageInfo packageInfo=App.ctx().getPackageManager().getPackageInfo(App.ctx().getPackageName(),0);
            appVersionCode=Build.VERSION.SDK_INT>=28?(int)packageInfo.getLongVersionCode():packageInfo.versionCode;
            appVersionName=packageInfo.versionName;
        }catch(Exception ignored){}
        String coreVersion="";try{coreVersion=ink.pengfei.lvguo.core.CoreBridge.version();}catch(Throwable ignored){}
        JSONObject result=new JSONObject().put("appVersionCode",appVersionCode).put("appVersionName",appVersionName).put("coreVersion",coreVersion).put("manufacturer",Build.MANUFACTURER).put("model",Build.MODEL).put("brand",Build.BRAND).put("device",Build.DEVICE).put("product",Build.PRODUCT).put("board",Build.BOARD).put("android",Build.VERSION.RELEASE).put("sdk",Build.VERSION.SDK_INT).put("livePlayers",CompatMediaPlayer.liveCount());
        JSONArray codecs=new JSONArray();
        try{for(MediaCodecInfo info:new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()){
            if(info.isEncoder())continue;for(String type:info.getSupportedTypes())if("video/hevc".equalsIgnoreCase(type)){
                JSONObject codec=new JSONObject().put("name",info.getName());try{
                    MediaCodecInfo.CodecCapabilities cap=info.getCapabilitiesForType(type);MediaCodecInfo.VideoCapabilities video=cap.getVideoCapabilities();
                    if(video!=null)codec.put("landscape1080",video.isSizeSupported(1920,1080)).put("portrait1080",video.isSizeSupported(1080,1920));
                    JSONArray profiles=new JSONArray();for(MediaCodecInfo.CodecProfileLevel profile:cap.profileLevels)profiles.put(new JSONObject().put("profile",profile.profile).put("level",profile.level));codec.put("profiles",profiles);
                }catch(Exception error){codec.put("capabilityError",error.getClass().getSimpleName());}codecs.put(codec);
            }
        }}catch(Exception error){result.put("codecRegistryError",error.getClass().getSimpleName());}
        result.put("hevcDecoders",codecs).put("confirmed1080",App.prefs().getInt("decode_1080",0)).put("maximumQuality",PlaybackCompatibility.maxShortSide()).put("events",new JSONArray(App.prefs().getString("playback_diagnostics","[]")));return result;
    }

    private static JSONObject probeEndpoint(String target) {
        JSONObject out = new JSONObject();
        long t0 = android.os.SystemClock.elapsedRealtime();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(target).openConnection();
            conn.setRequestMethod("HEAD");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3000);
            int code = conn.getResponseCode();
            out.put("ok", code > 0 && code < 500);
            out.put("status", code);
            out.put("ms", Math.max(1L, android.os.SystemClock.elapsedRealtime() - t0));
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", e.getClass().getSimpleName());
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) conn.disconnect();
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private static String networkKind(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return "未知";
            if (Build.VERSION.SDK_INT >= 23) {
                android.net.Network nw = cm.getActiveNetwork();
                if (nw == null) return "无网络连接";
                NetworkCapabilities nc = cm.getNetworkCapabilities(nw);
                if (nc == null) return "无网络连接";
                if (nc.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return "有线网络";
                if (nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "Wi-Fi";
                if (nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "移动网络";
                return "已连接";
            }
            NetworkInfo ni = cm.getActiveNetworkInfo();
            if (ni == null || !ni.isConnected()) return "无网络连接";
            if (ni.getType() == ConnectivityManager.TYPE_ETHERNET) return "有线网络";
            if (ni.getType() == ConnectivityManager.TYPE_WIFI) return "Wi-Fi";
            return ni.getTypeName();
        } catch (Exception e) { return "未知"; }
    }

    public static JSONObject fullDiagnostics(boolean probeNetwork) throws JSONException {
        Context ctx = App.ctx();
        JSONObject pb = snapshot();

        JSONObject net = new JSONObject();
        net.put("type", networkKind(ctx));
        String addr = ink.pengfei.lvguo.remote.LocalService.address();
        net.put("localService", addr == null ? "" : addr);
        if (probeNetwork) {
            net.put("probed", true);
            net.put("upstream", probeEndpoint("https://api5-normal-sinfonlinea.fqnovel.com/"));
            net.put("update", probeEndpoint("https://update.pengfei.ink/api/v1/core/check"));
        } else {
            net.put("probed", false);
        }

        JSONObject mem = new JSONObject();
        try {
            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            if (am != null) {
                am.getMemoryInfo(mi);
                mem.put("sysAvailMb", mi.availMem / 1048576L);
                mem.put("sysTotalMb", mi.totalMem / 1048576L);
                mem.put("lowMemory", mi.lowMemory);
            }
        } catch (Exception ignored) {}
        Runtime rt = Runtime.getRuntime();
        mem.put("heapUsedMb", (rt.totalMemory() - rt.freeMemory()) / 1048576L);
        mem.put("heapMaxMb", rt.maxMemory() / 1048576L);
        try {
            StatFs sf = new StatFs(ctx.getFilesDir().getAbsolutePath());
            mem.put("diskAvailMb", sf.getAvailableBytes() / 1048576L);
        } catch (Exception ignored) {}
        mem.put("videoCacheMb", VideoCache.usedBytes(ctx) / 1048576.0);
        mem.put("imageCacheMb", ImageLoader.diskBytes() / 1048576.0);

        JSONObject perf = new JSONObject();
        perf.put("cpuCores", rt.availableProcessors());
        perf.put("abi", Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "unknown");
        try {
            WindowManager wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                Display d = wm.getDefaultDisplay();
                DisplayMetrics dm = new DisplayMetrics();
                d.getRealMetrics(dm);
                perf.put("screen", dm.widthPixels + "x" + dm.heightPixels);
                perf.put("refreshHz", Math.round(d.getRefreshRate() * 10f) / 10.0);
            }
        } catch (Exception ignored) {}
        perf.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        perf.put("android", Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");

        return new JSONObject()
                .put("network", net)
                .put("memory", mem)
                .put("performance", perf)
                .put("playback", pb);
    }
}
