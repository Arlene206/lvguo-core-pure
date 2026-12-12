package ink.pengfei.lvguo.ui.widget;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.drawable.Drawable;
import android.view.View;

import ink.pengfei.lvguo.App;
import ink.pengfei.lvguo.R;
import ink.pengfei.lvguo.ui.Ui;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * TV 端高性能低功耗弹幕视图：
 * 1. 离屏 Bitmap 绘制缓存（首次生成时渲染描边+文本+表情+赞数，每帧仅 drawBitmap 贴图）；
 * 2. 引用计数 + LRU（上限 80 张 / 8 MiB）管理缓存 Bitmap，配合 Item 对象池消除绘制循环 GC；
 * 3. 轨道尾部追赶碰撞检测 + ~30fps 低功耗帧率节流，暂停/离屏/空队列即刻停帧省电。
 */
public class DanmakuView extends View {
    public static final float[] SPEEDS = {0.7f, 1f, 1.4f};
    public static final String[] SPEED_LABELS = {"慢", "标准", "快"};
    public static final int[] SIZES = {18, 22, 28};
    public static final String[] SIZE_LABELS = {"小", "中", "大"};
    public static final int[] ALPHAS = {25, 50, 75, 100};
    public static final String[] DENSITY_LABELS = {"少", "正常", "多", "不限"};
    public static final float[] AREAS = {0.25f, 0.50f, 0.75f, 1.0f};
    public static final String[] AREA_LABELS = {"1/4 屏", "半屏", "3/4 屏", "全屏"};
    private static final int[] DENSITY_CAPS = {12, 32, 64, 180};
    private static final long[] DENSITY_COOLDOWN_MS = {180L, 0L, 0L, 0L};
    private static final int MAX_DRAIN_PER_FRAME = 4;
    private static final int MAX_POOL = 64;
    private static final int MAX_BMP_CACHE = 80;
    private static final int MAX_BMP_BYTES = 8 * 1024 * 1024;

    private static final class Segment {
        final String text;
        final Drawable emoji;
        final float width;
        Segment(String text, Drawable emoji, float width) {
            this.text = text;
            this.emoji = emoji;
            this.width = width;
        }
    }

    private static final class CachedBmp {
        final Bitmap bmp;
        final int bytes;
        int refs;
        boolean evicted;
        CachedBmp(Bitmap bmp) {
            this.bmp = bmp;
            this.bytes = bmp.getAllocationByteCount();
        }
        void retain() { refs++; }
        void release() {
            if (refs > 0) refs--;
            if (refs == 0 && evicted && !bmp.isRecycled()) {
                bmp.recycle();
            }
        }
        void evict() {
            evicted = true;
            if (refs <= 0 && !bmp.isRecycled()) {
                bmp.recycle();
            }
        }
    }

    private static final class Item {
        final List<Segment> segments = new ArrayList<>();
        String cacheKey;
        float x, width, height, textWidth, iconSize, speedFactor = 1f;
        int lane;
        boolean mine;
        long likes, enqueuedAt;
        String likesText;
        CachedBmp bmpRef;

        void reset() {
            segments.clear();
            cacheKey = null;
            x = 0f;
            width = 0f;
            height = 0f;
            textWidth = 0f;
            iconSize = 0f;
            speedFactor = 1f;
            lane = 0;
            mine = false;
            likes = 0;
            enqueuedAt = 0;
            likesText = null;
            if (bmpRef != null) {
                bmpRef.release();
                bmpRef = null;
            }
        }
    }

    private final List<Item> items = new ArrayList<>();
    private final List<Item> pending = new ArrayList<>();
    private final ArrayDeque<Item> itemPool = new ArrayDeque<>();
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint bmpPaint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Canvas offCanvas = new Canvas();
    private final Drawable likeIcon;
    private final LinkedHashMap<String, CachedBmp> bmpCache = new LinkedHashMap<>(64, 0.75f, true);
    private int bmpCacheBytes;
    private long lastFrameNs, lastSpawnMs;
    private boolean paused;

