package ink.pengfei.lvguo.net;

import ink.pengfei.lvguo.core.CoreBridge;
import ink.pengfei.lvguo.model.Series;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 在线搜索与联想词接口（统一委托给 {@link CoreBridge}，支持直达剧集与首字母拼音联想）。
 */
public final class OnlineSearch {
    private OnlineSearch() {}

    public static final class Page {
        public final List<Series> items = new ArrayList<>();
        public int number, total;
        public boolean more;
    }

    public static final class SuggestResult {
        public final List<String> words = new ArrayList<>();
        public final List<Series> series = new ArrayList<>();
    }

    private static final long SUGGEST_TTL_MS = 120_000L;
    private static final int SUGGEST_CACHE_MAX = 24;
    private static final class CacheEntry {
        final long at;
        final SuggestResult value;
        CacheEntry(long at, SuggestResult value) { this.at = at; this.value = value; }
    }
    private static final LinkedHashMap<String, CacheEntry> SUGGEST_CACHE =
            new LinkedHashMap<String, CacheEntry>(32, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, CacheEntry> eldest) {
                    return size() > SUGGEST_CACHE_MAX;
                }
            };

    public static SuggestResult suggestRich(String query) throws Exception {
        SuggestResult out = new SuggestResult();
        if (query == null || query.trim().isEmpty()) return out;
        String q = query.trim();
        String key = q.toLowerCase();
        long now = System.currentTimeMillis();
        synchronized (SUGGEST_CACHE) {
            CacheEntry hit = SUGGEST_CACHE.get(key);
            if (hit != null && now - hit.at <= SUGGEST_TTL_MS) return hit.value;
        }
        JSONObject data = CoreBridge.call("suggest", new JSONObject().put("q", q));
        JSONArray arr = data.optJSONArray("items");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String w = arr.optString(i).trim();
                if (!w.isEmpty()) out.words.add(w);
            }
        }
        List<Series> parsed = Repo.parseSeriesList(data.optJSONArray("series"));
        if (!parsed.isEmpty()) {
            out.series.addAll(parsed);
            Catalog.merge(parsed);
        }
        if (!out.words.isEmpty() || !out.series.isEmpty()) {
            synchronized (SUGGEST_CACHE) {
                SUGGEST_CACHE.put(key, new CacheEntry(now, out));
            }
        }
        return out;
    }

    public static List<String> suggest(String query) throws Exception {
        return suggestRich(query).words;
    }

    public static Page page(String query, int number) throws Exception {
        JSONObject p = new JSONObject()
                .put("q", query == null ? "" : query.trim())
                .put("page", Math.max(1, number));
        JSONObject data = CoreBridge.call("search", p);
        Page page = new Page();
        page.number = data.optInt("page", Math.max(1, number));
        page.total = data.optInt("total", 0);
        page.more = data.optBoolean("more", false);
        List<Series> parsed = Repo.parseSeriesList(data.optJSONArray("items"));
        page.items.addAll(parsed);
        Catalog.merge(parsed);
        return page;
    }
}
