package ink.pengfei.lvguo.ui.widget;

import android.content.Context;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import ink.pengfei.lvguo.ui.Ui;

/**
 * 快搜键盘：5 键一行，用「行 = LinearLayout」手工排，保证每一列严格对齐。
 *
 * <pre>
 * [      删除      ][  清空  ]     ← 删除跨 3 格，清空跨 2 格
 * [ A ][ B ][ C ][ D ][ E ]
 * [ F ][ G ][ H ][ I ][ J ]
 * [ K ][ L ][ M ][ N ][ O ]
 * [ P ][ Q ][ R ][ S ][ T ]
 * [ U ][ V ][ W ][ X ][ Y ]
 * [ Z ][   空格   ][  删除  ]     ← 空格、删除各跨 2 格
 * [ 1 ][ 2 ][ 3 ][ 4 ][ 5 ]
 * [ 6 ][ 7 ][ 8 ][ 9 ][ 0 ]
 * </pre>
 *
 * 删除出现两次（顶部大条 + Z 行右侧），因为它是高频操作。
 */
public final class LetterKeyboard extends LinearLayout {

    public interface Listener {
        void onChar(char c);

        void onBackspace();

        void onClear();
    }

    public static final int KEY_DP = 36;
    public static final int GAP_DP = 5;
    public static final int COLS = 5;
    public static final int ROWS = 9;
    public static final int WIDTH_DP = COLS * (KEY_DP + GAP_DP);
    public static final int HEIGHT_DP = ROWS * (KEY_DP + GAP_DP);

    /** 空格插入的可见符号（发送给服务端前会还原成普通空格）。 */
    public static final char SPACE_CHAR = '·';

    private static final String[] LETTER_ROWS = {"ABCDE", "FGHIJ", "KLMNO", "PQRST", "UVWXY"};
    private static final String DELETE_LABEL = "⌫";
    private static final String CLEAR_LABEL = "清空";
    private static final String SPACE_LABEL = "空格";

    private final Map<Character, TextView> keys = new LinkedHashMap<>();
    private final List<TextView> deleteKeys = new ArrayList<>();
    private final List<TextView> clearKeys = new ArrayList<>();
    private final List<View> leftEdge = new ArrayList<>();
    private final List<View> topRow = new ArrayList<>();
    private TextView spaceKey;
    private Listener listener;

    public LetterKeyboard(Context c) {
        super(c);
        setOrientation(VERTICAL);
        setClipChildren(false);
        setClipToPadding(false);
        int key = Ui.dp(c, KEY_DP);
        int gap = Ui.dp(c, GAP_DP);

        // 第 0 行：删除(3 格) + 清空(2 格)
        LinearLayout top = row(c, gap);
        TextView topDelete = keyView(c, DELETE_LABEL, unit(key, gap, 3), key);
        top.addView(topDelete, cell(unit(key, gap, 3), key, 0, gap));
        deleteKeys.add(topDelete);
        TextView topClear = keyView(c, CLEAR_LABEL, unit(key, gap, 2), key);
        top.addView(topClear, cell(unit(key, gap, 2), key, 1, gap));
        clearKeys.add(topClear);
        topRow.add(topDelete);
        topRow.add(topClear);
        leftEdge.add(topDelete);
        addView(top, rowLp(key, gap, 0));

        // 第 1-5 行：A-Y
        for (int r = 0; r < LETTER_ROWS.length; r++) {
            LinearLayout line = row(c, gap);
            String chars = LETTER_ROWS[r];
            for (int i = 0; i < COLS; i++) {
                char ch = chars.charAt(i);
                TextView view = keyView(c, String.valueOf(ch), key, key);
                keys.put(ch, view);
                line.addView(view, cell(key, key, i, gap));
                if (i == 0) leftEdge.add(view);
            }
            addView(line, rowLp(key, gap, r + 1));
        }

        // 第 6 行：Z + 空格(2 格) + 删除(2 格)
        LinearLayout zLine = row(c, gap);
        TextView z = keyView(c, "Z", key, key);
        keys.put('Z', z);
        zLine.addView(z, cell(key, key, 0, gap));
        leftEdge.add(z);
        spaceKey = keyView(c, SPACE_LABEL, unit(key, gap, 2), key);
        zLine.addView(spaceKey, cell(unit(key, gap, 2), key, 1, gap));
        TextView rowDelete = keyView(c, DELETE_LABEL, unit(key, gap, 2), key);
        zLine.addView(rowDelete, cell(unit(key, gap, 2), key, 2, gap));
        deleteKeys.add(rowDelete);
        addView(zLine, rowLp(key, gap, 6));

        // 第 7-8 行：1-9 再 0
        String digits = "1234567890";
        for (int r = 0; r < 2; r++) {
            LinearLayout line = row(c, gap);
            for (int i = 0; i < COLS; i++) {
                char ch = digits.charAt(r * COLS + i);
                TextView view = keyView(c, String.valueOf(ch), key, key);
                keys.put(ch, view);
                line.addView(view, cell(key, key, i, gap));
                if (i == 0) leftEdge.add(view);
            }
            addView(line, rowLp(key, gap, 7 + r));
        }

        wireFocus();
    }