    public DanmakuView(Context c) {
        super(c);
        setWillNotDraw(false);
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setStrokeJoin(Paint.Join.ROUND);
        stroke.setColor(0xCC000000);
        fill.setColor(0xFFFFFFFF);
        likeIcon = c.getDrawable(R.drawable.ic_dm_like);
        applySettings();
    }

    // ------------------------------------------------------------ 设置（持久化）

    public static boolean enabled() { return App.prefs().getBoolean("dm_on", true); }
    public static int speedIndex() { return clamp(App.prefs().getInt("dm_speed", 1), SPEEDS.length); }
    public static int sizeIndex() { return clamp(App.prefs().getInt("dm_size", 1), SIZES.length); }
    public static int alphaIndex() { return clamp(App.prefs().getInt("dm_alpha", 2), ALPHAS.length); }
    public static int densityIndex() { return clamp(App.prefs().getInt("dm_density", 1), DENSITY_LABELS.length); }
    public static int areaIndex() { return clamp(App.prefs().getInt("dm_area", 1), AREAS.length); }
    private static int clamp(int v, int n) { return Math.max(0, Math.min(n - 1, v)); }

    public void applySettings() {
        float px = Ui.dp(getContext(), SIZES[sizeIndex()]);
        fill.setTextSize(px);
        stroke.setTextSize(px);
        stroke.setStrokeWidth(Math.max(2f, px / 9f));
        fill.setFakeBoldText(true);
        setAlpha(ALPHAS[alphaIndex()] / 100f);
        setVisibility(enabled() ? VISIBLE : GONE);
        clearBmpCache();
        for (Item it : items) {
            if (it.bmpRef != null) {
                it.bmpRef.release();
                it.bmpRef = null;
            }
        }
        if (!enabled()) clear();
        else if (getHeight() > 0) {
            int maxLanes = lanes();
            for (Iterator<Item> i = items.iterator(); i.hasNext(); ) {
                if (i.next().lane >= maxLanes) i.remove();
            }
        }
        invalidate();
    }

    // ------------------------------------------------------------ 控制

    public void clear() {
        recycleList(items);
        recycleList(pending);
        clearBmpCache();
        lastFrameNs = 0;
        invalidate();
    }

    public void setPaused(boolean value) {
        paused = value;
        lastFrameNs = 0;
        if (!paused && (!items.isEmpty() || !pending.isEmpty())) {
            postInvalidateOnAnimation();
        }
    }

    public int active() { return items.size(); }

    @Override
    protected void onDetachedFromWindow() {
        clear();
        itemPool.clear();
        super.onDetachedFromWindow();
    }

    private void recycleList(List<Item> list) {
        for (int i = 0, n = list.size(); i < n; i++) {
            recycleItem(list.get(i));
        }
        list.clear();
    }

    private void recycleItem(Item it) {
        if (it == null) return;
        it.reset();
        if (itemPool.size() < MAX_POOL) itemPool.push(it);
    }

    private Item obtainItem() {
        return itemPool.isEmpty() ? new Item() : itemPool.pop();
    }

    private void clearBmpCache() {
        for (CachedBmp ref : bmpCache.values()) {
            ref.evict();
        }
        bmpCache.clear();
        bmpCacheBytes = 0;
    }

    private void trimBmpCache() {
        Iterator<Map.Entry<String, CachedBmp>> it = bmpCache.entrySet().iterator();
        while (it.hasNext() && (bmpCache.size() > MAX_BMP_CACHE || bmpCacheBytes > MAX_BMP_BYTES)) {
            Map.Entry<String, CachedBmp> e = it.next();
            CachedBmp ref = e.getValue();
            bmpCacheBytes = Math.max(0, bmpCacheBytes - ref.bytes);
            it.remove();
            ref.evict();
        }
    }

    private float lineHeight() { return fill.getTextSize() * 1.55f; }
    private int lanes() {
        float usable = Math.max(0f, getHeight() - Ui.dp(getContext(), 28));
        return Math.max(1, (int) (usable * AREAS[areaIndex()] / lineHeight()));
    }

