package ink.pengfei.lvguo;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.TransitionDrawable;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.TextureView;
import android.widget.FrameLayout;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * 填充背景（氛围色）：把当前画面重度模糊成柔和色块，作为 root 的全屏背景。
 *
 * 算法沿用原 ambient-background 分支（stash: ambient-background WIP）：
 * 320×180 取帧、半径 30（原版 40）三次盒式模糊、4.5 秒 TransitionDrawable 交叉淡入、
 * 起点取当前正在显示的合成画面（所以换集时继承上一幕背景继续渐变）。
 * 取帧走 TextureView.getBitmap；模糊在后台单线程执行，主线程只做取帧与背景更新。
 */
public final class PlaybackAmbientBackground {
    private static final int AMBIENT_SAMPLE_MS=3000,AMBIENT_FADE_MS=4500;
    private static final int AMBIENT_TILE_W=320,AMBIENT_TILE_H=180;
    private static final int AMBIENT_DIFF_MIN=18;
    /** 原版是 TILE_W/8=40；当前保持测试值 30。 */
    private static final int AMBIENT_BLUR_RADIUS=30;

    private final Activity activity;
    private final FrameLayout root;
    private final TextureView surface;
    private final Handler ui=new Handler(Looper.getMainLooper());
    /** 模糊放后台单线程，避免弱芯片上每 3 秒一次的主线程抖动。 */
    private final ExecutorService blurPool=Executors.newSingleThreadExecutor(r->{
        Thread t=new Thread(r,"lvguo-ambient-blur");t.setDaemon(true);return t;
    });
    private Bitmap ambientSnapshot;
    private int[] ambientLastAvg;
    private boolean ambientRunning,enabled,letterboxed,active,destroyed,blurring;
    /** 首帧是否已经即时铺过底；首帧可能还没真正上屏，失败时短间隔重试。 */
    private boolean firstFramePrimed;
    private int firstFrameAttempt;

    public PlaybackAmbientBackground(Activity activity,FrameLayout root,TextureView surface){
        this.activity=activity;this.root=root;this.surface=surface;
    }

    /** 菜单开关：关掉时清回黑底，打开时立刻开始采样。 */
    public void setEnabled(boolean on){
        enabled=on;
        refresh();
    }

    /** 视频是否留边：只有留边时氛围色才可能露出来，不留边就不采样（省掉每 3 秒一次取帧）。 */
    public void setLetterboxed(boolean on){
        if(letterboxed==on)return;
        letterboxed=on;
        refresh();
    }
    /**
     * 首帧已渲染：如果还没有任何氛围背景，立刻取帧、模糊并直接硬切铺上，
     * 不走常规的黑色→彩色 4.5 秒渐变；已有背景（换集）时保持常规渐变。
     */
    public void primeFirstFrame(){
        if(destroyed || !enabled || !letterboxed || !active)return;
        if(firstFramePrimed)return;
        firstFrameAttempt=0;
        captureFirstFrame();
    }

    private void captureFirstFrame(){
        if(destroyed || firstFramePrimed)return;
        if(!enabled || !letterboxed || !active)return;
        if(ambientSnapshot!=null){firstFramePrimed=true;return;}   // 已有上一幕，交给常规采样
        if(surface==null || !surface.isAvailable() || root==null)return;
        final Bitmap tile=Bitmap.createBitmap(AMBIENT_TILE_W,AMBIENT_TILE_H,Bitmap.Config.ARGB_8888);
        try{ surface.getBitmap(tile); }catch(Throwable ignored){ tile.recycle(); retryFirstFrame(); return; }
        int[] avg=ambientAverage(tile);
        boolean dark=avg[0]<8 && avg[1]<8 && avg[2]<8;   // 首帧还没真正上屏
        if(dark){ tile.recycle(); retryFirstFrame(); return; }
        firstFramePrimed=true;
        ambientLastAvg=avg;
        blurPool.execute(()->{
            Bitmap blurred=null;
            try{ if(!destroyed)blurred=ambientBlur(tile,AMBIENT_BLUR_RADIUS); }
            catch(Throwable ignored){}
            finally{ tile.recycle(); }
            final Bitmap result=blurred;
            ui.post(()->applyFirstFrame(result));
        });
    }

