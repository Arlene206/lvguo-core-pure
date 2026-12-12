package ink.pengfei.lvguo.ui.page;

import android.view.Gravity;
import android.view.View;
import android.view.ViewTreeObserver;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

import ink.pengfei.lvguo.App;
import ink.pengfei.lvguo.model.Series;
import ink.pengfei.lvguo.net.OnlineSearch;
import ink.pengfei.lvguo.net.Repo;
import ink.pengfei.lvguo.ui.IconView;
import ink.pengfei.lvguo.ui.Page;
import ink.pengfei.lvguo.ui.Ui;
import ink.pengfei.lvguo.ui.widget.CardGrid;
import ink.pengfei.lvguo.ui.widget.FocusScrollView;
import ink.pengfei.lvguo.ui.widget.LetterKeyboard;

/**
 * 快搜键盘搜索页：左侧方向键键盘，右侧结果栏。
 *
 * <p>与「系统键盘搜索页」完全独立：本页不接系统输入法、不做页内切换，由设置项
 * {@code search_page} 决定从首页进哪个页面。这样系统搜索页保持上游原样，本页也可以
 * 从布局开始就按「键盘 + 结果」两栏固定排布（宽度一次算死，不随模式变化）。
 *
 * <p>数据全部来自 Core：{@link OnlineSearch#suggestRich} 会把签名联想接口的缓存、失败
 * 熔断与拼音匹配都处理掉，TV 端只负责渲染；返回空时回到热搜榜，不留空白面板。
 */
public class FastSearchPage extends Page {

    private static final int SUGGEST_DELAY_MS = 160;
    private static final int MAX_QUERY = 32;
    private static final int GAP_DP = 20;
    private static final int HISTORY_MAX = 12;

    private FocusScrollView mScroll;
    private TextView mQueryView;
    private LinearLayout mResultsColumn;
    private LinearLayout mHistoryHead;
    private android.widget.HorizontalScrollView mHistoryRow;
    private LinearLayout mKeyboardRow;
    private TextView mResultTitle, mHint;
    private CardGrid mGrid;
    private android.widget.HorizontalScrollView mSuggestRow;
    private LetterKeyboard mKeyboard;
    private List<String> mSuggestWords = new ArrayList<>();

    private final List<Series> mHotPicks = new ArrayList<>();
    private boolean mHotLoaded;
    private boolean mHotFailed;
    private boolean mHistoryPending;

    private final List<String> mHistory = new ArrayList<>();

    private String mQuery = "";
    private String mPickedWord = "";
    private int mGen;
    private boolean mBusy;                 // 有一次联想在跑
    private boolean mQueued;               // 跑的同时又输入了，跑完再补一次
    private Runnable mSuggestTask;

    private List<Series> mPendingResults;  // 网格还没布局好时先挂起的结果
    private ViewTreeObserver.OnPreDrawListener mPendingApply;
    private int mNavId;