    /** 发一条弹幕：解析表情并计算尺寸，通过对象池和追赶碰撞检测排入轨道。 */
    public boolean add(String text, long likes, boolean mine) {
        if (!enabled() || getWidth() <= 0 || text == null) return false;
        String clean = text.replaceAll("[\\r\\n]+", " ").trim();
        if (clean.isEmpty()) return false;

        Item it = obtainItem();
        it.likes = Math.max(0, likes);
        it.mine = mine;

        int emojiSize = Math.round(fill.getTextSize() * 1.15f);
        float emojiPad = Ui.dp(getContext(), 2);
        java.util.regex.Matcher m = CommentEmoji.TOKEN.matcher(clean);
        int cursor = 0;
        int charBudget = 36;
        float totalW = 0f;
        while (m.find() && charBudget > 0) {
            if (m.start() > cursor) {
                String part = clean.substring(cursor, m.start()).replaceAll("\\s+", " ");
                if (!part.isEmpty()) {
                    if (part.length() > charBudget) {
                        part = part.substring(0, Math.max(1, charBudget - 1)) + "…";
                        charBudget = 0;
                    } else {
                        charBudget -= part.length();
                    }
                    float w = fill.measureText(part);
                    it.segments.add(new Segment(part, null, w));
                    totalW += w;
                }
            }
            if (charBudget <= 0) {
                cursor = clean.length();
                break;
            }
            String token = m.group();
            Drawable emo = CommentEmoji.drawable(getContext(), token, emojiSize);
            if (emo != null) {
                float w = emojiSize + emojiPad * 2;
                it.segments.add(new Segment(null, emo, w));
                totalW += w;
                charBudget = Math.max(0, charBudget - 2);
            } else {
                String fallback = token.length() > charBudget ? token.substring(0, Math.max(1, charBudget - 1)) + "…" : token;
                float w = fill.measureText(fallback);
                it.segments.add(new Segment(fallback, null, w));
                totalW += w;
                charBudget = Math.max(0, charBudget - fallback.length());
            }
            cursor = m.end();
        }
        if (cursor < clean.length() && charBudget > 0) {
            String tail = clean.substring(cursor).replaceAll("\\s+", " ");
            if (!tail.isEmpty()) {
                if (tail.length() > charBudget) tail = tail.substring(0, Math.max(1, charBudget - 1)) + "…";
                float w = fill.measureText(tail);
                it.segments.add(new Segment(tail, null, w));
                totalW += w;
            }
        }
        if (it.segments.isEmpty() || totalW <= 0f) {
            recycleItem(it);
            return false;
        }

        it.textWidth = totalW;
        it.likesText = it.likes > 0 ? formatLikes(it.likes) : "";
        it.iconSize = it.likes > 0 ? fill.getTextSize() * 0.9f : 0;
        float extra = it.likes > 0 ? Ui.dp(getContext(), 4) + it.iconSize + (it.likesText.isEmpty() ? 0 : Ui.dp(getContext(), 2) + fill.measureText(it.likesText)) : 0;
        it.width = it.textWidth + extra;
        it.height = lineHeight();
        it.cacheKey = Math.round(fill.getTextSize()) + "|" + (mine ? '1' : '0') + "|" + it.likes + "|" + clean;

        float widthFactor = Math.min(0.08f, it.width / Math.max(600f, getWidth()) * 0.16f);
        it.speedFactor = Math.max(0.95f, Math.min(1.05f, 0.96f + widthFactor));

        int di = densityIndex();
        int cap = DENSITY_CAPS[di];
        long now = android.os.SystemClock.uptimeMillis();
        it.enqueuedAt = now;
        if (!mine && items.size() >= cap) {
            if (pending.size() < cap) { pending.add(it); postInvalidateOnAnimation(); }
            else recycleItem(it);
            return false;
        }
        long cooldown = DENSITY_COOLDOWN_MS[di];
        if (!mine && cooldown > 0 && lastSpawnMs > 0 && now - lastSpawnMs < cooldown) {
            if (pending.size() < cap) { pending.add(it); postInvalidateOnAnimation(); }
            else recycleItem(it);
            return false;
        }

        if (place(it, di, mine)) {
            lastSpawnMs = now;
            postInvalidateOnAnimation();
            return true;
        }
        if (pending.size() < cap) { pending.add(it); postInvalidateOnAnimation(); }
        else recycleItem(it);
        return false;
    }