    private int unit(int key, int gap, int span) {
        return span * key + (span - 1) * gap;
    }

    private LinearLayout row(Context c, int gap) {
        LinearLayout line = Ui.row(c);
        line.setClipChildren(false);
        return line;
    }

    private LinearLayout.LayoutParams rowLp(int key, int gap, int row) {
        LinearLayout.LayoutParams lp = Ui.lp(LayoutParams.WRAP_CONTENT, key);
        if (row > 0) lp.topMargin = gap;
        return lp;
    }

    private LinearLayout.LayoutParams cell(int width, int height, int index, int gap) {
        LinearLayout.LayoutParams lp = Ui.lp(width, height);
        if (index > 0) lp.leftMargin = gap;
        return lp;
    }

    private TextView keyView(Context c, String label, int width, int height) {
        int size = label.length() == 1 ? 15 : 13;
        if (DELETE_LABEL.equals(label)) size = 15;
        TextView view = Ui.text(c, label, size, Ui.TEXT, false);
        view.setGravity(Gravity.CENTER);
        view.setSingleLine(true);
        view.setIncludeFontPadding(false);
        view.setFocusable(true);
        view.setClickable(true);
        view.setId(View.generateViewId());
        view.setContentDescription(DELETE_LABEL.equals(label) ? "删除"
                : CLEAR_LABEL.equals(label) ? "清空" : SPACE_LABEL.equals(label) ? "空格" : label);
        Ui.tile(view, false, false, 8);
        view.setOnFocusChangeListener((v, focused) -> Ui.tile((TextView) v, focused, false, 8));
        view.setOnClickListener(v -> dispatch(label));
        view.setOnKeyListener((v, code, event) -> onHardwareKey(event));
        return view;
    }