    private void retryFirstFrame(){
        if(destroyed || firstFramePrimed)return;
        if(++firstFrameAttempt>6)return;   // 约 600ms 后交给常规采样
        ui.postDelayed(this::captureFirstFrame,100);
    }

    /** 主线程：首帧直接硬切铺底，不做渐变。 */
    private void applyFirstFrame(Bitmap blurred){
        if(blurred==null)return;
        if(destroyed || !active || !enabled || !letterboxed || root==null){blurred.recycle();return;}
        BitmapDrawable next=new BitmapDrawable(activity.getResources(),blurred);
        next.setGravity(Gravity.FILL);
        root.setBackground(next);
        // 当前背景已经持有这张图，交给下一轮 applySnapshot 时统一回收。
        recycleAmbientSnapshot();
        ambientSnapshot=blurred;
    }

    /** 播放页可见（前台或刷剧层显示）时调用。 */
    public void onResume(){
        active=true;
        refresh();
    }

    /** 退到后台或刷剧层隐藏：停止采样，保留当前背景。 */
    public void onPause(){
        active=false;
        pause();
    }

    /** 页面销毁：停掉循环、清空快照，避免 Handler 继续持有 Activity。 */
    public void destroy(){
        destroyed=true;active=false;enabled=false;
        pause();
        ui.removeCallbacksAndMessages(null);
        recycleAmbientSnapshot();
        ambientLastAvg=null;
        blurPool.shutdownNow();
    }

    /** 只有「页面可见 + 开关打开 + 视频留边」时才运行；关闭或铺满时清回黑底。 */
    private void refresh(){
        if(destroyed || !enabled || !letterboxed){
            pause();
            if(!destroyed && root!=null)root.setBackgroundColor(Color.BLACK);
            recycleAmbientSnapshot();
            ambientLastAvg=null;
            return;
        }
        if(!active){pause();return;}
        if(ambientRunning)return;
        ambientRunning=true;ui.removeCallbacks(ambientTick);ui.post(ambientTick);
    }

    private void pause(){ambientRunning=false;ui.removeCallbacks(ambientTick);}

    private final Runnable ambientTick=new Runnable(){
        @Override public void run(){
            if(!ambientRunning)return;
            captureAmbient();
            ui.postDelayed(this,AMBIENT_SAMPLE_MS);
        }
    };

    /** 每 3 秒取一帧；模糊丢后台线程，算完回主线程切 background。 */
    private void captureAmbient(){
        if(destroyed || !active || !enabled || !letterboxed)return;
        if(surface==null || !surface.isAvailable() || root==null)return;
        if(blurring)return;                       // 上一轮还没算完，跳过这一次
        final Bitmap tile=Bitmap.createBitmap(AMBIENT_TILE_W,AMBIENT_TILE_H,Bitmap.Config.ARGB_8888);
        try{ surface.getBitmap(tile); }catch(Throwable ignored){ tile.recycle(); return; }
        final int[] avg=ambientAverage(tile);
        boolean dark=avg[0]<8 && avg[1]<8 && avg[2]<8;   // 首帧未落/secure 视频抓到黑帧：跳过
        if(dark || (ambientLastAvg!=null && ambientDiff(avg,ambientLastAvg)<AMBIENT_DIFF_MIN)){
            tile.recycle();return;
        }
        ambientLastAvg=avg;
        blurring=true;
        try{
            blurPool.execute(()->{
                Bitmap blurred=null;
                try{ if(!destroyed)blurred=ambientBlur(tile,AMBIENT_BLUR_RADIUS); }
                catch(Throwable ignored){}
                finally{ tile.recycle(); }
                final Bitmap result=blurred;
                ui.post(()->{blurring=false;applySnapshot(result);});
            });
        }catch(RejectedExecutionException error){blurring=false;tile.recycle();}
    }