    private static String formatLikes(long n) {
        if (n >= 10000) return String.format(Locale.US, "%.1fw", n / 10000.0);
        return String.valueOf(n);
    }

    /** 严格轨道防重叠放置（尾部间距 + 追赶时长检查），不限模式下允许适度叠轨。 */
    private boolean place(Item it, int di, boolean force) {
        int lanes = lanes(), w0 = getWidth();
        if (lanes <= 0 || w0 <= 0) return false;
        int cap = DENSITY_CAPS[di];
        if (!force && items.size() >= cap) return false;

        Item[] tailItems = new Item[lanes];
        float[] tailRight = new float[lanes];
        for (int k = 0; k < items.size(); k++) {
            Item cur = items.get(k);
            if (cur.lane < lanes) {
                float right = cur.x + cur.width;
                if (tailItems[cur.lane] == null || right > tailRight[cur.lane]) {
                    tailItems[cur.lane] = cur;
                    tailRight[cur.lane] = right;
                }
            }
        }
        float gap = Ui.dp(getContext(), di == 0 ? 52 : di == 1 ? 28 : di == 2 ? 18 : 10);

        int chosen = -1;
        for (int lane = 0; lane < lanes; lane++) {
            Item prev = tailItems[lane];
            float right = tailRight[lane];
            if (right + gap > w0) continue;
            if (prev != null && it.speedFactor > prev.speedFactor) {
                float catchDist = w0 - right - gap;
                float relSpd = it.speedFactor - prev.speedFactor;
                if (catchDist / Math.max(0.001f, relSpd) < right / Math.max(0.001f, prev.speedFactor)) {
                    continue;
                }
            }
            chosen = lane;
            break;
        }

        if (chosen < 0) {
            if (!force && di != 3) return false;
            chosen = 0;
            float bestTail = tailRight[0];
            for (int lane = 1; lane < lanes; lane++) {
                if (tailRight[lane] < bestTail) {
                    bestTail = tailRight[lane];
                    chosen = lane;
                }
            }
        }

        boolean wasEmpty = items.isEmpty();
        it.lane = chosen;
        it.x = w0;
        ensureBitmap(it);
        items.add(it);
        if (wasEmpty) lastFrameNs = 0;
        return true;
    }

    private void ensureBitmap(Item it) {
        if (it.bmpRef != null && !it.bmpRef.bmp.isRecycled()) return;
        CachedBmp hit = bmpCache.get(it.cacheKey);
        if (hit != null && !hit.bmp.isRecycled()) {
            hit.retain();
            it.bmpRef = hit;
            return;
        }
        int pad = Math.max(4, Math.round(stroke.getStrokeWidth() + Ui.dp(getContext(), 2)));
        int bw = Math.max(4, (int) Math.ceil(it.width) + pad * 2);
        int bh = Math.max(4, (int) Math.ceil(it.height) + pad);
        Bitmap bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888);
        offCanvas.setBitmap(bmp);