    @Override
    protected View build() {
        FrameLayout root = new FrameLayout(ctx);
        View shade = new View(ctx);
        shade.setBackground(new android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{Ui.alpha(Ui.BG, 0xF4), Ui.alpha(Ui.BG, 0xFA), Ui.BG}));
        root.addView(shade, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout col = Ui.column(ctx);
        col.setPadding(Ui.dp(ctx, 48), Ui.dp(ctx, 28), Ui.dp(ctx, 48), 0);
        col.setClipChildren(false);
        col.setClipToPadding(false);
        root.addView(col, new FrameLayout.LayoutParams(-1, -1));

        col.addView(Ui.text(ctx, "搜索", 26, Ui.TEXT, true), Ui.lp(-1, -2));

        // ---- 只读的查询显示（本页不接系统输入法）
        LinearLayout box = Ui.row(ctx);
        box.setGravity(Gravity.CENTER_VERTICAL);
        box.setBackground(Ui.roundStroke(ctx, Ui.SURFACE, 14, Ui.SEPARATOR, 1f));
        // 内边距与系统搜索页保持一致；右侧用同尺寸的隐形占位块顶出同样高度，
        // 让两个页面的搜索框形状、按钮位置完全对齐（快搜页不需要「搜索」按钮）
        box.setPadding(Ui.dp(ctx, 20), Ui.dp(ctx, 9), Ui.dp(ctx, 10), Ui.dp(ctx, 9));
        IconView mag = new IconView(ctx, IconView.SEARCH, 20);
        mag.setColor(Ui.TEXT_3);
        box.addView(mag);
        mQueryView = Ui.text(ctx, "", 17, Ui.TEXT_4, false);
        mQueryView.setSingleLine(true);
        LinearLayout.LayoutParams queryLp = Ui.lp(0, -2, 1f);
        queryLp.leftMargin = Ui.dp(ctx, 14);
        box.addView(mQueryView, queryLp);
        TextView boxFiller = Ui.text(ctx, "搜索", 15, Ui.TEXT, false);
        boxFiller.setPadding(Ui.dp(ctx, 20), Ui.dp(ctx, 8), Ui.dp(ctx, 20), Ui.dp(ctx, 8));
        boxFiller.setVisibility(View.INVISIBLE);
        box.addView(boxFiller);

        LinearLayout searchRow = Ui.row(ctx);
        searchRow.setGravity(Gravity.CENTER_VERTICAL);
        searchRow.addView(box, Ui.lp(0, -2, 1f));
        TextView sysKb = Ui.action(ctx, "系统键盘", IconView.KEYBOARD, false);
        sysKb.setOnClickListener(v -> switchToSystemKeyboard());
        LinearLayout.LayoutParams sysLp = Ui.lp(-2, Ui.dp(ctx, 50));
        sysLp.leftMargin = Ui.dp(ctx, 14);
        searchRow.addView(sysKb, sysLp);
        TextView phone = Ui.action(ctx, "用手机输入", IconView.PHONE, false);
        phone.setOnClickListener(v -> ink.pengfei.lvguo.remote.Pairing.showSearch(host));
        LinearLayout.LayoutParams phoneLp = Ui.lp(-2, Ui.dp(ctx, 50));
        phoneLp.leftMargin = Ui.dp(ctx, 14);
        searchRow.addView(phone, phoneLp);
        LinearLayout.LayoutParams searchRowLp = Ui.lp(-1, -2);
        searchRowLp.topMargin = Ui.dp(ctx, 18);
        col.addView(searchRow, searchRowLp);

        // ---- 左侧固定键盘 + 右侧独立滚动结果栏（滚动右侧不带动左侧键盘）
        mKeyboardRow = Ui.row(ctx);
        mKeyboardRow.setGravity(Gravity.TOP);
        mKeyboardRow.setClipChildren(false);
        mKeyboard = new LetterKeyboard(ctx);
        mKeyboardRow.addView(mKeyboard,
                Ui.lp(Ui.dp(ctx, LetterKeyboard.WIDTH_DP), Ui.dp(ctx, LetterKeyboard.HEIGHT_DP)));

        mScroll = new FocusScrollView(ctx);
        mScroll.setVerticalScrollBarEnabled(false);
        mScroll.setFillViewport(true);
        // 必须裁剪溢出边界，避免右侧内容向上滚动时盖到顶部搜索框上
        mScroll.setClipChildren(true);
        mScroll.setClipToPadding(true);

        mResultsColumn = Ui.column(ctx);
        mResultsColumn.setPadding(Ui.dp(ctx, 4), Ui.dp(ctx, 4), Ui.dp(ctx, 4), Ui.dp(ctx, 40));
        mResultsColumn.setClipChildren(false);
        mResultsColumn.setClipToPadding(false);
        mScroll.addView(mResultsColumn, new FrameLayout.LayoutParams(-1, -2));

        FrameLayout resultsBox = new FrameLayout(ctx);
        resultsBox.setClipChildren(true);
        resultsBox.setClipToPadding(true);
        resultsBox.addView(mScroll, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout.LayoutParams resultsLp = Ui.lp(0, -1);
        resultsLp.leftMargin = Ui.dp(ctx, GAP_DP);
        mKeyboardRow.addView(resultsBox, resultsLp);

        // 搜索历史放在右栏顶部：它的显隐只会让右栏内容下移，键盘位置始终不变
        mHistoryHead = Ui.row(ctx);
        mHistoryHead.setGravity(Gravity.CENTER_VERTICAL);
        mHistoryHead.addView(Ui.text(ctx, "搜索历史", 16, Ui.TEXT, true), Ui.lp(-2, -2));
        mHistoryHead.addView(new View(ctx), Ui.lp(0, 1, 1));
        TextView clearHistory = Ui.action(ctx, "清除", IconView.TRASH, false);
        clearHistory.setOnClickListener(v -> {
            App.prefs().edit().remove("fast_search_history").apply();
            reloadHistory();
            renderHistory();
        });
        mHistoryHead.addView(clearHistory, Ui.lp(-2, Ui.dp(ctx, 36)));
        mResultsColumn.addView(mHistoryHead, Ui.lp(-1, -2));

        mHistoryRow = new android.widget.HorizontalScrollView(ctx);
        mHistoryRow.setHorizontalScrollBarEnabled(false);
        mHistoryRow.setClipChildren(false);
        mHistoryRow.setClipToPadding(false);
        LinearLayout.LayoutParams historyRowLp = Ui.lp(-1, -2);
        historyRowLp.topMargin = Ui.dp(ctx, 10);
        historyRowLp.bottomMargin = Ui.dp(ctx, 20);
        mResultsColumn.addView(mHistoryRow, historyRowLp);

        // 顶部紧凑联想词切换条（横向单行 chips）：默认自动以第 1 个联想词发正式搜索，点其他词可一键切换
        mSuggestRow = new android.widget.HorizontalScrollView(ctx);
        mSuggestRow.setHorizontalScrollBarEnabled(false);
        mSuggestRow.setClipChildren(false);
        mSuggestRow.setClipToPadding(false);
        LinearLayout.LayoutParams sugRowLp = Ui.lp(-1, -2);
        sugRowLp.bottomMargin = Ui.dp(ctx, 14);
        mSuggestRow.setVisibility(View.GONE);
        mResultsColumn.addView(mSuggestRow, sugRowLp);

        mResultTitle = Ui.text(ctx, "热搜榜", 16, Ui.TEXT, true);
        mResultsColumn.addView(mResultTitle, Ui.lp(-1, -2));

        mHint = Ui.text(ctx, "", 13, Ui.TEXT_3, false);
        LinearLayout.LayoutParams hintLp = Ui.lp(-1, -2);
        hintLp.topMargin = Ui.dp(ctx, 4);
        hintLp.bottomMargin = Ui.dp(ctx, 8);
        mResultsColumn.addView(mHint, hintLp);

        mGrid = new CardGrid(ctx, Ui.GRID_CARD_W, Ui.GRID_CARD_H, 12);
        mGrid.setLeftAligned(true);
        mGrid.setOnPick(s -> {
            String q = !mPickedWord.isEmpty() ? mPickedWord : normalize(mQuery);
            if (!q.isEmpty()) remember(q);   // 只在点开结果时记历史
            host.openDetail(s);
        });
        mResultsColumn.addView(mGrid, Ui.lp(-1, -2));

        LinearLayout.LayoutParams rowLp = Ui.lp(-1, 0, 1f);
        rowLp.topMargin = Ui.dp(ctx, 22);
        col.addView(mKeyboardRow, rowLp);
        mKeyboardRow.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if (r - l != or - ol) applyResultsWidth();
        });