    /** 主线程：把模糊好的图接到 root 背景，渐变起点取当前合成画面（换集继承上一幕）。 */
    private void applySnapshot(Bitmap blurred){
        if(blurred==null)return;
        if(destroyed || !active || !enabled || !letterboxed || root==null){blurred.recycle();return;}
        Bitmap from=Bitmap.createBitmap(AMBIENT_TILE_W,AMBIENT_TILE_H,Bitmap.Config.ARGB_8888);
        Canvas canvas=new Canvas(from);
        Drawable current=root.getBackground();
        if(current!=null){
            current.setBounds(0,0,AMBIENT_TILE_W,AMBIENT_TILE_H);
            current.draw(canvas);
            current.setBounds(0,0,root.getWidth(),root.getHeight());
        }else from.eraseColor(Color.BLACK);
        BitmapDrawable fromDrawable=new BitmapDrawable(activity.getResources(),from);
        fromDrawable.setGravity(Gravity.FILL);
        BitmapDrawable next=new BitmapDrawable(activity.getResources(),blurred);
        next.setGravity(Gravity.FILL);
        TransitionDrawable cross=new TransitionDrawable(new Drawable[]{fromDrawable,next});
        cross.setCrossFadeEnabled(true);
        root.setBackground(cross);
        cross.startTransition(AMBIENT_FADE_MS);
        // 上一轮的起点图已被新背景替换，此时才回收；本轮 from 要留给新过渡继续显示。
        recycleAmbientSnapshot();
        ambientSnapshot=from;
    }

    private void recycleAmbientSnapshot(){
        if(ambientSnapshot!=null){ambientSnapshot.recycle();ambientSnapshot=null;}
    }

    /** 三次水平/垂直盒式模糊近似高斯，滑动窗口 O(n)，弱电视 CPU 也无压力。 */
    private static Bitmap ambientBlur(Bitmap src,int radius){
        int w=src.getWidth(),h=src.getHeight();int[] px=new int[w*h];int[] tmp=new int[w*h];
        src.getPixels(px,0,w,0,0,w,h);
        int r=Math.max(1,radius);
        for(int i=0;i<3;i++){ambientBoxH(px,tmp,w,h,r);ambientBoxV(px,tmp,w,h,r);}
        Bitmap out=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
        out.setPixels(px,0,w,0,0,w,h);
        return out;
    }
    private static void ambientBoxH(int[] px,int[] tmp,int w,int h,int r){
        float inv=1f/(2*r+1);
        for(int y=0;y<h;y++){
            int off=y*w;long sr=0,sg=0,sb=0;
            for(int k=-r;k<=r;k++){int c=px[off+Math.min(w-1,Math.max(0,k))];sr+=(c>>16)&255;sg+=(c>>8)&255;sb+=c&255;}
            for(int x=0;x<w;x++){
                tmp[off+x]=0xFF000000|((int)(sr*inv)<<16)|((int)(sg*inv)<<8)|(int)(sb*inv);
                int co=px[off+Math.max(0,x-r)],ci=px[off+Math.min(w-1,x+r+1)];
                sr+=((ci>>16)&255)-((co>>16)&255);sg+=((ci>>8)&255)-((co>>8)&255);sb+=(ci&255)-(co&255);
            }
        }
        System.arraycopy(tmp,0,px,0,px.length);
    }
    private static void ambientBoxV(int[] px,int[] tmp,int w,int h,int r){
        float inv=1f/(2*r+1);
        for(int x=0;x<w;x++){
            long sr=0,sg=0,sb=0;
            for(int k=-r;k<=r;k++){int c=px[Math.min(h-1,Math.max(0,k))*w+x];sr+=(c>>16)&255;sg+=(c>>8)&255;sb+=c&255;}
            for(int y=0;y<h;y++){
                tmp[y*w+x]=0xFF000000|((int)(sr*inv)<<16)|((int)(sg*inv)<<8)|(int)(sb*inv);
                int co=px[Math.max(0,y-r)*w+x],ci=px[Math.min(h-1,y+r+1)*w+x];
                sr+=((ci>>16)&255)-((co>>16)&255);sg+=((ci>>8)&255)-((co>>8)&255);sb+=(ci&255)-(co&255);
            }
        }
        System.arraycopy(tmp,0,px,0,px.length);
    }
    private static int[] ambientAverage(Bitmap bmp){
        long r=0,g=0,b=0;int n=0;int w=bmp.getWidth(),h=bmp.getHeight();
        for(int y=0;y<h;y+=3)for(int x=0;x<w;x+=3){int c=bmp.getPixel(x,y);r+=(c>>16)&255;g+=(c>>8)&255;b+=c&255;n++;}
        if(n==0)n=1;
        return new int[]{(int)(r/n),(int)(g/n),(int)(b/n)};
    }
    private static int ambientDiff(int[] a,int[] b){return Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2]);}
}
