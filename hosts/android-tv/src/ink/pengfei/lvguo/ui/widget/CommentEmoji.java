package ink.pengfei.lvguo.ui.widget;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.drawable.Drawable;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.ImageSpan;
import android.widget.TextView;
import ink.pengfei.lvguo.R;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.*;
public final class CommentEmoji {
    // Emoji image resources are optional in the pure distribution; keep unknown tokens as readable text.
    private static final Map<String,Integer> IDS=Collections.emptyMap();
    private static final ConcurrentHashMap<Integer,Drawable.ConstantState> STATE_CACHE=new ConcurrentHashMap<>();
    public static final Pattern TOKEN=Pattern.compile("\\[[^\\[\\]\\r\\n]{1,16}\\]");
    static {





















































    }
    public static Drawable drawable(Context context,String token,int size){
        if(context==null||token==null)return null;
        Integer id=IDS.get(token);
        if(id==null)return null;
        Drawable.ConstantState cached=STATE_CACHE.get(id);
        Drawable drawable=cached!=null?cached.newDrawable(context.getResources()).mutate():null;
        if(drawable==null){
            drawable=context.getResources().getDrawable(id,context.getTheme());
            if(drawable==null)return null;
            Drawable.ConstantState st=drawable.getConstantState();
            if(st!=null)STATE_CACHE.putIfAbsent(id,st);
            drawable=drawable.mutate();
        }
        drawable.setBounds(0,0,size,size);
        return drawable;
    }
    public static void bind(TextView view,String text){
        if(text==null)text="";
        SpannableStringBuilder body=new SpannableStringBuilder(text);Matcher matcher=TOKEN.matcher(text);
        int size=Math.round(view.getTextSize()*1.05f);
        while(matcher.find()){
            Drawable drawable=drawable(view.getContext(),matcher.group(),size);
            if(drawable==null)continue;
            body.setSpan(new CenteredEmojiSpan(drawable),matcher.start(),matcher.end(),Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        view.setText(body);
    }
    private static final class CenteredEmojiSpan extends ImageSpan {
        CenteredEmojiSpan(Drawable drawable){super(drawable,ImageSpan.ALIGN_BASELINE);}
        @Override public int getSize(Paint paint,CharSequence text,int start,int end,Paint.FontMetricsInt fm){
            Drawable d=getDrawable();int height=d.getBounds().height();
            if(fm!=null){Paint.FontMetricsInt base=paint.getFontMetricsInt();int center=(base.ascent+base.descent)/2;
                int top=center-height/2,bottom=top+height;fm.ascent=Math.min(base.ascent,top);fm.descent=Math.max(base.descent,bottom);fm.top=Math.min(base.top,fm.ascent);fm.bottom=Math.max(base.bottom,fm.descent);}
            return d.getBounds().width();
        }
        @Override public void draw(Canvas canvas,CharSequence text,int start,int end,float x,int top,int y,int bottom,Paint paint){
            Drawable d=getDrawable();Paint.FontMetricsInt fm=paint.getFontMetricsInt();int height=d.getBounds().height();
            int transY=y+(fm.ascent+fm.descent-height)/2;canvas.save();canvas.translate(x,transY);d.draw(canvas);canvas.restore();
        }
    }
}