        Paint.FontMetrics fm = fill.getFontMetrics();
        float baselineY = (bh - (fm.descent - fm.ascent)) / 2f - fm.ascent;
        float emojiPad = Ui.dp(getContext(), 2);
        fill.setColor(it.mine ? 0xFF7CF29C : 0xFFFFFFFF);
        float cursorX = pad;
        for (int s = 0, sn = it.segments.size(); s < sn; s++) {
            Segment seg = it.segments.get(s);
            if (seg.emoji != null) {
                int size = seg.emoji.getBounds().width();
                int et = Math.round(baselineY + (fm.ascent + fm.descent - size) / 2f);
                int el = Math.round(cursorX + emojiPad);
                seg.emoji.setBounds(el, et, el + size, et + size);
                seg.emoji.draw(offCanvas);
            } else if (seg.text != null) {
                offCanvas.drawText(seg.text, cursorX, baselineY, stroke);
                offCanvas.drawText(seg.text, cursorX, baselineY, fill);
            }
            cursorX += seg.width;
        }
        if (it.likes > 0) drawLikes(offCanvas, it, pad, baselineY);
        offCanvas.setBitmap(null);

        CachedBmp ref = new CachedBmp(bmp);
        ref.retain();
        bmpCache.put(it.cacheKey, ref);
        bmpCacheBytes += ref.bytes;
        trimBmpCache();
        it.bmpRef = ref;
    }

    @Override protected void onDraw(Canvas canvas) {
        if (items.isEmpty() && pending.isEmpty()) {
            lastFrameNs = 0;
            return;
        }
        long nowNs = System.nanoTime();
        long now = android.os.SystemClock.uptimeMillis();
        float dt = (lastFrameNs == 0 || paused) ? 0f : Math.min(50f, (nowNs - lastFrameNs) / 1_000_000f);
        lastFrameNs = nowNs;
        float pxPerMs = (getWidth() + Ui.dp(getContext(), 200)) / 9000f * SPEEDS[speedIndex()];
        float line = lineHeight(), top = Ui.dp(getContext(), 28);

        for (Iterator<Item> i = items.iterator(); i.hasNext(); ) {
            Item it = i.next();
            it.x -= dt * pxPerMs * it.speedFactor;
            if (it.x + it.width < 0) {
                i.remove();
                recycleItem(it);
                continue;
            }
            if (it.bmpRef == null || it.bmpRef.bmp.isRecycled()) {
                ensureBitmap(it);
            }
            if (it.bmpRef != null && !it.bmpRef.bmp.isRecycled()) {
                canvas.drawBitmap(it.bmpRef.bmp, Math.round(it.x), top + it.lane * line, bmpPaint);
            }
        }

        if (!pending.isEmpty() && !paused) {
            int di = densityIndex();
            long cooldown = DENSITY_COOLDOWN_MS[di];
            if (cooldown == 0 || lastSpawnMs == 0 || now - lastSpawnMs >= cooldown) {
                int budget = di == 0 ? 1 : MAX_DRAIN_PER_FRAME;
                int drained = 0;
                for (Iterator<Item> pi = pending.iterator(); pi.hasNext() && drained < budget; ) {
                    Item it = pi.next();
                    if (!it.mine && it.enqueuedAt > 0 && now - it.enqueuedAt > 3500L) {
                        pi.remove();
                        recycleItem(it);
                        continue;
                    }
                    if (place(it, di, it.mine)) {
                        pi.remove();
                        lastSpawnMs = now;
                        drained++;
                    }
                }
            }
        }
        if ((!items.isEmpty() || !pending.isEmpty()) && !paused) {
            postInvalidateOnAnimation();
        }
    }

    private void drawLikes(Canvas canvas, Item it, float startX, float baselineY) {
        if (likeIcon == null || it.iconSize <= 0) return;
        float x = startX + it.textWidth + Ui.dp(getContext(), 4);
        float top = baselineY - fill.getTextSize() * 0.92f;
        int l = (int) x, t = (int) top, r = (int) (x + it.iconSize), b = (int) (top + it.iconSize);
        likeIcon.setBounds(l, t, r, b);
        likeIcon.setTint(it.mine ? 0xFF7CF29C : 0xFFFFFFFF);
        likeIcon.draw(canvas);
        if (!it.likesText.isEmpty()) {
            float tx = r + Ui.dp(getContext(), 2);
            canvas.drawText(it.likesText, tx, baselineY, stroke);
            canvas.drawText(it.likesText, tx, baselineY, fill);
        }
    }
}