        mKeyboard.setListener(new LetterKeyboard.Listener() {
            @Override public void onChar(char c) { append(c); }
            @Override public void onBackspace() { delete(); }
            @Override public void onClear() {
                mQuery = "";
                mPickedWord = "";
                syncQueryView();
                schedule(0);
                mKeyboard.focusLetterM();
            }
        });

        reloadHistory();
        syncQueryView();
        applyResultsWidth();
        renderHot(null);
        return root;
    }

    // ------------------------------------------------------------ 输入

    private void append(char c) {
        if (mQuery.length() >= MAX_QUERY) return;
        mPickedWord = "";
        mQuery += c;
        syncQueryView();
        schedule(SUGGEST_DELAY_MS);
    }

    private void delete() {
        if (mQuery.isEmpty()) return;
        mPickedWord = "";
        mQuery = mQuery.substring(0, mQuery.length() - 1);
        syncQueryView();
        schedule(SUGGEST_DELAY_MS);
        if (normalize(mQuery).isEmpty()) mKeyboard.focusLetterM();
    }

    private void syncQueryView() {
        boolean empty = normalize(mQuery).isEmpty();
        mQueryView.setText(empty ? "输入剧名首字母或拼音，如csba" : mQuery);
        mQueryView.setTextColor(empty ? Ui.TEXT_4 : Ui.TEXT);
        if (!empty) {
            mResultTitle.setText("搜索结果");
            mHint.setText("");
        }
        boolean showHistory = empty && !mHistory.isEmpty();
        mHistoryHead.setVisibility(showHistory ? View.VISIBLE : View.GONE);
        mHistoryRow.setVisibility(showHistory ? View.VISIBLE : View.GONE);
    }

    private void schedule(int delayMs) {
        if (mSuggestTask != null) mScroll.removeCallbacks(mSuggestTask);
        final String q = normalize(mQuery);
        if (q.isEmpty()) {
            mGen++;
            mQueued = false;
            renderHot(null);
            return;
        }
        final int gen = ++mGen;
        mSuggestTask = () -> run(gen, q);
        mScroll.postDelayed(mSuggestTask, delayMs);
    }

    private void run(final int gen, final String q) {
        if (mBusy) { mQueued = true; return; }
        mBusy = true;
        App.io().execute(() -> {
            // 单次调用 Core 并发双源联想（120s 缓存 + 官网熔断兜底），一次直接返回联想词与最多 20 部完整剧集卡
            OnlineSearch.SuggestResult hit = null;
            try {
                hit = OnlineSearch.suggestRich(q);
            } catch (Exception ignored) {
            }
            final List<Series> found = hit == null ? new ArrayList<>() : hit.series;
            final List<String> words = hit == null ? new ArrayList<>() : hit.words;
            host.runOnUiThread(() -> {
                mBusy = false;
                if (gen == mGen) {
                    if (found.isEmpty() && words.isEmpty()) {
                        clearSuggestWords();
                        renderHot("没有找到相关短剧，已显示热搜");
                    } else {
                        mSuggestWords = new ArrayList<>(words);
                        mPickedWord = "";
                        renderSuggestWords(mSuggestWords, "");
                        mResultTitle.setText("搜索结果");
                        mHint.setText(found.isEmpty() ? "请点选上方联想词搜索" : ("共 " + found.size() + " 部"));
                        applyResults(found);
                        if (mScroll != null) mScroll.scrollTo(0, 0);
                    }
                }
                if (mQueued) {
                    mQueued = false;
                    schedule(SUGGEST_DELAY_MS);
                }
            });
        });
    }

    private void clearSuggestWords() {
        mSuggestWords.clear();
        if (mSuggestRow != null) {
            mSuggestRow.removeAllViews();
            mSuggestRow.setVisibility(View.GONE);
        }
    }

    /** 顶部单行横向联想词切换条：高亮当前词，点选任意词立即切换正式搜索。 */
    private void renderSuggestWords(List<String> words, String activeWord) {
        if (mSuggestRow == null) return;
        mSuggestRow.removeAllViews();
        if (words == null || words.isEmpty()) {
            mSuggestRow.setVisibility(View.GONE);
            return;
        }
        LinearLayout row = Ui.row(ctx);
        row.setClipChildren(false);
        row.setClipToPadding(false);
        int leftExit = mKeyboard == null || mKeyboard.letterM() == null ? mNavId : mKeyboard.letterM().getId();
        for (int i = 0; i < words.size(); i++) {
            final String kw = words.get(i);
            final boolean active = kw.equals(activeWord);
            TextView chip = Ui.text(ctx, kw, 14, Ui.TEXT, active);
            chip.setGravity(Gravity.CENTER);
            chip.setSingleLine(true);
            chip.setPadding(Ui.dp(ctx, 16), 0, Ui.dp(ctx, 16), 0);
            chip.setFocusable(true);
            chip.setFocusableInTouchMode(true);
            Ui.tile(chip, false, active, 100);
            chip.setOnFocusChangeListener((v, f) -> Ui.tile(chip, f, active, 100));
            if (i == 0 && leftExit != 0) chip.setNextFocusLeftId(leftExit);
            chip.setOnClickListener(v -> searchByKeyword(kw));
            LinearLayout.LayoutParams lp = Ui.lp(-2, Ui.dp(ctx, 38));
            lp.rightMargin = Ui.dp(ctx, 10);
            row.addView(chip, lp);
        }
        mSuggestRow.addView(row);
        mSuggestRow.setVisibility(View.VISIBLE);
    }

    /** 点击联想建议词后，保持联想词条高亮切换，并以该词发起正式搜索。 */
    private void searchByKeyword(final String kw) {
        if (kw == null || kw.trim().isEmpty()) return;
        final String keyword = kw.trim();
        mPickedWord = keyword;
        remember(keyword);
        final int gen = ++mGen;
        mQueued = false;
        renderSuggestWords(mSuggestWords, keyword);
        mResultTitle.setText("搜索「" + keyword + "」");
        mHint.setText("正在搜索…");
        applyResults(new ArrayList<>());
        if (mScroll != null) mScroll.scrollTo(0, 0);
        App.io().execute(() -> {
            List<Series> found = new ArrayList<>();
            try {
                OnlineSearch.Page page = OnlineSearch.page(keyword, 1);
                if (page != null && page.items != null) found.addAll(page.items);
            } catch (Exception ignored) {
            }
            final List<Series> result = found;
            host.runOnUiThread(() -> {
                if (gen != mGen) return;
                if (result.isEmpty()) {
                    mHint.setText("未找到相关短剧");
                } else {
                    mHint.setText("共 " + result.size() + " 部");
                    applyResults(result);
                }
            });
        });
    }

    /** 去首尾空白、把「·」还原成空格、合并连续空格、限制长度。 */
    private static String normalize(String raw) {
        if (raw == null) return "";
        StringBuilder out = new StringBuilder(raw.length());
        boolean space = false;
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            boolean sep = c == ' ' || c == '\t' || c == '\u00b7';
            if (sep) {
                if (!space && out.length() > 0) out.append(' ');
                space = true;
            } else {
                out.append(c);
                space = false;
            }
        }
        String q = out.toString().trim();
        if (q.length() > MAX_QUERY) q = q.substring(0, MAX_QUERY);
        return q;
    }

    // ------------------------------------------------------------ 搜索结果

    /** 结果栏宽度 = 行宽 − 键盘宽 − 间距，只在行宽变化时算一次。 */
    private void applyResultsWidth() {
        if (mKeyboardRow == null || mKeyboardRow.getChildCount() < 2) return;
        mKeyboardRow.post(() -> {
            int rowWidth = mKeyboardRow.getWidth();
            if (rowWidth <= 0) return;
            View results = mKeyboardRow.getChildAt(1);
            int width = Math.max(0, rowWidth - Ui.dp(ctx, LetterKeyboard.WIDTH_DP) - Ui.dp(ctx, GAP_DP));
            LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) results.getLayoutParams();
            if (lp.width != width) {
                lp.width = width;
                results.setLayoutParams(lp);
            }
        });
    }

    /**
     * 把结果交给网格。网格还没完成布局时先挂起：否则 CardGrid 的可见性刷新会跑在行测量
     * 之前，把卡片全判成不可见（封面不加载，且之后没有事件再触发）。
     */
    private void applyResults(List<Series> list) {
        mPendingResults = list;
        if (mGrid.getWidth() <= 0) {
            if (mPendingApply != null) {
                ViewTreeObserver observer = mGrid.getViewTreeObserver();
                if (observer.isAlive()) observer.removeOnPreDrawListener(mPendingApply);
            }
            mPendingApply = new ViewTreeObserver.OnPreDrawListener() {
                @Override public boolean onPreDraw() {
                    ViewTreeObserver observer = mGrid.getViewTreeObserver();
                    if (observer.isAlive()) observer.removeOnPreDrawListener(this);
                    mPendingApply = null;
                    flushResults();
                    return true;
                }
            };
            mGrid.getViewTreeObserver().addOnPreDrawListener(mPendingApply);
            return;
        }
        flushResults();
    }

    private void flushResults() {
        List<Series> data = mPendingResults;
        mPendingResults = null;
        if (data != null) mGrid.setData(data);
    }

    // ------------------------------------------------------------ 热搜

    /** 空输入时的默认内容；hint 非空时用来解释「为什么没有搜索结果」。 */
    private void renderHot(String hint) {
        if (mResultTitle == null) return;
        if (!normalize(mQuery).isEmpty()) return;   // 有输入时交给联想
        clearSuggestWords();
        mResultTitle.setVisibility(View.VISIBLE);
        mHint.setVisibility(View.VISIBLE);
        mGrid.setVisibility(View.VISIBLE);
        renderHistory();
        mResultTitle.setText("热搜榜");
        if (mHotPicks.isEmpty()) {
            mHint.setText(hint != null ? hint : (mHotFailed ? "热搜暂不可用" : "热搜加载中…"));
            applyResults(new ArrayList<>());        // 清掉旧结果，避免标题与内容不一致
        } else {
            mHint.setText(hint == null ? "" : hint);
            applyResults(mHotPicks);
        }
    }

    private void loadHot() {
        if (mHotLoaded) return;
        mHotLoaded = true;
        App.io().execute(() -> {
            List<Series> picks = new ArrayList<>();
            try {
                picks = Repo.rank("ranklist_hot_search_sc", null, 12);
            } catch (Exception ignored) {
            }
            final List<Series> got = picks;
            host.runOnUiThread(() -> {
                mHotPicks.clear();
                mHotPicks.addAll(got);
                mHotFailed = got.isEmpty();
                if (mHotFailed) mHotLoaded = false;   // 失败的话下次进页面再试
                if (normalize(mQuery).isEmpty()) renderHot(null);
            });
        });
    }

    // ------------------------------------------------------------ 搜索历史

    private void reloadHistory() {
        mHistory.clear();
        try {
            org.json.JSONArray a = new org.json.JSONArray(App.prefs().getString("fast_search_history", "[]"));
            for (int i = 0; i < a.length(); i++) mHistory.add(a.getString(i));
        } catch (Exception ignored) {
        }
    }

    private void remember(String q) {
        mHistory.remove(q);
        mHistory.add(0, q);
        while (mHistory.size() > HISTORY_MAX) mHistory.remove(mHistory.size() - 1);
        App.prefs().edit().putString("fast_search_history", new org.json.JSONArray(mHistory).toString()).apply();
    }

    /** 渲染搜索历史 chips；点一条把字母填回输入框并重新出结果。 */
    private void renderHistory() {
        if (mHistoryRow == null) return;
        mHistoryRow.removeAllViews();
        boolean empty = normalize(mQuery).isEmpty();
        int available = mResultsColumn == null ? 0 : mResultsColumn.getWidth();
        if (!empty || mHistory.isEmpty() || available <= 0) {
            if (empty && !mHistory.isEmpty() && available <= 0 && !mHistoryPending) {
                // 还没完成布局：稍后再算一次，保证按真实宽度裁剪
                mHistoryPending = true;
                mScroll.post(() -> { mHistoryPending = false; renderHistory(); });
            }
            mHistoryHead.setVisibility(View.GONE);
            mHistoryRow.setVisibility(View.GONE);
            return;
        }
        LinearLayout row = Ui.row(ctx);
        row.setClipChildren(false);
        row.setClipToPadding(false);
        int used = 0;
        for (final String text : mHistory) {
            TextView chip = Ui.text(ctx, text, 15, Ui.TEXT, false);
            chip.setGravity(Gravity.CENTER);
            chip.setSingleLine(true);
            chip.setPadding(Ui.dp(ctx, 16), 0, Ui.dp(ctx, 16), 0);
            chip.setFocusable(true);
            Ui.tile(chip, false, false, 100);
            chip.setOnFocusChangeListener((v, f) -> Ui.tile(chip, f, false, 100));
            chip.setOnClickListener(v -> {
                mPickedWord = "";
                mQuery = text;
                syncQueryView();
                schedule(0);
            });
            View mKey = mKeyboard == null ? null : mKeyboard.letterM();
            if (mKey != null) chip.setNextFocusLeftId(mKey.getId());   // 历史 chip 按左回键盘 M
            LinearLayout.LayoutParams lp = Ui.lp(-2, Ui.dp(ctx, 38));
            lp.rightMargin = Ui.dp(ctx, 10);
            // 只显示能放进右栏宽度的条数：超出的不显示，避免横向滚动把候选挤到键盘上
            int maxChip = Math.max(Ui.dp(ctx, 120), available / 2);
            chip.setMaxWidth(maxChip);
            chip.setEllipsize(android.text.TextUtils.TruncateAt.END);
            chip.measure(View.MeasureSpec.makeMeasureSpec(maxChip, View.MeasureSpec.AT_MOST),
                    View.MeasureSpec.makeMeasureSpec(Ui.dp(ctx, 38), View.MeasureSpec.EXACTLY));
            int chipWidth = chip.getMeasuredWidth() + Ui.dp(ctx, 10);
            if (used + chipWidth > available && used > 0) break;
            used += chipWidth;
            row.addView(chip, lp);
        }
        if (row.getChildCount() == 0) {
            mHistoryHead.setVisibility(View.GONE);
            mHistoryRow.setVisibility(View.GONE);
            return;
        }
        mHistoryRow.addView(row);
        mHistoryHead.setVisibility(View.VISIBLE);
        mHistoryRow.setVisibility(View.VISIBLE);
    }

    // ------------------------------------------------------------ 焦点与生命周期

    private void syncLeftExit() {
        int left = mKeyboard.letterM() == null ? mNavId : mKeyboard.letterM().getId();
        if (mGrid != null) mGrid.setLeftNavId(left);
    }

    /** 页内切回系统键盘：写偏好 → 标记搜索页待重建 → 强制重进搜索 tab（复用现有 API）。 */
    private void switchToSystemKeyboard() {
        App.prefs().edit().putInt("search_page", 0).apply();
        host.invalidateSearchPage();
        host.switchTab(ink.pengfei.lvguo.ui.RootActivity.TAB_SEARCH, true);
    }

    @Override
    public void onShow() {
        loadHot();
        renderHistory();
        syncLeftExit();
        if (normalize(mQuery).isEmpty()) renderHot(null);
    }

    @Override
    public boolean onBack() {
        if (insideResults(host.getCurrentFocus())) {
            mKeyboard.focusDelete();
            return true;
        }
        if (!mQuery.isEmpty() || !mPickedWord.isEmpty()) {
            mQuery = "";
            mPickedWord = "";
            syncQueryView();
            schedule(0);
            mKeyboard.focusLetterM();
            return true;
        }
        return false;
    }

    private boolean insideResults(View view) {
        View current = view;
        while (current != null) {
            if (current == mGrid || current == mSuggestRow) return true;
            if (!(current.getParent() instanceof View)) return false;
            current = (View) current.getParent();
        }
        return false;
    }

    @Override
    public void focusFirst() {
        if (mKeyboard != null) mKeyboard.focusLetterM();
    }

    @Override
    public void bindNav(int navViewId) {
        mNavId = navViewId;
        if (mKeyboard != null) mKeyboard.bindExits(0, navViewId);
        syncLeftExit();
    }
}