    /** 行内左右按物理相邻连好；删除/清空按左统一回 M；Z 行单独连。 */
    private void wireFocus() {
        joinRow(keys.get('A'), keys.get('B'), keys.get('C'), keys.get('D'), keys.get('E'));
        joinRow(keys.get('F'), keys.get('G'), keys.get('H'), keys.get('I'), keys.get('J'));
        joinRow(keys.get('K'), keys.get('L'), keys.get('M'), keys.get('N'), keys.get('O'));
        joinRow(keys.get('P'), keys.get('Q'), keys.get('R'), keys.get('S'), keys.get('T'));
        joinRow(keys.get('U'), keys.get('V'), keys.get('W'), keys.get('X'), keys.get('Y'));
        joinRow(keys.get('1'), keys.get('2'), keys.get('3'), keys.get('4'), keys.get('5'));
        joinRow(keys.get('6'), keys.get('7'), keys.get('8'), keys.get('9'), keys.get('0'));

        TextView m = keys.get('M');
        TextView z = keys.get('Z');
        TextView rowDelete = deleteKeys.size() > 1 ? deleteKeys.get(1) : null;
        TextView topDelete = deleteKeys.get(0);
        TextView topClear = clearKeys.get(0);

        // Z 行：Z ← → 空格 ← → 删除（删除按左回到旁边的空格，不跳 M）
        if (z != null && spaceKey != null) z.setNextFocusRightId(spaceKey.getId());
        if (spaceKey != null) {
            if (z != null) spaceKey.setNextFocusLeftId(z.getId());
            if (rowDelete != null) spaceKey.setNextFocusRightId(rowDelete.getId());
        }
        if (rowDelete != null && spaceKey != null) rowDelete.setNextFocusLeftId(spaceKey.getId());

        // 顶部大条：删除 ← → 清空；清空按左到旁边的删除；删除按左回 M；删除按↓到 C
        topDelete.setNextFocusRightId(topClear.getId());
        topClear.setNextFocusLeftId(topDelete.getId());
        if (m != null) topDelete.setNextFocusLeftId(m.getId());
        TextView c = keys.get('C');
        if (c != null) topDelete.setNextFocusDownId(c.getId());

        // 空格 ↑ 到 W，↓ 到 3
        if (spaceKey != null) {
            TextView w = keys.get('W');
            TextView three = keys.get('3');
            if (w != null) spaceKey.setNextFocusUpId(w.getId());
            if (three != null) spaceKey.setNextFocusDownId(three.getId());
        }
    }

    private void joinRow(TextView... row) {
        for (int i = 0; i < row.length; i++) {
            TextView view = row[i];
            if (view == null) continue;
            if (i > 0 && row[i - 1] != null) view.setNextFocusLeftId(row[i - 1].getId());
            if (i < row.length - 1 && row[i + 1] != null) view.setNextFocusRightId(row[i + 1].getId());
        }
    }

    private boolean onHardwareKey(KeyEvent event) {
        if (event == null || event.getAction() != KeyEvent.ACTION_DOWN) return false;
        int code = event.getKeyCode();
        if (code >= KeyEvent.KEYCODE_A && code <= KeyEvent.KEYCODE_Z) {
            dispatch(String.valueOf((char) ('A' + code - KeyEvent.KEYCODE_A)));
            return true;
        }
        if (code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9) {
            dispatch(String.valueOf((char) ('0' + code - KeyEvent.KEYCODE_0)));
            return true;
        }
        if (code == KeyEvent.KEYCODE_DEL) {
            if (listener != null) listener.onBackspace();
            return true;
        }
        return false;
    }

    private void dispatch(String label) {
        if (listener == null) return;
        if (DELETE_LABEL.equals(label)) {
            listener.onBackspace();
        } else if (CLEAR_LABEL.equals(label)) {
            listener.onClear();
        } else if (SPACE_LABEL.equals(label)) {
            listener.onChar(SPACE_CHAR);
        } else {
            listener.onChar(Character.toLowerCase(label.charAt(0)));
        }
    }

    public void setListener(Listener value) {
        listener = value;
    }

    public View firstKey() {
        TextView a = keys.get('A');
        return a == null ? getChildAt(0) : a;
    }

    /** 字母 M 的视图：快搜模式下作为结果区「按左」的落点。 */
    public View letterM() {
        return keys.get('M');
    }

    /** 默认落点 / 删除键按左的统一落点。 */
    public void focusLetterM() {
        TextView m = keys.get('M');
        if (m != null) m.requestFocus();
    }

    /** 从候选区按返回时落到删除键。 */
    public void focusDelete() {
        if (!deleteKeys.isEmpty()) deleteKeys.get(0).requestFocus();
    }

    /** 键盘边界出口：↑ 到快搜按钮（顶部那行），← 到左侧导航栏（第一列）。 */
    public void bindExits(int upId, int leftId) {
        if (upId != 0) for (View view : topRow) view.setNextFocusUpId(upId);
        if (leftId != 0) for (View view : leftEdge) view.setNextFocusLeftId(leftId);
    }
}
