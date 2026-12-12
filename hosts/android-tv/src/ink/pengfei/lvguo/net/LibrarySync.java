package ink.pengfei.lvguo.net;

import ink.pengfei.lvguo.App;
import ink.pengfei.lvguo.core.CoreBridge;
import ink.pengfei.lvguo.store.Store;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 本地剧库与 Core 本地数据库协调器。
 */
public final class LibrarySync implements Store.Sync {
    private static final ExecutorService SYNC_POOL = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "lvguo-sync");
        t.setDaemon(true);
        return t;
    });

    private static volatile boolean initialized;
    private static volatile boolean historyLoaded;
    private static volatile boolean historyOk;
    private static final List<HistoryReady> HISTORY_WAITERS = new ArrayList<>();

    public interface HistoryReady {
        void finished(boolean success);
    }

    private LibrarySync() {}

    public static synchronized void init() {
        if (initialized) return;
        initialized = true;
        Store.setSync(new LibrarySync());
        SYNC_POOL.execute(() -> {
            Session.refreshFromCore();
            try { Account.checkReservations(); } catch (Throwable ignored) { }
            pullSyncInternal();
        });
    }

    public static void keepAlive() {
        SYNC_POOL.execute(Session::refreshFromCore);
    }

    public static void keepAliveIfStale() {
        SYNC_POOL.execute(Session::refreshFromCore);
    }

    public static void preloadHistory() {
        SYNC_POOL.execute(LibrarySync::pullSyncInternal);
    }

    public static synchronized boolean historyReady() {
        return historyLoaded;
    }

    public static void whenHistoryReady(HistoryReady callback) {
        if (callback == null) return;
        boolean done;
        boolean ok;
        synchronized (LibrarySync.class) {
            done = historyLoaded;
            ok = historyOk;
            if (!done) HISTORY_WAITERS.add(callback);
        }
        if (done) callback.finished(ok);
    }

    public static void pull() {
        SYNC_POOL.execute(LibrarySync::pullSyncInternal);
    }

    public static void flushProgress() {
        // Core 每次接收 progress.report 时即已在本机落盘
    }

    public static synchronized String historyClearStatus(long id) {
        return "done";
    }

    private static void pullSyncInternal() {
        boolean ok = false;
        long gen = Session.generation();
        try {
            // Read Core first so an existing Core record always wins over a stale Android cache.
            List<Account.Entry> hist = Account.history(100000);
            List<Account.Entry> favs = Account.favorites();
            java.util.Set<String> coreHistoryIds = new java.util.HashSet<>();
            for (Account.Entry entry : hist) if (entry != null) coreHistoryIds.add(entry.seriesId);
            java.util.Set<String> coreFavoriteIds = new java.util.HashSet<>();
            for (Account.Entry entry : favs) if (entry != null) coreFavoriteIds.add(entry.seriesId);

            // Migrate only Android-only records before replacing the Android mirror.
            // This avoids losing old local data that was never copied into Core.
            boolean migrated = false;
            for (Store.Item item : Store.favorites()) {
                if (item == null || item.seriesId == null || item.seriesId.isEmpty()
                        || coreFavoriteIds.contains(item.seriesId)) continue;
                Account.setFavorite(item.seriesId, true, item.title, item.cover);
                migrated = true;
            }
            for (Store.Item item : Store.history()) {
                if (item == null || item.seriesId == null || item.seriesId.isEmpty()
                        || item.vid == null || item.vid.isEmpty()
                        || coreHistoryIds.contains(item.seriesId)) continue;
                Account.reportHistory(item.seriesId, item.title, item.vid, Math.max(0, item.episodeIndex),
                        item.cover, Math.max(0, item.episodeCount), Math.max(0, item.positionMs));
                migrated = true;
            }
            if (migrated) {
                hist = Account.history(100000);
                favs = Account.favorites();
            }
            Store.replaceFromCloudIfCurrent("history", hist, gen);
            Store.replaceFromCloudIfCurrent("fav", favs, gen);
            ok = true;
        } catch (Throwable ignored) {}

        List<HistoryReady> waiters;
        synchronized (LibrarySync.class) {
            historyLoaded = true;
            historyOk = ok;
            waiters = new ArrayList<>(HISTORY_WAITERS);
            HISTORY_WAITERS.clear();
        }
        for (HistoryReady cb : waiters) {
            try { cb.finished(ok); } catch (RuntimeException ignored) {}
        }
    }

    @Override
    public void favorite(String seriesId, boolean add) {
        SYNC_POOL.execute(() -> {
            try {
                Store.Item item = null;
                for (Store.Item candidate : Store.favorites()) {
                    if (candidate != null && seriesId.equals(candidate.seriesId)) { item = candidate; break; }
                }
                Account.setFavorite(seriesId, add,
                        item == null ? "" : item.title,
                        item == null ? "" : item.cover);
            } catch (Throwable ignored) {}
        });
    }

    @Override
    public void historyDeleted(List<Store.Item> entries) {
        SYNC_POOL.execute(() -> {
            try {
                Account.deleteHistory(entries);
            } catch (Throwable ignored) {}
        });
    }

    @Override
    public long historyCleared(List<Store.Item> localEntries, long requestedAt) {
        historyDeleted(localEntries);
        return System.currentTimeMillis();
    }

    @Override
    public void progress(String seriesId, String vid, int episodeIndex, int positionMs, int durationMs) {
        final long gen = Session.generation();
        final Store.Item cur = Store.watched(seriesId);
        final int epCount = cur != null ? Math.max(0, cur.episodeCount) : 0;
        SYNC_POOL.execute(() -> {
            try {
                Account.uploadProgress(seriesId, vid, episodeIndex, positionMs, durationMs, epCount);
                Store.progressSynced(seriesId, episodeIndex, positionMs, gen);
            } catch (Throwable ignored) {}
        });
    }
}
