/* 绿果统一前端（Apple TV 风格）：Web 端与 PC 端共用，按 /api/capabilities 动态开启 PC 高级能力。 */
(function () {
  'use strict';
  var $ = LV.$, $$ = LV.$$, esc = LV.esc, api = LV.api;
  var view = $('#view'), nav = $('#nav'), navbg = $('#navbg');
  var hist = [], cache = {}, cleanups = [];
  var recentPlayback = new Map(), historyRequest = 0, historyLoaded = false;
  var favIds = new Set(), favIdsLoaded = false, favIdsPending = null;
  function clearFavCache() { favIds.clear(); favIdsLoaded = false; favIdsPending = null; }
  function setFavCache(id, on) {
    if (!id) return;
    var k = String(id);
    if (on) favIds.add(k); else favIds.delete(k);
  }
  function ensureFavIds(force) {
    if (favIdsLoaded && !force) return Promise.resolve(favIds);
    if (favIdsLoaded && !force) return Promise.resolve(favIds);
    if (favIdsPending && !force) return favIdsPending;
    favIdsPending = api('/api/favorites').then(function (r) {
      favIds.clear();
      ((r && r.items) || []).forEach(function (c) { setFavCache(c.seriesId || c.id, true); });
      favIdsLoaded = true;
      return favIds;
    }).catch(function () { return favIds; }).then(function (s) { favIdsPending = null; return s; });
    return favIdsPending;
  }
  var TTL = 90 * 1000, BOARDS = null;
  var memo = {}, pendingRestore = 0, navFresh = false, curRoute = '', hasHero = false;
  var BASE = (/^\/(?:pc|preview)(?=\/|$)/.exec(location.pathname) || [''])[0];

  // ------------------------------------------------------------ 小工具
  function remember(list) { (list || []).forEach(function (s) { var id = s.id || s.seriesId; if (id) cache[id] = Object.assign(cache[id] || {}, s); }); }
  var diagPlayback = LV.diagPlayback = {
    def: '', codec: '', width: 0, height: 0, fps: 0,
    readyState: 0, bufferSec: 0, droppedFrames: 0, totalFrames: 0, gpuFx: 'off',
    updatedAt: 0, events: []
  };
  function recordDiagEvent(stage, detail) {
    diagPlayback.updatedAt = Date.now();
    diagPlayback.events.unshift({ time: Date.now(), stage: stage, detail: String(detail || '') });
    if (diagPlayback.events.length > 20) diagPlayback.events.length = 20;
  }
  function cleanup() { cleanups.splice(0).forEach(function (f) { try { f(); } catch (e) {} }); }
  function hasNativeIpc() { return !!(window.ipc && typeof window.ipc.postMessage === 'function'); }
  function releaseAllMediaElements() {
    try {
      $$('video,audio').forEach(function (m) {
        try { m.pause(); m.removeAttribute('src'); m.load(); } catch (e) {}
      });
    } catch (e) {}
  }
  window.addEventListener('pagehide', function () {
    if (typeof window.__lvFlushPlayer === 'function') { try { window.__lvFlushPlayer(); } catch (e) {} }
    releaseAllMediaElements();
  });
  function sendWinAction(action) {
    if (action === 'close') {
      if (typeof window.__lvFlushPlayer === 'function') { try { window.__lvFlushPlayer(); } catch (e) {} }
      releaseAllMediaElements();
    }
    if (hasNativeIpc()) {
      try { window.ipc.postMessage(JSON.stringify({ type: 'win', action: action })); return true; } catch (e) { return false; }
    }
    if (action === 'close') {
      try { window.close(); } catch (e) {}
      if (isStandalonePlay()) {
        setTimeout(function () { if (history.length > 1) history.back(); else go('/'); }, 60);
      }
      return true;
    }
    return false;
  }
  (function () {
    var tb = $('#topbar');
    if (!tb) return;
    tb.addEventListener('click', function (e) {
      var b = e.target.closest('[data-win]');
      if (b) { e.stopPropagation(); sendWinAction(b.dataset.win); }
    });
    tb.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || !LV.caps || !LV.caps.customTitlebar) return;
      if (e.target.closest('input,button,a,form,#topSuggest,[data-win]')) return;
      sendWinAction('drag');
    });
    tb.addEventListener('dblclick', function (e) {
      if (!LV.caps || !LV.caps.customTitlebar) return;
      if (e.target.closest('input,button,a,form,#topSuggest,[data-win]')) return;
      sendWinAction('maximize');
    });
  })();
  function brandName() { return (LV.caps && LV.caps.desktop) ? '绿果PC' : '绿果WEB'; }
  function isShowFps() { return !!LV.get('showFps'); }
  function title(t) { document.title = t ? t + ' - ' + brandName() : brandName(); }
  function mount(h) { view.innerHTML = '<div class="page">' + h + '</div>'; return view.firstChild; }
  function head(t, sub) { return '<div class="ph"><h1 class="lt">' + t + '</h1>' + (sub ? '<p>' + sub + '</p>' : '') + '</div>'; }
  function empty(icon, h, sub, btn) { return '<div class="empty"><i>' + ic(icon) + '</i><b>' + esc(h) + '</b>' + (sub ? '<div>' + esc(sub) + '</div>' : '') + (btn || '') + '</div>'; }
  function failed(msg) { return empty('refresh', '加载失败', msg, '<button class="btn primary" data-retry>' + ic('refresh') + '重试</button>'); }
  function cats(s, n) { return (s.category || '').split(',').filter(Boolean).slice(0, n || 2); }
  function playsShort(n) { return LV.plays(n).replace('次播放', ''); }
  function hl(text, q) {
    text = esc(text); if (!q) return text;
    var e = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp('(' + e + ')', 'ig'), '<mark>$1</mark>');
  }
  // 取榜单前 want 部：第一页常常很少，最多再翻 3 页
  async function boardItems(id, want) {
    var list = [], seen = {}, off = 0, sess = '';
    for (var k = 0; k < 4 && list.length < want; k++) {
      var r = await api('/api/rank', { query: { board: id, offset: off, session: sess }, ttl: TTL });
      r.items.forEach(function (s) { if (!seen[s.id] && list.length < want) { seen[s.id] = 1; list.push(s); } });
      if (!r.more || !r.items.length) break; off = r.next; sess = r.session;
    }
    remember(list); return list;
  }
  async function boards() { if (!BOARDS) BOARDS = (await api('/api/category/options', { query: { type: 'all' }, ttl: 600000 })).boards; return BOARDS; }

  // ------------------------------------------------------------ 组件
  function card(s, o) {
    o = o || {}; var id = s.id || s.seriesId, eps = s.episodes || s.episodeCount, isOff = !!(s.unavailable || offIds[id]);
    return '<button class="card' + (o.i != null ? ' rise' : '') + (isOff ? ' off' : '') + '"' + (o.i != null ? ' style="--i:' + Math.min(o.i, 17) + '"' : '') + (isOff ? ' data-off="' + id + '" aria-disabled="true"' : ' data-id="' + id + '"') + '><div class="poster">' + LV.img(s.cover, s.title, o.w || 360) +
      (o.rank ? '<span class="rk' + (o.rank <= 3 ? ' top' : '') + '">' + o.rank + '</span>' : '') +
      (isOff ? '<span class="badge off">已下架</span>' : (eps && !o.nobadge ? '<span class="badge">' + eps + '集</span>' : '')) + (o.x ? '<span class="x" data-x="' + o.x + '" title="移除">' + ic('close') + '</span>' : '') + '</div>' +
      '<div class="t">' + (o.th || esc(s.title)) + '</div>' + (o.sub ? '<div class="s">' + esc(o.sub) + '</div>' : '') + '</button>';
  }
  function cardSk(n) { return Array.from({ length: n }, function () { return '<div class="card sk"><div class="poster skel"></div><div class="t skel"></div></div>'; }).join(''); }
  function gridCols() {
    var g = $('.grid');
    var n = parseInt(getComputedStyle(g || document.documentElement).getPropertyValue('--n'), 10);
    if (n > 0) return n;
    return innerWidth <= 760 ? 3 : innerWidth <= 1366 ? 5 : innerWidth >= 2000 ? 8 : innerWidth >= 1680 ? 7 : 6;
  }
  function gridSk(rows) { return cardSk(gridCols() * (rows || 2)); }
  function cwCard(c, i, del) {
    var pr = c.episodeCount ? Math.min(1, (c.episodeIndex + (c.positionMs > 0 ? 0.5 : 0)) / c.episodeCount) : 0;
    return '<button class="cw" data-cw="' + c.seriesId + '"><div class="bgx">' + LV.img(c.cover, '', 200) + '</div><div class="pp">' + LV.img(c.cover, c.title, 240) + '</div>' +
      '<div class="info"><b>' + esc(c.title) + '</b><span>第 ' + (c.episodeIndex + 1) + ' 集' + (c.episodeCount ? ' / 共 ' + c.episodeCount + ' 集' : '') + ' · ' + LV.ago(c.time) + '</span><div class="pb"><i style="width:' + pr * 100 + '%"></i></div></div>' +
      '<span class="go">' + ic('play2') + '</span>' + (del ? '<span class="del" data-x="history" title="删除记录">' + ic('close') + '</span>' : '') + '</button>';
  }
  function cwSk(n) { return Array.from({ length: n }, function () { return '<div class="cw sk skel"></div>'; }).join(''); }
  function cwRich(c, count) {
    var pr = c.episodeCount ? Math.min(1, (c.episodeIndex + (c.positionMs > 0 ? 0.5 : 0)) / c.episodeCount) : 0;
    var pctText = c.episodeCount ? Math.round(pr * 100) + '%' : '';
    var seenSec = Math.floor((c.positionMs || 0) / 1000);
    var posHint = seenSec > 0 ? '已看 ' + LV.time(seenSec) : '刚开始播放';
    var known = cache[c.seriesId] || {};
    var catList = cats(known, 3);
    var metaBits = ['第 ' + ((c.episodeIndex || 0) + 1) + ' 集' + (c.episodeCount ? ' / 共 ' + c.episodeCount + ' 集' : ''), posHint, LV.ago(c.time)].concat(catList).filter(Boolean);
    var introTxt = known.intro || '';
    if (count === 1) {
      return '<div class="cw-rich spot" data-cw-card="' + c.seriesId + '" data-cw="' + c.seriesId + '">' +
        '<div class="cw-bg" style="background-image:url(\'' + esc(LV.sized(c.cover, 200)) + '\')"></div>' +
        '<div class="cw-scrim"></div>' +
        '<div class="cw-poster">' + LV.img(c.cover, c.title, 400) + '</div>' +
        '<div class="cw-body">' +
        '<div class="cw-kick"><i></i><span>继续观看</span>' + (pctText ? '<em class="cw-pct">已看 ' + pctText + '</em>' : '') + '</div>' +
        '<div class="cw-top"><b>' + esc(c.title) + '</b></div>' +
        '<div class="cw-pills" data-cw-pills>' + metaBits.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>' +
        '<p class="cw-intro' + (introTxt ? '' : ' empty') + '" data-cw-intro>' + esc(introTxt || '点击继续从上次断点无缝接续观看，或查看全部分集与剧集简介') + '</p>' +
        '<div class="cw-foot">' +
        '<div class="cw-prog"><div class="cw-pb"><i style="width:' + (pr * 100) + '%"></i></div></div>' +
        '<div class="cw-acts"><button type="button" class="btn primary" data-play="' + c.seriesId + '">' + ic('play2') + '<span>继续播放 第 ' + ((c.episodeIndex || 0) + 1) + ' 集</span></button>' +
        '<button type="button" class="btn glass" data-info="' + c.seriesId + '"><span>剧集详情</span>' + ic('chev') + '</button></div>' +
        '</div></div></div>';
    }
    return '<div class="cw-rich" data-cw-card="' + c.seriesId + '" data-cw="' + c.seriesId + '">' +
      '<div class="cw-bg" style="background-image:url(\'' + esc(LV.sized(c.cover, 200)) + '\')"></div>' +
      '<div class="cw-poster">' + LV.img(c.cover, c.title, 360) + '</div>' +
      '<div class="cw-body">' +
      '<div class="cw-top"><b>' + esc(c.title) + '</b><small>' + LV.ago(c.time) + '</small></div>' +
      '<div class="cw-sub">第 ' + ((c.episodeIndex || 0) + 1) + ' 集' + (c.episodeCount ? ' / 共 ' + c.episodeCount + ' 集' : '') + ' · ' + posHint + (pctText ? ' · ' + pctText : '') + '</div>' +
      (introTxt ? '<p class="cw-intro" data-cw-intro>' + esc(introTxt) + '</p>' : '<p class="cw-intro empty" data-cw-intro></p>') +
      '<div class="cw-pb"><i style="width:' + (pr * 100) + '%"></i></div>' +
      '</div>' +
      '<button type="button" class="cw-go" data-play="' + c.seriesId + '" aria-label="继续播放">' + ic('play2') + '</button>' +
      '</div>';
  }
  // 继续观看 / 本机记录的小卡（TV 风：小海报 + 进度条），点卡续播（data-cw）
  function cwMini(c, i, del) {
    var pr = c.episodeCount ? Math.min(1, (c.episodeIndex + (c.positionMs > 0 ? 0.5 : 0)) / c.episodeCount) : 0;
    return '<button class="card rise" style="--i:' + Math.min(i, 17) + '" data-cw="' + c.seriesId + '"><div class="poster">' + LV.img(c.cover, c.title, 360) +
      '<div class="cwpb"><i style="width:' + pr * 100 + '%"></i></div>' +
      (del ? '<span class="x" data-x="history" title="移除记录">' + ic('close') + '</span>' : '') + '</div>' +
      '<div class="t">' + esc(c.title) + '</div><div class="s">看到第 ' + ((c.episodeIndex || 0) + 1) + ' 集' + (c.episodeCount ? ' / 共 ' + c.episodeCount + ' 集' : '') + '</div></button>';
  }
  function crRow(s, no, i) {
    var meta = [s.episodes ? '全 ' + s.episodes + ' 集' : '', LV.plays(s.plays)].concat(cats(s, 2)).filter(Boolean).join(' · ');
    return '<button class="cr" data-id="' + s.id + '"><span class="rn">' + no + '</span><div class="poster">' + LV.img(s.cover, s.title, 160) + '</div><div class="ri"><b>' + esc(s.title) + '</b><span>' + esc(meta) + '</span></div><span class="go" data-play="' + s.id + '">' + ic('play2') + '</span></button>';
  }
  function crSk(n) { return Array.from({ length: n }, function () { return '<div class="cr sk"><span class="rn"></span><div class="poster skel"></div><div class="ri"><div class="skel t m"></div><div class="skel t s"></div></div></div>'; }).join(''); }
  function arrows() { return '<button class="arr l off" data-arr="-1" aria-label="向左">' + ic('back') + '</button><button class="arr r" data-arr="1" aria-label="向右">' + ic('chev') + '</button>'; }
  function shelf(t, more, cls, inner, attrs) {
    return '<section class="shelf"' + (attrs || '') + '><div class="sh"><h2>' + t + '</h2>' + (more ? '<a class="more" href="' + more + '">查看全部' + ic('chev') + '</a>' : '') + '</div>' + arrows() + '<div class="row ' + (cls || '') + '">' + inner + '</div></section>';
  }
  function seg(items, cur, attr) { return '<div class="seg"><i class="th"></i>' + items.map(function (x) { return '<button ' + attr + '="' + x[0] + '" class="' + (x[0] === cur ? 'on' : '') + '">' + esc(x[1]) + '</button>'; }).join('') + '</div>'; }
  function placeSeg(root) {
    $$('.seg', root || document).forEach(function (s) {
      var b = $('button.on', s), t = $('.th', s); if (!b || !t || !s.offsetParent) return;
      var first = !t.classList.contains('show');
      if (first) t.style.transition = 'none';
      t.style.width = b.offsetWidth + 'px'; t.style.transform = 'translateX(' + b.offsetLeft + 'px)'; t.classList.add('show');
      if (first) { void t.offsetWidth; t.style.transition = ''; }
    });
  }
  // 货架箭头：随滚动位置启用/禁用；点击翻一页
  function arrState(row) {
    var sec = row.closest('.shelf'); if (!sec || !$('.arr', sec)) return;
    var max = row.scrollWidth - row.clientWidth - 4;
    $('.arr.l', sec).classList.toggle('off', row.scrollLeft <= 4);
    $('.arr.r', sec).classList.toggle('off', row.scrollLeft >= max);
  }
  var arrT = 0;
  document.addEventListener('scroll', function (e) { var t = e.target; if (t.classList && t.classList.contains('row')) { cancelAnimationFrame(arrT); arrT = requestAnimationFrame(function () { arrState(t); }); } }, true);
  // 翻一页：按卡片宽度对齐，ease-in-out 600ms；动画期间关吸附，结束后恢复
  function glide(row, dir) {
    if (row._g) cancelAnimationFrame(row._g);
    var c = row.children[1] ? row.children[1].offsetLeft - row.children[0].offsetLeft : row.clientWidth;
    var per = Math.max(1, Math.floor((row.clientWidth - 80) / c));
    var from = row.scrollLeft, max = row.scrollWidth - row.clientWidth;
    var to = Math.max(0, Math.min(max, Math.round(from / c + dir * per) * c));
    if (to === from) return;
    var t0 = performance.now(), D = 620;
    row.style.scrollSnapType = 'none';
    (function step(t) {
      var k = Math.min(1, (t - t0) / D), e = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      row.scrollLeft = from + (to - from) * e;
      if (k < 1) row._g = requestAnimationFrame(step); else { row._g = 0; row.style.scrollSnapType = ''; arrState(row); }
    })(t0);
  }
  // 鼠标按住拖动横向滚动（触控板本来就能横滑）；拖动过就吞掉这次点击
  (function () {
    var drag = null;
    document.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      var row = e.target.closest('.row'); if (!row || e.target.closest('.arr')) return;
      drag = { row: row, x: e.clientX, left: row.scrollLeft, moved: false, id: e.pointerId };
    });
    document.addEventListener('pointermove', function (e) {
      if (!drag) return; var dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) > 6) { drag.moved = true; drag.row.classList.add('dragging'); drag.row.style.scrollSnapType = 'none'; }
      if (drag.moved) { drag.row.scrollLeft = drag.left - dx; e.preventDefault(); }
    });
    document.addEventListener('pointerup', function () {
      if (!drag) return; var d = drag; drag = null;
      if (d.moved) {
        d.row.classList.remove('dragging');
        var c = d.row.children[1] ? d.row.children[1].offsetLeft - d.row.children[0].offsetLeft : 1;
        var to = Math.round(d.row.scrollLeft / c) * c;
        d.row.scrollTo({ left: to, behavior: 'smooth' }); setTimeout(function () { d.row.style.scrollSnapType = ''; arrState(d.row); }, 400);
        var stop = function (ev) { ev.stopPropagation(); ev.preventDefault(); }; window.addEventListener('click', stop, { capture: true, once: true }); setTimeout(function () { window.removeEventListener('click', stop, true); }, 50);
      }
    });
    document.addEventListener('dragstart', function (e) { if (e.target.closest && e.target.closest('.row')) e.preventDefault(); });
  })();
  function rowsReady(root) { $$('.row', root).forEach(arrState); }
  window.addEventListener('resize', LV.debounce(function () { rowsReady(view); placeSeg(); setTab(curTab); }, 120));

  // ------------------------------------------------------------ 导航
  var tabs = $('#tabs'), hlb = tabs ? $('.hl', tabs) : null, curTab = '';
  function setTab(name) {
    curTab = name; if (!tabs || !hlb) return; var a = null;
    $$('a', tabs).forEach(function (x) { var on = x.dataset.tab === name; x.classList.toggle('on', on); if (on) a = x; });
    if (!a) return hlb.classList.remove('show');
    var first = !hlb.classList.contains('show');
    if (first) hlb.style.transition = 'none';
    hlb.style.width = a.offsetWidth + 'px'; hlb.style.transform = 'translateX(' + a.offsetLeft + 'px)'; hlb.classList.add('show');
    if (first) { void hlb.offsetWidth; hlb.style.transition = ''; }
  }
  // 首页始终显示导航背景，其他页面在滚动后显示。
  var scT = 0;
  function onScroll() {
    scT = 0; if (!nav || !navbg || !view) return; var y = window.scrollY, hero = $('.hero', view), heroH = hero ? hero.offsetHeight : 0;
    var over = hasHero && y < heroH - nav.offsetHeight;
    nav.classList.toggle('over', over);
    nav.classList.toggle('solid', !over && y > 4); navbg.classList.toggle('on', curTab === 'home' || curTab === 'feed' || y > 4);
    var b2 = $('.bar2', view), stuck = !!b2 && b2.getBoundingClientRect().top <= nav.offsetHeight + 1;
    if (b2) b2.classList.toggle('stuck', stuck);
  }
  window.addEventListener('scroll', function () { if (!scT) scT = requestAnimationFrame(onScroll); }, { passive: true });

  function renderAcct() {
    var b = $('#acct');
    if (!b) return;
    b.innerHTML = '<span class="sb-av guest">' + ic('user') + '</span>' +
      '<span class="sb-meta"><b>匿名模式</b><small>收藏、历史与追更仅保存在本机</small></span>' +
      '<span class="sb-act">本地</span>';
    b.title = '匿名模式 · 本地数据';
  }
  function closeMenu() { var m = $('.menu'); if (m) m.remove(); }
  var acctBtn = $('#acct');
  if (acctBtn) acctBtn.onclick = function (e) { e.stopPropagation(); LV.toast('当前为匿名模式，个人数据仅保存在本机'); };
  document.addEventListener('keydown', function (e) {
    if (isStandalonePlay()) return;
    if ((e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !PL) {
      e.preventDefault(); openSearch();
    }
  });

  // ------------------------------------------------------------ 路由（HTML5 History）
  var hops = 0;
  function stripBase(p) { return p.replace(/^\/(?:pc|preview)(?=\/|$)/, '') || '/'; }
  function currentURL() { return stripBase(location.pathname) + location.search; }
  function fullPath(url) { return BASE ? BASE + (url === '/' ? '' : url) : url; }
  function isAppPath(p) {
    return /^\/(?:(?:pc|preview)(?:\/|$))?(?:$|home$|feed$|rank$|category$|mine(?:\/(?:history|fav|reserve))?$|detail\/\d+$|play$|downloads$|settings$|search$)/.test(p);
  }
  function isStandalonePlay() { return stripBase(location.pathname) === '/play'; }
  function isHomePath() { return /^\/(?:home)?$/.test(stripBase(location.pathname)); }
  function go(url, replace) {
    var clean = stripBase(url);
    var target = fullPath(clean);
    if (clean === currentURL() && curRoute) {
      // 已经在目标页（如再次点“首页”）：强制刷新一次历史/继续观看，避免“点了没反应”
      if (clean === '/' || clean === '/home') { loadHistory(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }
      return;
    }
    navFresh = true;
    if (replace) history.replaceState(null, '', target);
    else { hops++; history.pushState(null, '', target); }
    window.dispatchEvent(new CustomEvent('lv:nav'));
    LV.vt(function () { route(); });
  }
  function quietURL(url) {
    var clean = stripBase(url);
    var target = fullPath(clean);
    if (currentURL() === clean) return;
    history.replaceState(history.state, '', target);
    curRoute = clean;
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download')) return;
    var url;
    try { url = new URL(a.href, location.href); } catch (er) { return; }
    if (url.origin !== location.origin || !isAppPath(url.pathname)) return;
    e.preventDefault();
    go(url.pathname + url.search);
  });
  view.addEventListener('click', function (e) { if (e.target.closest('[data-back]')) { if (hops > 0) history.back(); else go('/'); } });
  window.addEventListener('popstate', function () {
    var next = currentURL();
    if (next === curRoute) return;
    hops++;
    LV.vt(function () { route(); });
  });
  window.addEventListener('hashchange', function () {
    if (location.hash.indexOf('#/') === 0) go(location.hash.slice(1), true);
  });
  var restoring = 0;
  function ready() {
    var y = pendingRestore; pendingRestore = 0; if (!y) return;
    var token = ++restoring, tries = 0, stop = false;
    function halt() { stop = true; }
    ['wheel', 'keydown', 'mousedown'].forEach(function (ev) { window.addEventListener(ev, halt, { once: true, passive: true }); });
    (function step() { if (stop || token !== restoring) return; window.scrollTo(0, y); if (Math.abs(window.scrollY - y) > 4 && tries++ < 40) setTimeout(step, 120); })();
  }
  function route() {
    if (location.hash.indexOf('#/') === 0) history.replaceState(null, '', fullPath(location.hash.slice(1)));
    if (curRoute) memo[curRoute] = window.scrollY;
    curRoute = currentURL();
    pendingRestore = navFresh ? 0 : (memo[curRoute] || 0); navFresh = false;
    cleanup(); closeMenu(); closeSearch(); hasHero = false;
    if (!pendingRestore) window.scrollTo(0, 0);
    var p = stripBase(location.pathname), m;
    if (p === '/play') {
      document.body.dataset.route = 'play';
      document.documentElement.setAttribute('data-standalone', '1');
      setTab('');
      openStandalonePlay();
      return;
    }
    document.documentElement.removeAttribute('data-standalone');
    if ((m = p.match(/^\/detail\/(\d+)$/))) { document.body.dataset.route = 'detail'; setTab(''); detail(m[1]); }
    else if ((m = p.match(/^\/creator\/([^/]+)$/))) {
      document.body.dataset.route = 'creator';
      setTab('');
      creatorPage(decodeURIComponent(m[1]));
    }
    else if (/^\/creator$/.test(p)) {
      document.body.dataset.route = 'creator';
      var cp = new URLSearchParams(location.search);
      setTab('');
      creatorPage(cp.get('id') || '', {
        name: cp.get('name') || '',
        kind: cp.get('kind') || 'actor',
        role: cp.get('role') || '',
        avatar: cp.get('avatar') || ''
      });
    }
    else if (/^\/search$/.test(p)) {
      document.body.dataset.route = 'search';
      var sq = new URLSearchParams(location.search).get('q') || '';
      setTab('search');
      searchPage(sq);
    }
    else if (/^\/downloads$/.test(p)) {
      document.body.dataset.route = 'downloads';
      if (!LV.caps.download) {
        title('离线下载');
        setTab('');
        mount(empty('download', '仅支持绿果 PC 客户端', '离线下载管理功能仅在绿果 PC 桌面端开放', '<a class="btn primary" href="/">返回首页</a>'));
      } else {
        setTab('downloads');
        downloadsPage();
      }
    }
    else if (/^\/settings$/.test(p)) { document.body.dataset.route = 'settings'; setTab('settings'); settings(); }
    else if ((m = p.match(/^\/mine\/(history|fav|reserve)$/))) { document.body.dataset.route = 'mine'; setTab(m[1]); mine(m[1]); }
    else {
      var n = (p.match(/^\/(\w+)/) || [])[1] || 'home';
      if (['home', 'feed', 'rank', 'category', 'mine'].indexOf(n) < 0) n = 'home';
      document.body.dataset.route = n;
      setTab(n === 'mine' ? 'history' : n); ({ home: home, feed: feedPage, rank: rank, category: category, mine: mine })[n]();
    }
    onScroll();
  }

  // ------------------------------------------------------------ 全局点击
  function openDetail(id, from) {
    $$('.poster,.pp,.th,.art').forEach(function (n) { if (n.style.viewTransitionName) n.style.viewTransitionName = ''; });
    var p = from && from.querySelector('.poster, .pp'); if (p) p.style.viewTransitionName = 'cover';
    go('/detail/' + id);
  }
  view.addEventListener('click', function (e) {
    var x = e.target.closest('[data-x]'); if (x) { e.stopPropagation(); return removeItem(x); }
    var a = e.target.closest('.arr'); if (a) { var row = $('.row', a.closest('.shelf')); return glide(row, +a.dataset.arr); }
    if (e.target.closest('[data-retry]')) return route();
    if (e.target.closest('[data-login]')) return showLogin();
    var pl = e.target.closest('[data-play]'); if (pl) { e.stopPropagation(); return playSeries(pl.dataset.play); }
    var inf = e.target.closest('[data-info]'); if (inf) return openDetail(inf.dataset.info);
    var cw = e.target.closest('[data-cw]'); if (cw) return playSeries(cw.dataset.cw);
    var off = e.target.closest('[data-off]'); if (off) { LV.toast('该剧已下架，暂无法查看详情'); return; }
    var sn = e.target.closest('[data-soon]'); if (sn) return soonPopup(sn.dataset.soon);
    var el = e.target.closest('[data-id]'); if (el) openDetail(el.dataset.id, el);
  });
  function isUnavailableErr(msg) {
    return /服务异常|详情不可用|详情节点为空|剧集编号无效|下架|不存在|已删除/.test(String(msg || ''));
  }
  var offIds = {};
  function markCardOff(id) {
    if (!id) return;
    offIds[id] = 1;
    $$('.card[data-id="' + id + '"]').forEach(function (el) {
      el.removeAttribute('data-id');
      el.setAttribute('data-off', id);
      el.setAttribute('aria-disabled', 'true');
      el.classList.add('off');
      var poster = $('.poster', el);
      if (poster && !$('.badge.off', poster)) {
        var oldB = $('.badge', poster);
        if (oldB) oldB.remove();
        poster.insertAdjacentHTML('beforeend', '<span class="badge off">已下架</span>');
      }
    });
  }
  // 悬停预取详情与播放源：点开时数据已在缓存里；若上游已下架则即时标记并禁止点进
  var warmT = 0;
  view.addEventListener('pointerover', function (e) {
    var c = e.target.closest('[data-id],[data-cw],[data-play]'); if (!c || c.contains(e.relatedTarget)) return;
    clearTimeout(warmT); var id = c.dataset.id || c.dataset.cw || c.dataset.play, isDirect = !!(c.dataset.cw || c.dataset.play);
    if (offIds[id]) { markCardOff(id); return; }
    warmT = setTimeout(function () {
      if (PL || OPENING) return;
      var p = progressOf(id), lite = (isDirect && (historyLoaded || p)) ? '1' : undefined;
      api('/api/detail', { query: { id: id, lite: lite }, ttl: TTL }).catch(function (er) {
        if (er && isUnavailableErr(er.message)) markCardOff(id);
      });
      var vid = (p && p.vid) || (cache[id] && cache[id].firstVid) || '';
      if (vid) playInfo(vid, LV.get('quality')).catch(function () {});
    }, 120);
  });
  function saveCachedHist() {
    persist('hist', hist.slice(0, 24), 7 * 86400e3);
  }
  function syncProgressFromStorage() {
    var cached = persist('hist', undefined, 7 * 86400e3);
    if (!Array.isArray(cached) || !cached.length) return;
    var prevById = new Map();
    hist.forEach(function (x) { if (x && x.seriesId) prevById.set(x.seriesId, x); });
    cached.forEach(function (x) {
      if (!x || !x.seriesId) return;
      var old = prevById.get(x.seriesId);
      if (!old || (x.time || 0) > (old.time || 0) || (x.episodeIndex || 0) !== (old.episodeIndex || 0)) {
        recentPlayback.set(x.seriesId, x);
        window.dispatchEvent(new CustomEvent('lv:progress', { detail: x }));
      }
    });
    hist = mergeRecentHistory(cached.concat(hist));
    historyLoaded = true;
    window.dispatchEvent(new CustomEvent('lv:history', { detail: hist }));
  }
  window.addEventListener('storage', function (e) {
    if (e && e.key === 'lvguo.c.hist' && !isStandalonePlay()) syncProgressFromStorage();
  });
  var playerClosedSyncTimer = 0;
  window.addEventListener('lv:player-closed', function () {
    if (isStandalonePlay()) return;
    syncProgressFromStorage();
    clearTimeout(playerClosedSyncTimer);
    playerClosedSyncTimer = setTimeout(function () { loadHistory(true); }, 260);
  });
  var deletedHistoryAt = new Map();
  function isCompletedItem(c) {
    if (!c) return false;
    var total = Number(c.episodeCount) || 0;
    if (total <= 0) return false;
    var epNum = (Number(c.episodeIndex) || 0) + 1;
    if (epNum < total) return false;
    var dur = Number(c.durationMs) || 0, pos = Number(c.positionMs) || 0;
    return dur <= 0 || pos >= dur - 15000;
  }
  function markHistoryDeleted(id) {
    if (!id) return;
    deletedHistoryAt.set(id, Date.now());
    recentPlayback.delete(id);
  }
  function mergeRecentHistory(cloud) {
    var nowMs = Date.now();
    deletedHistoryAt.forEach(function (ts, id) { if (nowMs - ts > 120000) deletedHistoryAt.delete(id); });
    var by = new Map(); (cloud || []).forEach(function (e) {
      if (!e || !e.seriesId) return;
      var delAt = deletedHistoryAt.get(e.seriesId);
      if (delAt && ((e.time || 0) <= delAt + 5000 || nowMs - delAt < 30000)) return;
      if (!by.has(e.seriesId) || (e.time || 0) >= (by.get(e.seriesId).time || 0)) by.set(e.seriesId, e);
    });
    recentPlayback.forEach(function (e, id) {
      var c = by.get(id);
      if (Date.now() - (e.time || 0) >= 120000 || (c && (c.time || 0) >= (e.time || 0))) recentPlayback.delete(id);
      else by.set(id, e);
    });
    return Array.from(by.values()).sort(function (a, b) { return (b.time || 0) - (a.time || 0); });
  }
  async function loadHistory(fresh) { var request = ++historyRequest; try { var rows = (await api(fresh === true ? '/api/history?fresh=1' : '/api/history')).items || []; if (request !== historyRequest) return hist; hist = mergeRecentHistory(rows); historyLoaded = true; saveCachedHist(); window.dispatchEvent(new CustomEvent('lv:history', { detail: hist })); } catch (e) {} return hist; }
  function progressOf(id) { return hist.find(function (h) { return h.seriesId === id; }); }
  function latestProgress(id, supplied) { var local = progressOf(id); return local && (!supplied || (local.time || 0) >= (supplied.time || 0)) ? local : supplied; }
  function playSeries(id) { openSeriesLoader(id); }

  // ------------------------------------------------------------ 主视觉
  function metaHtml(s) {
    var m = [];
    if (s.rating) m.push('<span class="star">★ ' + esc(s.rating) + '</span>');
    if (s.tag) m.push('<span class="pill">' + esc(s.tag) + '</span>');
    var n = s.episodes || s.count;
    return m.concat([n ? '全 ' + n + ' 集' : '', s.plays ? playsShort(s.plays) + ' 次播放' : ''].concat(cats(s, 3)).filter(Boolean).map(esc)).join('<span class="dot"></span>');
  }
  function slide(s, on, kick, eager, acts) {
    return '<div class="hs' + (on ? ' on' : '') + '"><div class="bg" style="background-image:url(\'' + esc(LV.sized(s.cover, 24)) + '\')"></div><div class="art" data-info="' + s.id + '">' + LV.img(s.cover, s.title, 900, eager) + '</div><div class="scrim"></div>' +
      '<div class="txt"><div class="kick"><i></i>' + kick + '</div><div class="ttl">' + esc(s.title) + '</div><div class="meta">' + metaHtml(s) + '</div>' +
      '<p class="intro">' + esc(s.intro || '') + '</p><div class="acts">' + (acts || '<button class="bplay" data-play="' + s.id + '">' + ic('play2') + '播放</button><button class="bglass" data-info="' + s.id + '">详情' + ic('chev') + '</button>') + '</div></div></div>';
  }
  function heroSkTxt() { return '<div class="hs on"><div class="txt"><div class="skel" style="position:relative;width:96px;height:14px"></div><div class="skel" style="position:relative;width:78%;height:54px;margin-top:22px"></div><div class="skel" style="position:relative;width:52%;height:54px;margin-top:12px"></div><div class="skel" style="position:relative;width:60%;height:16px;margin-top:26px"></div><div class="skel" style="position:relative;width:200px;height:52px;margin-top:30px;border-radius:99px"></div></div></div>'; }

  // ------------------------------------------------------------ 首页
  var HOME_BOARD = 'ranklist_hot_play_sc';
  var HERO_BOARD = 'ranklist_hot_sc';
  // 本地持久缓存：再次打开时先用上次的内容立即渲染，新数据后台拉取（不打断已显示的内容）
  function persist(k, v, maxAge) {
    try { if (v !== undefined) localStorage.setItem('lvguo.c.' + k, JSON.stringify({ t: Date.now(), v: v })); else { var o = JSON.parse(localStorage.getItem('lvguo.c.' + k) || 'null'); return o && Date.now() - o.t < (maxAge || 3 * 86400e3) ? o.v : null; } } catch (e) { return null; }
  }
  function slim(s) { return { id: s.id, title: s.title, cover: s.cover, intro: s.intro, episodes: s.episodes, plays: s.plays, category: s.category, firstVid: s.firstVid }; }
  function renderHero(hero, picks) {
    hero.classList.add('wait');
    var arrows = picks.length > 1
      ? '<button class="harrow hprev" type="button" data-hdir="-1" aria-label="上一张">' + ic('back') + '</button>' +
        '<button class="harrow hnext" type="button" data-hdir="1" aria-label="下一张">' + ic('chev') + '</button>'
      : '';
    hero.innerHTML = picks.map(function (s, i) { return slide(s, !i, '推荐榜', true); }).join('') + arrows +
      '<div class="hnav">' + picks.map(function (_, i) { return '<button class="' + (i ? '' : 'on') + '" data-b="' + i + '" aria-label="第 ' + (i + 1) + ' 张"><i></i></button>'; }).join('') + '</div>';
    // 等首张封面（缩略图或大图）到了再淡入，避免先出空底 + 文字
    var done = false, reveal = function () { if (done) return; done = true; requestAnimationFrame(function () { hero.classList.remove('wait'); }); };
    [LV.sized(picks[0].cover, 24), LV.sized(picks[0].cover, 900)].forEach(function (u) { var im = new Image(); im.referrerPolicy = 'no-referrer'; im.onload = reveal; im.onerror = reveal; im.src = u; });
    setTimeout(reveal, 1200);
    picks.slice(1).forEach(function (s) { var im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = LV.sized(s.cover, 900); });
  }
  function heroCarousel(hero, picks) {
    var n = picks.length;
    var cur = 0, timer = 0, hold = false, seen = true, prevTimer = 0;
    function sl() { return $$('.hs', hero); }
    function arm() { clearTimeout(timer); timer = setTimeout(function () { if (!hold && seen && !PL && document.visibilityState === 'visible') show(cur + 1, 1); else arm(); }, 8000); }
    function show(i, forceDir) {
      var nx = (i + n) % n; if (nx === cur) return arm();
      var old = cur, dir = forceDir || (i < cur ? -1 : 1); hero.style.setProperty('--dir', dir);
      cur = nx;
      clearTimeout(prevTimer);
      hero.classList.add('sliding');
      sl().forEach(function (s, k) {
        s.classList.remove('prev', 'on');
        if (k === old && old !== cur) { void s.offsetWidth; s.classList.add('prev'); }
        else if (k === cur) { void s.offsetWidth; s.classList.add('on'); }
      });
      prevTimer = setTimeout(function () {
        sl().forEach(function (s) { s.classList.remove('prev'); });
        hero.classList.remove('sliding');
      }, 650);
      $$('.hnav button', hero).forEach(function (b, k) { b.classList.remove('on'); if (k === cur) { void b.offsetWidth; b.classList.add('on'); } });
      arm();
    }
    arm();
    hero.addEventListener('click', function (e) {
      var hdir = e.target.closest('[data-hdir]');
      if (hdir) { e.stopPropagation(); var d = +hdir.dataset.hdir; show(cur + d, d); return; }
      var ddot = e.target.closest('[data-b]');
      if (ddot && +ddot.dataset.b !== cur) { var ni = +ddot.dataset.b; show(ni, ni > cur ? 1 : -1); }
    });
    hero.addEventListener('mouseover', function (e) { if (e.target.closest('.txt,.hnav,.harrow')) { hold = true; hero.classList.add('hold'); } });
    hero.addEventListener('mouseout', function (e) { if (e.target.closest('.txt,.hnav,.harrow') && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.txt,.hnav,.harrow'))) { hold = false; hero.classList.remove('hold'); arm(); } });
    var hio = new IntersectionObserver(function (es) { seen = es[0].isIntersecting; }, { threshold: 0.35 }); hio.observe(hero);
    function keys(e) { if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || PL || window.scrollY > 200) return; if (e.key === 'ArrowLeft') show(cur - 1, -1); else if (e.key === 'ArrowRight') show(cur + 1, 1); }
    document.addEventListener('keydown', keys);
    cleanups.push(function () { clearTimeout(timer); clearTimeout(prevTimer); hio.disconnect(); document.removeEventListener('keydown', keys); });
  }
  async function home() {
    title(''); hasHero = false;
    var cached = persist('home'), cachedHero = persist('hero.' + HERO_BOARD, undefined, 7 * 86400e3);
    var root = mount('<section class="hero">' + heroSkTxt() + '</section><div class="shelves"><div id="cont"></div>' +
      shelf('热播榜', '/rank?board=' + HOME_BOARD, '', cardSk(Math.max(10, gridCols() * 2)), ' id="hot"') +
      '<section class="shelf"><div class="sh"><h2>为你推荐</h2><div class="fych" id="fych"></div><button class="fy-swap" id="fy-swap" type="button">换一批 ' + ic('refresh') + '</button></div><div class="grid" id="fy">' + gridSk(2) + '</div><div class="sentinel" id="sent"></div></section></div>');
    rowsReady(root);
    var hero = $('.hero', root), fy = $('#fy', root), shown = null, seenReco = {};
    function paintHero(items) {
      var picks = (items || []).slice(0, 5);
      if (!picks.length || !root.isConnected || !hero.isConnected) return;
      renderHero(hero, picks); heroCarousel(hero, picks); hasHero = true; onScroll();
    }
    function paint(items) {
      shown = items; remember(items);
      items.forEach(function (s) { if (s && s.id) seenReco[s.id] = 1; });
      fy.innerHTML = items.map(function (s, i) { return card(s, { i: i }); }).join('');
    }
    function updateContinue(list) {
      var el = $('#cont', root); if (!el || !root.isConnected) return;
      var unfinished = (list || []).filter(function (c) { return !isCompletedItem(c); });
      var total = unfinished.length;
      var slice = unfinished.slice(0, 12);
      if (!slice.length) { el.innerHTML = ''; return; }
      var heading = '继续观看 <small class="sh-cnt">' + total + ' 部</small>';
      var row = $('.row', el);
      if (!row) {
        el.innerHTML = shelf(heading, '/mine', '', slice.map(function (c, i) { return cwMini(c, i); }).join(''));
        rowsReady(root);
        return;
      }
      var cntEl = $('.sh-cnt', el);
      if (cntEl) cntEl.textContent = total + ' 部';
      var existing = new Map();
      $$(':scope > [data-cw]', row).forEach(function (node) { existing.set(node.dataset.cw, node); });
      var prevFirst = row.firstElementChild && row.firstElementChild.dataset ? row.firstElementChild.dataset.cw : '';
      var keep = new Set();
      var ordered = slice.map(function (c, i) {
        keep.add(c.seriesId);
        var pr = c.episodeCount ? Math.min(1, (c.episodeIndex + (c.positionMs > 0 ? 0.5 : 0)) / c.episodeCount) : 0;
        var subText = '看到第 ' + ((c.episodeIndex || 0) + 1) + ' 集' + (c.episodeCount ? ' / 共 ' + c.episodeCount + ' 集' : '');
        var node = existing.get(c.seriesId);
        if (node) {
          var bar = $('.cwpb i', node); if (bar) bar.style.width = (pr * 100) + '%';
          var t = $('.t', node); if (t && c.title && t.textContent !== c.title) t.textContent = c.title;
          var s = $('.s', node); if (s && s.textContent !== subText) s.textContent = subText;
          return node;
        }
        var tmp = document.createElement('div');
        tmp.innerHTML = cwMini(c, i);
        node = tmp.firstElementChild;
        if (node) node.classList.add('cw-new');
        return node;
      }).filter(Boolean);
      existing.forEach(function (node, id) { if (!keep.has(id)) node.remove(); });
      ordered.forEach(function (node, idx) {
        var cur = row.children[idx];
        if (cur !== node) row.insertBefore(node, cur || null);
      });
      if (prevFirst && ordered[0] && ordered[0].dataset.cw !== prevFirst && row.scrollLeft > 0) {
        row.scrollTo({ left: 0, behavior: 'smooth' });
      }
      arrState(row);
    }
    function historyChanged(e) { if (root.isConnected) updateContinue(e.detail && e.detail.seriesId ? mergeRecentHistory([e.detail].concat(hist)) : (e.detail || hist)); }
    window.addEventListener('lv:history', historyChanged); window.addEventListener('lv:progress', historyChanged);
    cleanups.push(function () { window.removeEventListener('lv:history', historyChanged); window.removeEventListener('lv:progress', historyChanged); });
    if (hist.length) updateContinue(hist);
    // 每次进入首页都拉一次最新观看历史，保证从播放页/详情页返回后“继续观看”立即更新
    loadHistory(true);
    if (cached && cached.length) paint(cached);
    if (cachedHero && cachedHero.length) paintHero(cachedHero);
    else boardItems(HERO_BOARD, 5).then(function (list) {
      if (!root.isConnected || !isHomePath()) return;
      if (!list.length) { hero.remove(); return; }
      var picks = list.slice(0, 5).map(slim); persist('hero.' + HERO_BOARD, picks); paintHero(picks);
    }).catch(function () { if (!cachedHero && hero.isConnected) { hero.remove(); hasHero = false; onScroll(); } });
    // 预热首部最可能被点击的剧集（继续观看第 1 部或主视觉第 1 部），点击播放时详情与视频流已在缓存中
    var warmFirstTimer = setTimeout(function () {
      if (PL || OPENING || !root.isConnected || !isHomePath()) return;
      var top = hist[0];
      if (top && top.seriesId) {
        api('/api/detail', { query: { id: top.seriesId, lite: '1' }, ttl: TTL }).catch(function () {});
        if (top.vid) playInfo(top.vid, LV.get('quality')).catch(function () {});
      } else if (cachedHero && cachedHero[0] && cachedHero[0].id) {
        api('/api/detail', { query: { id: cachedHero[0].id, lite: '1' }, ttl: TTL }).catch(function () {});
        if (cachedHero[0].firstVid) playInfo(cachedHero[0].firstVid, LV.get('quality')).catch(function () {});
      }
    }, 180);
    cleanups.push(function () { clearTimeout(warmFirstTimer); });
    // 热播榜（一排）：先用本地缓存，与 /api/home 并行后台刷新，不阻塞在 /api/home 之后
    var hot = $('#hot', root), hrow = $('.row', hot), hk = 'b.' + HOME_BOARD, hhit = persist(hk), hdrawn = false;
    function hdraw(list) { hrow.innerHTML = list.map(function (s, i) { return card(s, { rank: i + 1, i: i }); }).join(''); arrState(hrow); hdrawn = true; }
    if (hhit && hhit.length >= 6) { remember(hhit); hdraw(hhit); }
    boardItems(HOME_BOARD, 12).then(function (list) {
      if (!root.isConnected || !isHomePath()) return;
      if (list.length >= 6) persist(hk, list.map(slim));
      if (!hdrawn) { if (list.length < 6) hot.remove(); else hdraw(list); }
    }).catch(function () { if (!hdrawn && hot.isConnected) hot.remove(); });
    var data; try { data = await api('/api/home', { ttl: 0 }); } catch (e) {
      if (!shown && !cachedHero) { hero.remove(); hasHero = false; $('.shelves', root).innerHTML = '<div style="padding-top:var(--nav)">' + failed(e.message) + '</div>'; onScroll(); return; }
      data = { forYou: { items: shown, next: -1, more: false }, continue: [], channels: [], cell: '', session: '' };
    }
    if (!isHomePath() || !root.isConnected) return;
    var items = data.forYou.items || []; remember(items);
    // 若本地缓存已画出多行，把最新推荐合并到最前面并保持整行数量，避免刷新首页时从两三行突然缩水成 6 张
    var homeList = items;
    if (shown && shown.length > items.length) {
      var seenMerge = {};
      homeList = [];
      items.concat(shown).forEach(function (s) {
        if (s && s.id && !seenMerge[s.id]) { seenMerge[s.id] = 1; homeList.push(s); }
      });
      var c0 = cols();
      if (homeList.length >= c0) homeList = homeList.slice(0, Math.floor(homeList.length / c0) * c0);
    }
    if (homeList.length) persist('home', homeList.slice(0, Math.max(24, cols() * 3)).map(slim));
    // 首页「为你推荐」可随会话更新；主视觉独立使用推荐榜持久缓存。
    if (homeList.length && (!shown || shown.map(function (x) { return x.id; }).join() !== homeList.map(function (x) { return x.id; }).join())) paint(homeList);
    remember((data.continue || []).map(function (c) { return { id: c.seriesId, title: c.title, cover: c.cover, episodes: c.episodeCount }; }));
    hist = historyLoaded ? mergeRecentHistory((data.continue || []).concat(hist)) : mergeRecentHistory(data.continue || []);
    saveCachedHist(); updateContinue(hist);
    // 为你推荐：接口每页只有 6 部、约 1 秒 → 后台预取攒到缓冲区，每次按整行追加（至少两行），不再一张张往外冒
    function cols() { var t = getComputedStyle(fy).gridTemplateColumns; return t && t !== 'none' ? t.split(' ').length : 6; }
    var inf = null, feedGen = 0, sent = $('#sent', root);
    // 一个频道的推荐流：first 为已经画出来的第一页（可选 buf 放多余尾项，保证首屏凑整行）
    function startFeed(ch, first) {
      var gen = ++feedGen, seenId = {}, next = first.next, cell = first.cell, sess = first.session, buf = (first.buf || []).slice(), more = true, pending = null;
      first.items.forEach(function (s) { seenId[s.id] = 1; seenReco[s.id] = 1; });
      buf.forEach(function (s) { seenId[s.id] = 1; seenReco[s.id] = 1; });
      // 推荐频道翻几页后只会回已出现过的剧：连续 2 页没有新剧就改从各榜单接着取（去重）；漫剧等频道不混入榜单
      var dry = 0, src = first.more ? 'fy' : 'board', bq = null, bi = 0, boff = 0, bsess = '';
      if (src === 'board' && ch !== '16') more = false;
      function fetchPage() {
        if (pending || !more) return pending || Promise.resolve();
        var before = buf.length, req;
        if (src === 'fy') req = api('/api/foryou', {
          query: {
            channel: ch,
            offset: next,
            cell: cell,
            session: sess,
            filterIds: buildFilterIds(seenReco, loadFeedCooldown(), 60)
          },
          ttl: 0
        }).then(function (r) {
          remember(r.page.items);
          r.page.items.forEach(function (s) { if (!seenId[s.id] && !seenReco[s.id]) { seenId[s.id] = 1; seenReco[s.id] = 1; buf.push(s); } });
          next = r.page.next; cell = r.cell; sess = r.session;
          if (!(r.page.more && r.page.items.length)) dry = 9;
        });
        else req = (bq ? Promise.resolve(bq) : boards().then(function (bl) { bq = bl.map(function (b) { return b.id; }); return bq; })).then(function (ids) {
          if (bi >= ids.length) { more = false; return; }
          return api('/api/rank', { query: { board: ids[bi], offset: boff, session: bsess } }).then(function (r) {
            remember(r.items);
            r.items.forEach(function (s) { if (!seenId[s.id] && !seenReco[s.id]) { seenId[s.id] = 1; seenReco[s.id] = 1; buf.push(s); } });
            if (r.more && r.items.length) { boff = r.next; bsess = r.session; } else { bi++; boff = 0; bsess = ''; }
          });
        });
        pending = req.then(function () {
          dry = buf.length > before ? 0 : dry + 1;
          if (src === 'fy' && dry >= 2) { if (ch === '16') { src = 'board'; dry = 0; } else more = false; }
          else if (src === 'board' && dry >= 3) { bi++; boff = 0; bsess = ''; dry = 0; }
        }).catch(function () { if (src === 'fy' && ch === '16') { src = 'board'; dry = 0; } else more = false; }).then(function () { pending = null; });
        return pending;
      }
      function live() { return gen === feedGen && root.isConnected; }
      function prefetch() { var c = cols(); (function go() { if (PL || OPENING) return; if (buf.length < c * 3 && more && live()) fetchPage().then(go); })(); }
      if (inf) inf.stop();
      sent.hidden = false;
      inf = LV.infinite(sent, async function () {
        var c = cols(), have = fy.querySelectorAll(':scope > .card:not(.sk)').length;
        // 只要补齐当前残缺行（若已是整行则补 1 整行）就立刻渲染并撤掉骨架屏，避免宽屏下为凑两整行连等两轮请求
        var need = (c - have % c) % c || c;
        while (buf.length < need && more && live()) await fetchPage();
        if (!live()) return false;
        have = fy.querySelectorAll(':scope > .card:not(.sk)').length;
        var take = more ? Math.max(0, Math.floor((have + buf.length) / c) * c - have) : buf.length;
        var added = buf.splice(0, take);
        if (added.length) {
          var h = added.map(function (s, k) { return card(s, { i: k }); }).join('');
          var sk = fy.querySelector(':scope > .sk-tail');
          if (sk) sk.insertAdjacentHTML('beforebegin', h); else fy.insertAdjacentHTML('beforeend', h);
          if (ch === '16') {
            shown = (shown || []).concat(added);
            if (shown.length <= Math.max(24, c * 3)) persist('home', shown.map(slim));
            if (chCache['16']) chCache['16'] = { page: { items: shown.slice(), next: next, more: more }, cell: cell, session: sess };
          }
        }
        prefetch();
        return more || buf.length > 0;
      }, { host: fy, skel: cardSk });
      prefetch(); // 首屏一画完就开始预取
    }
    var initialForYou = (shown && shown.length ? shown : items).slice();
    var chCache = { '16': { page: { items: initialForYou, next: data.forYou.next, more: data.forYou.more }, cell: data.cell, session: data.session } };
    startFeed('16', { items: initialForYou, next: data.forYou.next, more: data.forYou.more, cell: data.cell, session: data.session });
    // 频道切换（推荐 / 漫剧等）：预热次要频道首屏 + 本地缓存 + 凑整行展示，切频道即时出图不闪两次加载
    var chs = data.channels || [], chBox = $('#fych', root), curCh = '16';
    if (chs.length) persist('home_channels', chs.map(function (c) { return c && c.id; }).filter(Boolean), 7 * 86400e3);
    var chPending = {};
    function fetchChannelFirst(chId) {
      if (chCache[chId]) return Promise.resolve(chCache[chId]);
      if (chPending[chId]) return chPending[chId];
      chPending[chId] = api('/api/foryou', {
        query: {
          channel: chId,
          offset: 0,
          filterIds: buildFilterIds(seenReco, loadFeedCooldown(), 60)
        },
        ttl: 0
      }).then(function (r) {
        if (r && r.page && r.page.items && r.page.items.length) chCache[chId] = r;
        delete chPending[chId];
        return r;
      }, function (er) { delete chPending[chId]; throw er; });
      return chPending[chId];
    }
    function applyChannelResult(chId, r) {
      var raw = (r && r.page && r.page.items) || [];
      remember(raw);
      var c = cols(), moreFlag = !!(r && r.page && r.page.more);
      var drawN = (moreFlag && raw.length >= c) ? Math.floor(raw.length / c) * c : raw.length;
      var vis = raw.slice(0, drawN), rest = raw.slice(drawN);
      fy.innerHTML = vis.map(function (s, i) { return card(s, { i: i }); }).join('') || '<div class="mempty">暂无内容</div>';
      feedGen--;   // startFeed 自己会 +1，保持与当前切换同一代
      startFeed(chId, { items: vis, buf: rest, next: r.page.next, more: r.page.more, cell: r.cell, session: r.session });
    }
    if (chs.length > 1) {
      chBox.innerHTML = chs.map(function (c) { return '<button class="chip' + (c.id === curCh ? ' on' : '') + '" data-ch="' + esc(c.id) + '">' + esc(c.label) + '</button>'; }).join('');
      var warmTimer = setTimeout(function () {
        if (!root.isConnected || !isHomePath() || PL || OPENING) return;
        chs.forEach(function (c) { if (c.id !== '16') fetchChannelFirst(c.id).catch(function () {}); });
      }, 300);
      cleanups.push(function () { clearTimeout(warmTimer); });
      chBox.addEventListener('click', function (e) {
        var b = e.target.closest('[data-ch]'); if (!b) return;
        if (b.dataset.ch === curCh) { swapBatch(); return; }
        curCh = b.dataset.ch; $$('.chip', chBox).forEach(function (x) { x.classList.toggle('on', x === b); });
        var gen = ++feedGen; if (inf) inf.stop();
        if (chCache[curCh]) { applyChannelResult(curCh, chCache[curCh]); return; }
        fy.innerHTML = gridSk(2);
        fetchChannelFirst(curCh).then(function (r) {
          if (gen !== feedGen || !root.isConnected) return;
          applyChannelResult(curCh, r);
        }, function (er) { if (gen === feedGen) { fy.innerHTML = '<div class="mempty">' + esc(er.message) + '</div>'; } });
      });
    }
    var swapButton = $('#fy-swap', root), swapping = false;
    async function swapBatch() {
      if (swapping || !root.isConnected) return;
      var targetCh = curCh, startGen = feedGen;
      swapping = true; swapButton.disabled = true; swapButton.classList.add('busy');
      try {
        // Start a new upstream feed session and keep paging until it yields a fresh batch.
        var filterStr = buildFilterIds(seenReco, loadFeedCooldown(), 60);
        var first = await api('/api/foryou', { query: { channel: targetCh, offset: 0, filterIds: filterStr }, ttl: 0 });
        if (!root.isConnected || curCh !== targetCh || feedGen !== startGen) return;
        var rows = [], local = {}, page = first.page, cell = first.cell, session = first.session;
        function addFresh(items) {
          (items || []).forEach(function (s) {
            if (s && s.id && !seenReco[s.id] && !local[s.id]) { local[s.id] = 1; rows.push(s); }
          });
        }
        addFresh(page.items);
        var tries = 0;
        while (rows.length < Math.max(12, cols() * 2) && page.more && tries++ < 8) {
          var nextPage = await api('/api/foryou', {
            query: {
              channel: targetCh,
              offset: page.next,
              cell: cell,
              session: session,
              filterIds: buildFilterIds(seenReco, loadFeedCooldown(), 60)
            },
            ttl: 0
          });
          if (!root.isConnected || curCh !== targetCh || feedGen !== startGen) return;
          page = nextPage.page; cell = nextPage.cell; session = nextPage.session;
          addFresh(page.items);
        }
        if (!root.isConnected || curCh !== targetCh || feedGen !== startGen) return;
        if (!rows.length) { LV.toast('暂时没有更多新推荐'); return; }
        // Invalidate an in-flight old infinite-scroll request before replacing its grid.
        feedGen++; if (inf) inf.stop();
        remember(rows); rows.forEach(function (s) { seenReco[s.id] = 1; });
        fy.innerHTML = rows.map(function (s, i) { return card(s, { i: i }); }).join('');
        if (targetCh === '16') {
          shown = rows.slice();
          persist('home', rows.slice(0, Math.max(24, cols() * 3)).map(slim));
        }
        chCache[targetCh] = { page: { items: rows.slice(), next: page.next, more: page.more }, cell: cell, session: session };
        startFeed(targetCh, { items: rows, next: page.next, more: page.more, cell: cell, session: session });
      } catch (e) { LV.toast(e.message || '换一批失败'); }
      finally { swapping = false; swapButton.disabled = false; swapButton.classList.remove('busy'); }
    }
    swapButton.addEventListener('click', swapBatch);
    cleanups.push(function () { feedGen++; if (inf) inf.stop(); }); rowsReady(root); ready(); onScroll();
  }

  // ------------------------------------------------------------ 榜单
  async function rank() {
    title('榜单');
    var root = mount('<div class="page-top"><h1 class="lt">榜单</h1><div class="filters rb-filters" id="rty"></div></div>' +
      '<div class="bar2 ranktabs"><div class="seg sk">' + '<div class="skel" style="width:64px;height:22px;border-radius:8px;flex:none;margin:9px 14px"></div>'.repeat(8) + '</div></div><div id="rc"><div class="grid">' + gridSk(3) + '</div></div>');
    var bl, types = [], type = 'all';
    try { var o0 = await api('/api/category/options', { query: { type: 'all' }, ttl: 600000 }); if (!root.isConnected) return; bl = o0.boards; types = o0.types || []; } catch (e) { if (root.isConnected) $('#rc', root).innerHTML = failed(e.message); return; }
    var cur = new URLSearchParams(location.search).get('board') || bl[0].id, inf = null;
    if (!bl.some(function (b) { return b.id === cur; })) cur = bl[0].id;
    function drawBoards() { $('.bar2', root).innerHTML = seg(bl.map(function (b) { return [b.id, b.label]; }), cur, 'data-b'); placeSeg(root); }
    drawBoards();
    // 类型（全部 / 漫剧 / 真人剧 / AI剧）：与分类页同一套 .frow 样式；切换后榜单标签与内容一起联动
    function drawTypes() {
      $('#rty', root).innerHTML = types.length > 1 ? '<div class="frow"><div class="fchips">' +
        types.map(function (t) { return '<button class="chip' + (type === t.id ? ' on' : '') + '" data-t="' + esc(t.id) + '">' + esc(t.label) + '</button>'; }).join('') + '</div></div>' : '';
    }
    drawTypes();
    $('#rty', root).addEventListener('click', async function (e) {
      var b = e.target.closest('[data-t]'); if (!b || b.dataset.t === type) return;
      var want = b.dataset.t; type = want; drawTypes();
      try { var o = await api('/api/category/options', { query: { type: want }, ttl: 600000 }); if (type !== want || !root.isConnected) return; var ob = (o.boards || []).filter(function (x) { return want === 'all' || !/_hot_(sc|rank)$/.test(x.id); }); if (ob.length) bl = ob; } catch (er) { if (type !== want || !root.isConnected) return; LV.toast(er.message); }
      if (type !== want || !root.isConnected) return;
      if (!bl.some(function (x) { return x.id === cur; })) cur = bl[0].id;
      drawBoards(); load(cur);
    });
    function load(id) {
      cur = id; if (inf) inf.stop();
      $$('.bar2 button', root).forEach(function (b) { b.classList.toggle('on', b.dataset.b === id); }); placeSeg(root);
      title((bl.find(function (b) { return b.id === id; }) || {}).label || '榜单');
      var rc = $('#rc', root); rc.innerHTML = '<div class="grid" id="rg">' + gridSk(3) + '</div><div class="sentinel" id="sent"></div>';
      var g = $('#rg', rc), off = 0, sess = '', seen = {}, no = 0, first = true;
      inf = LV.infinite($('#sent', rc), async function () {
        var ty = type;
        var r = ty === 'all' ? await api('/api/rank', { query: { board: id, offset: off, session: sess }, ttl: off ? 0 : TTL })
          : await api('/api/category', { query: { type: ty, board: id, offset: off, session: sess }, ttl: off ? 0 : TTL });
        if (cur !== id || type !== ty) return false;
        remember(r.items);
        var h = '', k = 0;
        r.items.forEach(function (s) { if (s && s.id && !seen[s.id]) { seen[s.id] = 1; no++; h += card(s, { rank: no, i: k++ }); } });
        if (first) {
          first = false; g.innerHTML = '';
          if (!h) { rc.innerHTML = empty('chart', '这个榜单暂时没有内容'); return false; }
          ready();
        }
        if (h) g.insertAdjacentHTML('beforeend', h);
        off = r.next; sess = r.session; return !!(r.more && r.items.length);
      }, { host: g, skel: cardSk });
      cleanups.push(inf.stop);
    }
    $('.bar2', root).addEventListener('click', function (e) {
      var b = e.target.closest('[data-b]'); if (!b || b.dataset.b === cur) return;
      quietURL('/rank?board=' + b.dataset.b);
      var top = $('.bar2', root).offsetTop - nav.offsetHeight - 12; if (window.scrollY > top) window.scrollTo({ top: top, behavior: 'smooth' });
      load(b.dataset.b);
    });
    load(cur);
  }

  // ------------------------------------------------------------ 分类
  async function category() {
    title('分类');
    var st = { type: 'all', board: '', sel: {} };
    var root = mount('<div class="page-top"><h1 class="lt">分类</h1><button type="button" class="btn sm ghost" id="cat-reset" hidden>' + ic('refresh') + '<span>重置筛选</span></button></div>' +
      '<div class="filters cat-filters" id="fl">' + [180, 520, 760, 760].map(function (w) { return '<div class="frow"><div class="skel t" style="width:36px;flex:none;margin-right:28px"></div><div class="skel" style="width:' + w + 'px;height:36px;border-radius:99px"></div></div>'; }).join('') + '</div>' +
      '<div class="grid" id="g" style="margin-top:24px">' + gridSk(3) + '</div><div class="sentinel" id="sent"></div>');
    var inf, opts;
    async function loadOpts() {
      var keep = {}; $$('.fchips', root).forEach(function (f, i) { keep[i] = f.scrollLeft; });
      opts = await api('/api/category/options', { query: { type: st.type }, ttl: 600000 });
      if (!st.board || !opts.boards.some(function (b) { return b.id === st.board; })) st.board = opts.boards[0] ? opts.boards[0].id : '';
      var cur = opts.boards.find(function (b) { return b.id === st.board; });
      var NAME = { '综合': '受众', '时代背景': '背景', '主题情节': '题材', '角色设定': '人设' };
      var html = '';
      // 分类页不放类型（漫剧 / 真人剧 / AI剧）：类型只在榜单页区分
      html += (cur ? cur.groups.map(function (g) {
          return '<div class="frow"><h4>' + esc(NAME[g.name] || g.name) + '</h4><div class="fchips"><button class="chip' + (!st.sel[g.name] ? ' on' : '') + '" data-g="' + esc(g.name) + '" data-o="">全部</button>' +
            g.items.map(function (o) { return '<button class="chip' + (st.sel[g.name] === o.id ? ' on' : '') + '" data-g="' + esc(g.name) + '" data-o="' + o.id + '">' + esc(o.label) + '</button>'; }).join('') + '</div></div>';
        }).join('') : '');
      $('#fl', root).innerHTML = html;
      var hasSel = Object.keys(st.sel).some(function (k) { return !!st.sel[k]; });
      var resetBtn = $('#cat-reset', root);
      if (resetBtn) resetBtn.hidden = !hasSel;
      $$('.fchips', root).forEach(function (f, i) { if (keep[i]) f.scrollLeft = keep[i]; });
      placeSeg(root);
    }
    function loadGrid() {
      if (inf) inf.stop(); var g = $('#g', root);
      if (!g.classList.contains('grid')) { g.outerHTML = '<div class="grid" id="g" style="margin-top:26px"></div>'; g = $('#g', root); }
      g.innerHTML = gridSk(2); $('#sent', root).hidden = false;
      var off = 0, sess = '', seen = {}, first = true, tok = JSON.stringify(st);
      var sel = Object.keys(st.sel).filter(function (k) { return st.sel[k]; }).map(function (k) { return k + ':' + st.sel[k]; });
      inf = LV.infinite($('#sent', root), async function () {
        var r = await api('/api/category', { query: { type: st.type, board: st.board, offset: off, session: sess, sel: sel } }); if (tok !== JSON.stringify(st)) return false;
        remember(r.items); var h = '', k = 0; r.items.forEach(function (s) { if (!seen[s.id]) { seen[s.id] = 1; h += card(s, { i: k++ }); } });
        if (first) { g.innerHTML = ''; first = false; ready(); }
        if (h) g.insertAdjacentHTML('beforeend', h);
        if (!r.more && !Object.keys(seen).length) { g.outerHTML = '<div id="g">' + empty('grid', '没有符合条件的剧', '换个条件试试') + '</div>'; return false; }
        off = r.next; sess = r.session; return !!r.more;
      }, { host: g, skel: cardSk });
      cleanups.push(inf.stop);
    }
    var applyGen = 0;
    async function apply() { var gen = ++applyGen; try { await loadOpts(); if (gen !== applyGen || !root.isConnected) return; loadGrid(); } catch (er) { if (gen === applyGen && root.isConnected) LV.toast(er.message); } }
    root.addEventListener('click', function (e) {
      if (e.target.closest('#cat-reset')) { st.sel = {}; apply(); return; }
      var t = e.target.closest('[data-t]'), b = e.target.closest('[data-bd]'), c = e.target.closest('[data-g]');
      if (t && t.dataset.t !== st.type) { st.type = t.dataset.t; st.board = ''; st.sel = {}; apply(); }
      else if (b && b.dataset.bd !== st.board) { st.board = b.dataset.bd; st.sel = {}; apply(); }
      else if (c && (st.sel[c.dataset.g] || '') !== c.dataset.o) { st.sel[c.dataset.g] = c.dataset.o; apply(); }
    });
    try { await loadOpts(); loadGrid(); } catch (e) { $('#g', root).outerHTML = '<div id="g">' + failed(e.message) + '</div>'; }
  }

  // ------------------------------------------------------------ 搜索：关键词联想 + 热门搜索词 + 独立搜索结果页
  var recent = [];
  try { recent = JSON.parse(localStorage.getItem('lvguo.recent') || '[]'); } catch (e) {}
  function saveRecent(t) { t = (t || '').trim(); if (!t) return; recent = [t].concat(recent.filter(function (x) { return x !== t; })).slice(0, 12); try { localStorage.setItem('lvguo.recent', JSON.stringify(recent)); } catch (e) {} }
  function toKeyword(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/[：:·\-—\u2014，,！!？?].*$/, '').replace(/[（(\[【《》\]】）].*$/, '').trim();
    if (!s) s = String(raw || '').trim();
    return s.length > 10 ? s.slice(0, 10) : s;
  }
  function extractHotKeywords(list) {
    var out = [], seen = Object.create(null);
    (list || []).forEach(function (item) {
      if (!item) return;
      var kws = [];
      if (item.title) kws.push(toKeyword(item.title));
      (item.category || '').split(',').forEach(function (c) { c = c.trim(); if (c && c.length <= 8) kws.push(c); });
      kws.forEach(function (kw) {
        if (!kw || kw.length < 2 || seen[kw]) return;
        seen[kw] = 1;
        out.push(kw);
      });
    });
    return out.slice(0, 16);
  }
  var HOT = null, HOT_KW = null, HOT_T = 0, hotLoading = null, searchLiveRun = null, closeTopSuggest = function () {};
  var DEFAULT_HOT_KW = ['都市', '甜宠', '古装', '战神', '逆袭', '重生', '悬疑', '家庭', '闪婚', '总裁'];
  (function () {
    var h = persist('hot'); if (h && h.v) { HOT = h.v; HOT_T = h.t; remember(HOT); }
    var hk = persist('hotkw'); if (hk && Array.isArray(hk.v) && hk.v.length) HOT_KW = hk.v;
    else if (HOT) HOT_KW = extractHotKeywords(HOT);
  })();
  function localSeedKeywords() {
    var out = [], seen = Object.create(null);
    function pushKw(kw) { if (kw && kw.length >= 2 && !seen[kw] && out.length < 12) { seen[kw] = 1; out.push(kw); } }
    Object.keys(cache).slice(0, 24).forEach(function (id) {
      var item = cache[id];
      if (!item) return;
      if (item.title) pushKw(toKeyword(item.title));
      (item.category || '').split(',').forEach(function (c) { pushKw(c.trim()); });
    });
    DEFAULT_HOT_KW.forEach(pushKw);
    return out;
  }
  function loadHotKeywords() {
    if (HOT_KW && HOT_KW.length && Date.now() - HOT_T < 600000) return Promise.resolve(HOT_KW);
    if (hotLoading) return hotLoading;
    hotLoading = boards().then(function (bl) {
      return boardItems((bl.find(function (b) { return /热搜/.test(b.label); }) || bl[0]).id, 24);
    }).then(function (list) {
      if (list && list.length) {
        HOT = list.map(slim); HOT_T = Date.now(); HOT_KW = extractHotKeywords(list);
        persist('hot', { t: HOT_T, v: HOT }); persist('hotkw', { t: HOT_T, v: HOT_KW });
      }
      return HOT_KW || localSeedKeywords();
    }).catch(function () { return HOT_KW || localSeedKeywords(); }).then(function (res) { hotLoading = null; return res; });
    return hotLoading;
  }
  function closeSearch() { closeTopSuggest(); }
  function syncTopSearch(q) {
    var topIn = $('#topSearchInput'), topClr = $('#topSearchClear');
    if (topIn && topIn.value !== (q || '')) topIn.value = q || '';
    if (topClr) topClr.hidden = !(q && q.trim());
  }
  function openSearch(q0) {
    if (PL) return;
    closeTopSuggest();
    var q = (q0 || '').trim();
    if (q) saveRecent(q);
    if (stripBase(location.pathname) === '/search' && searchLiveRun) {
      var spIn = $('#sp-input');
      if (q) { if (spIn) spIn.value = q; syncTopSearch(q); searchLiveRun(q, true); }
      else if (spIn) { spIn.focus(); spIn.select(); }
      return;
    }
    go('/search' + (q ? '?q=' + encodeURIComponent(q) : ''));
  }
  function searchPage(q0) {
    title(q0 ? ('搜索 · ' + q0) : '搜索');
    syncTopSearch(q0 || '');
    var root = mount('<div class="spage">' +
      '<div class="sp-head"><h1>搜索</h1>' +
      '<div class="sp-box-wrap"><form id="sp-form" class="sp-box" autocomplete="off">' + ic('search') +
      '<input id="sp-input" type="search" placeholder="输入剧名、演员或关键词..." spellcheck="false" value="' + esc(q0 || '') + '">' +
      '<button id="sp-clear" class="sp-clr" type="button"' + (q0 ? '' : ' hidden') + ' aria-label="清除">' + ic('close') + '</button>' +
      '<button class="btn primary sp-go" type="submit">搜索</button></form><div id="sp-suggest" class="top-suggest" hidden></div></div></div>' +
      '<div id="sp-body"></div></div>');
    var form = $('#sp-form', root), inp = $('#sp-input', root), clr = $('#sp-clear', root), body = $('#sp-body', root), spSug = $('#sp-suggest', root);
    var spSugTok = 0;
    function hideSpSug() { spSugTok++; if (spSug) { spSug.hidden = true; spSug.innerHTML = ''; } }
    function renderSpSug(q, sList, kws, loadingMore) {
      if (!spSug) return;
      sList = (sList || []).slice(0, 4);
      kws = (kws || []).slice(0, 8);
      if (!sList.length && !kws.length && !loadingMore) {
        kws = [q];
      }
      var sHtml = sList.length
        ? '<div class="ts-hd">直达剧集</div><div class="ts-series-list">' + sList.map(function (s) {
            var sub = [s.episodes ? '全 ' + s.episodes + ' 集' : '待上线', s.category || ''].filter(Boolean).join(' · ');
            return '<button type="button" class="ts-series" data-sid="' + esc(s.id) + '" data-stitle="' + esc(s.title) + '" data-seps="' + (+s.episodes || 0) + '">' +
              '<span class="ts-cov">' + (s.cover ? LV.img(s.cover, s.title, 120) : ic('film')) + '</span>' +
              '<span class="ts-smeta"><span class="ts-stitle">' + hl(s.title, q) + '</span>' +
              (sub ? '<span class="ts-ssub">' + esc(sub) + '</span>' : '') + '</span>' +
              '<span class="ts-go">' + (s.episodes ? '直达' : '追更') + '</span></button>';
          }).join('') + '</div>'
        : '';
      var rowsHtml = (loadingMore && !kws.length)
        ? '<button type="button" class="ts-item" data-sq="' + esc(q) + '">' + ic('search') + '<span class="ts-txt">' + esc(q) + '</span><span class="ts-tag">搜索</span></button>'
        : kws.map(function (kw) {
            var isSelf = kw === q && !sList.length && kws.length === 1;
            return '<button type="button" class="ts-item" data-sq="' + esc(kw) + '">' + ic('search') + '<span class="ts-txt">' + hl(kw, q) + '</span>' + (isSelf ? '<span class="ts-tag">搜索</span>' : '') + '</button>';
          }).join('');
      var skHtml = loadingMore
        ? [64, 48, 72, 54].map(function (w) { return '<div class="ts-sk"><i class="skel"></i><span class="skel" style="max-width:' + w + '%"></span></div>'; }).join('')
        : '';
      spSug.innerHTML = sHtml + ((rowsHtml || skHtml) ? ('<div class="ts-hd">搜索建议</div>' + rowsHtml + skHtml) : '');
      spSug.hidden = false;
    }
    var fetchSpSug = LV.debounce(function () {
      var q = inp.value.trim();
      if (!q || q === lastQ || document.activeElement !== inp) { hideSpSug(); return; }
      var myTok = ++spSugTok;
      api('/api/suggest', { query: { q: q }, ttl: 120000 }).then(function (r) {
        if (!root.isConnected || myTok !== spSugTok || inp.value.trim() !== q || q === lastQ || document.activeElement !== inp) return;
        var sList = (r && Array.isArray(r.series)) ? r.series.filter(function (s) { return s && s.id && s.title; }).slice(0, 4) : [];
        if (sList.length) remember(sList);
        var kws = ((r && r.items) || []).map(function (w) { return String(w || '').trim(); }).filter(Boolean).slice(0, 8);
        renderSpSug(q, sList, kws, false);
      }).catch(function () {
        if (root.isConnected && myTok === spSugTok && inp.value.trim() === q && q !== lastQ && document.activeElement === inp) {
          renderSpSug(q, [], [q], false);
        }
      });
    }, 80);
    function triggerSpSug() {
      var q = inp.value.trim();
      if (!q || q === lastQ || document.activeElement !== inp) { hideSpSug(); return; }
      renderSpSug(q, [], [], true);
      fetchSpSug();
    }
    var tok = 0, page = 1, lastQ = null, seen = {}, totalShown = 0, inf = null;
    setTimeout(function () { if (root.isConnected && !q0) inp.focus(); }, 30);

    function stopInf() { if (inf) { inf.stop(); inf = null; } }
    function renderHotKeywords(kws) {
      if (!kws || !kws.length) return '';
      return kws.map(function (kw, i) {
        return '<button type="button" class="hot-kw" data-q="' + esc(kw) + '">' +
          '<span class="hk-n' + (i < 3 ? ' top' : '') + '">' + (i + 1) + '</span>' +
          '<span class="hk-t">' + esc(kw) + '</span></button>';
      }).join('');
    }
    function idle() {
      stopInf();
      var recHtml = recent.length ? '<section class="sp-sec"><div class="sp-sh"><h2>最近搜索</h2><button type="button" class="more" data-clear>清空</button></div><div class="sp-chips">' + recent.slice(0, 12).map(function (t) { return '<button type="button" class="chip" data-q="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</div></section>' : '';
      body.innerHTML = recHtml + '<section class="sp-sec"><div class="sp-sh"><h2>大家都在搜</h2></div><div class="hot-kws" id="sp-hot">' +
        (HOT_KW && HOT_KW.length ? renderHotKeywords(HOT_KW) : '<div class="skel" style="height:44px;border-radius:10px"></div><div class="skel" style="height:44px;border-radius:10px"></div><div class="skel" style="height:44px;border-radius:10px"></div><div class="skel" style="height:44px;border-radius:10px"></div>') +
        '</div></section>';
      loadHotKeywords().then(function (kws) {
        if (!root.isConnected || inp.value.trim()) return;
        var el = $('#sp-hot', body);
        if (el) el.innerHTML = kws.length ? renderHotKeywords(kws) : '<p style="color:var(--text-3);font-size:13.5px">暂无热门关键词</p>';
      });
    }

    async function loadPage(q, curTok) {
      var curPage = page;
      try {
        var r = await api('/api/search', { query: { q: q, page: curPage }, ttl: TTL });
        if (!root.isConnected || curTok !== tok) return false;
        remember(r.items);
        var grid = $('#sp-grid', body); if (!grid) return false;
        var list = (r.items || []).filter(function (s) { if (!s || !s.id || seen[s.id]) return false; seen[s.id] = 1; return true; });
        if (curPage === 1) {
          if (!list.length) {
            stopInf();
            body.innerHTML = '<div class="sp-none">' + empty('search', '没有找到“' + q + '”相关的剧', '换个关键词试试', '<button type="button" class="btn" data-reset>返回热搜词</button>') + '</div>';
            return false;
          }
          grid.innerHTML = '';
        }
        totalShown += list.length;
        var cntEl = $('#sp-cnt', body);
        if (cntEl) cntEl.textContent = '已显示 ' + totalShown + (r.more ? '+' : '') + ' 部';
        grid.insertAdjacentHTML('beforeend', list.map(function (s, i) {
          var sub = [s.episodes ? s.episodes + ' 集' : '', LV.plays(s.plays)].concat(cats(s, 1)).filter(Boolean).join(' · ');
          return card(s, { i: i, th: hl(s.title, q), sub: sub });
        }).join(''));
        page = curPage + 1;
        return !!(r.more && list.length);
      } catch (e) {
        if (!root.isConnected || curTok !== tok) return false;
        if (curPage === 1) { stopInf(); body.innerHTML = failed(e.message); }
        else LV.toast(e.message || '加载失败，请重试');
        return false;
      }
    }

    function run(q, commit) {
      hideSpSug();
      q = (q || '').trim();
      clr.hidden = !q;
      syncTopSearch(q);
      if (commit && q) saveRecent(q);
      if (q === lastQ && !commit) return;
      if (q === lastQ && commit) return;
      lastQ = q;
      quietURL('/search' + (q ? '?q=' + encodeURIComponent(q) : ''));
      title(q ? ('搜索 · ' + q) : '搜索');
      var curTok = ++tok;
      stopInf();
      if (!q) return idle();
      totalShown = 0;
      body.innerHTML = '<section class="sp-sec"><div class="sp-sh"><h2>“' + esc(q) + '”的搜索结果</h2><span class="sp-cnt" id="sp-cnt"></span></div><div class="grid" id="sp-grid">' + gridSk(2) + '</div><div class="sentinel" id="sp-sent"></div></section>';
      page = 1; seen = {};
      loadPage(q, curTok).then(function (hasMore) {
        if (!hasMore || !root.isConnected || curTok !== tok) return;
        var grid = $('#sp-grid', body), sent = $('#sp-sent', body);
        if (!grid || !sent) return;
        inf = LV.infinite(sent, function () {
          if (!root.isConnected || curTok !== tok) return Promise.resolve(false);
          return loadPage(q, curTok);
        }, { host: grid, skel: cardSk });
        cleanups.push(stopInf);
      });
    }

    searchLiveRun = run;
    cleanups.push(function () { stopInf(); if (searchLiveRun === run) searchLiveRun = null; syncTopSearch(''); });

    inp.addEventListener('input', function (e) {
      var v = inp.value.trim();
      clr.hidden = !v;
      if (!v) { hideSpSug(); if (lastQ) run('', false); return; }
      if (!e.isComposing) triggerSpSug();
    });
    inp.addEventListener('compositionend', function () { triggerSpSug(); });
    inp.addEventListener('focus', function () { var v = inp.value.trim(); if (v && v !== lastQ) triggerSpSug(); });
    inp.addEventListener('click', function () { var v = inp.value.trim(); if (v && v !== lastQ && spSug && spSug.hidden) triggerSpSug(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideSpSug(); });
    inp.addEventListener('blur', function () { hideSpSug(); });
    if (spSug) {
      spSug.addEventListener('pointerdown', function (e) { e.preventDefault(); });
      spSug.addEventListener('click', function (e) {
        var sb = e.target.closest('[data-sid]');
        if (sb) {
          var sid = sb.dataset.sid, stitle = sb.dataset.stitle || '', seps = +(sb.dataset.seps || 0);
          if (stitle) saveRecent(stitle);
          hideSpSug();
          if (seps > 0) openDetail(sid); else soonPopup(sid, { title: stitle });
          return;
        }
        var qb = e.target.closest('[data-sq]');
        if (qb) { inp.value = qb.dataset.sq; hideSpSug(); run(qb.dataset.sq, true); }
      });
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); hideSpSug(); inp.blur(); run(inp.value, true); });
    clr.onclick = function () { inp.value = ''; hideSpSug(); run('', false); inp.focus(); };
    root.addEventListener('click', function (e) {
      // 只把热搜词 / 最近搜索按钮当作关键词；封面占位图 span.im 也带 data-q（32px 缩略图），不能误触发搜索
      var qbtn = e.target.closest('.hot-kw[data-q], .chip[data-q]'), cl = e.target.closest('[data-clear]'), rs = e.target.closest('[data-reset]'), cid = e.target.closest('[data-id]');
      if (cid && inp.value.trim()) saveRecent(inp.value.trim());
      if (qbtn) { inp.value = qbtn.dataset.q; run(qbtn.dataset.q, true); }
      else if (cl) { recent = []; try { localStorage.removeItem('lvguo.recent'); } catch (x) {} lastQ = null; run('', false); }
      else if (rs) { inp.value = ''; run('', false); inp.focus(); }
    });
    run(inp.value, !!inp.value);
  }
  (function () {
    var tf = $('#topSearchForm'), ti = $('#topSearchInput'), tc = $('#topSearchClear'), td = $('#topSuggest');
    if (!tf || !ti || !td) return;
    var reqTok = 0, activeIdx = -1;
    function hideSuggest() { reqTok++; td.hidden = true; td.innerHTML = ''; activeIdx = -1; }
    closeTopSuggest = hideSuggest;
    function renderSuggest(q, items, loadingMore, seriesList) {
      var sList = (seriesList || []).slice(0, 4);
      if (!items.length && !sList.length && !loadingMore) { hideSuggest(); return; }
      activeIdx = -1;
      var seriesHtml = sList.length
        ? '<div class="ts-hd">直达剧集</div><div class="ts-series-list">' + sList.map(function (s) {
            var sub = [s.episodes ? '全 ' + s.episodes + ' 集' : '待上线', s.category || ''].filter(Boolean).join(' · ');
            return '<button type="button" class="ts-series ts-nav" data-sid="' + esc(s.id) + '" data-stitle="' + esc(s.title) + '" data-seps="' + (+s.episodes || 0) + '">' +
              '<span class="ts-cov">' + (s.cover ? LV.img(s.cover, s.title, 120) : ic('film')) + '</span>' +
              '<span class="ts-smeta"><span class="ts-stitle">' + (q ? hl(s.title, q) : esc(s.title)) + '</span>' +
              (sub ? '<span class="ts-ssub">' + esc(sub) + '</span>' : '') + '</span>' +
              '<span class="ts-go">' + (s.episodes ? '直达' : '追更') + '</span></button>';
          }).join('') + '</div>'
        : '';
      var hd = q ? '搜索建议' : (recent.length ? '最近 / 热门搜索' : '大家都在搜');
      var rowsHtml = items.map(function (it) {
        return '<button type="button" class="ts-item ts-nav" data-sq="' + esc(it.kw) + '">' + ic(it.isRecent ? 'clock' : 'search') +
          '<span class="ts-txt">' + (q ? hl(it.kw, q) : esc(it.kw)) + '</span>' +
          (it.tag ? '<span class="ts-tag">' + esc(it.tag) + '</span>' : '') + '</button>';
      }).join('');
      var skHtml = loadingMore ? [62, 48, 70, 54].map(function (w) {
        return '<div class="ts-sk"><i class="skel"></i><span class="skel" style="max-width:' + w + '%"></span></div>';
      }).join('') : '';
      td.innerHTML = seriesHtml + ((rowsHtml || skHtml) ? ('<div class="ts-hd">' + hd + '</div>' + rowsHtml + skHtml) : '');
      td.hidden = false;
    }
    function fetchTopSuggest() {
      var q = ti.value.trim();
      var myTok = ++reqTok;
      if (!q) {
        var rItems = recent.slice(0, 5).map(function (kw) { return { kw: kw, isRecent: true, tag: '最近' }; });
        if (HOT_KW && HOT_KW.length) {
          var seen = Object.create(null); rItems.forEach(function (x) { seen[x.kw] = 1; });
          HOT_KW.forEach(function (kw) { if (!seen[kw] && rItems.length < 10) { seen[kw] = 1; rItems.push({ kw: kw, isRecent: false, tag: '热搜' }); } });
          renderSuggest('', rItems, false);
        } else {
          renderSuggest('', rItems, true);
          loadHotKeywords().then(function (kws) {
            if (myTok !== reqTok || document.activeElement !== ti || ti.value.trim()) return;
            var merged = recent.slice(0, 5).map(function (kw) { return { kw: kw, isRecent: true, tag: '最近' }; });
            var seen2 = Object.create(null); merged.forEach(function (x) { seen2[x.kw] = 1; });
            (kws || []).forEach(function (kw) { if (!seen2[kw] && merged.length < 10) { seen2[kw] = 1; merged.push({ kw: kw, isRecent: false, tag: '热搜' }); } });
            renderSuggest('', merged, false);
          });
        }
        return;
      }
      renderSuggest(q, [{ kw: q, isRecent: false, tag: '搜索' }], true);
      api('/api/suggest', { query: { q: q }, ttl: 120000 }).then(function (r) {
        if (myTok !== reqTok || ti.value.trim() !== q || document.activeElement !== ti) return;
        var seriesList = (r && Array.isArray(r.series)) ? r.series.filter(function (s) { return s && s.id && s.title; }) : [];
        if (seriesList.length) remember(seriesList);
        var seen = Object.create(null), list = [];
        ((r && r.items) || []).forEach(function (kw) {
          kw = String(kw || '').trim();
          if (kw && !seen[kw] && list.length < 8) { seen[kw] = 1; list.push({ kw: kw, isRecent: false, tag: '' }); }
        });
        if (!list.length && !seriesList.length) list.push({ kw: q, isRecent: false, tag: '搜索' });
        renderSuggest(q, list, false, seriesList);
      }).catch(function () {
        if (myTok !== reqTok || ti.value.trim() !== q || document.activeElement !== ti) return;
        renderSuggest(q, [{ kw: q, isRecent: false, tag: '搜索' }], false);
      });
    }
    var liveSuggest = LV.debounce(fetchTopSuggest, 60);
    ti.addEventListener('focus', function () { fetchTopSuggest(); });
    ti.addEventListener('click', function () { if (td.hidden) fetchTopSuggest(); });
    ti.addEventListener('input', function (e) {
      if (tc) tc.hidden = !ti.value.trim();
      if (!e.isComposing) liveSuggest();
    });
    ti.addEventListener('compositionend', function () { liveSuggest(); });
    ti.addEventListener('keydown', function (e) {
      if (td.hidden) return;
      var items = $$('.ts-nav', td);
      if (!items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        activeIdx = e.key === 'ArrowDown' ? (activeIdx + 1) % items.length : (activeIdx <= 0 ? items.length - 1 : activeIdx - 1);
        items.forEach(function (el, idx) { el.classList.toggle('on', idx === activeIdx); });
        var cur = items[activeIdx];
        ti.value = cur.dataset.sq || cur.dataset.stitle || ti.value;
        if (tc) tc.hidden = !ti.value.trim();
      } else if (e.key === 'Enter' && activeIdx >= 0 && items[activeIdx] && items[activeIdx].dataset.sid) {
        e.preventDefault();
        var sbtn = items[activeIdx];
        var sid = sbtn.dataset.sid, stitle = sbtn.dataset.stitle || '', seps = +(sbtn.dataset.seps || 0);
        if (stitle) saveRecent(stitle);
        hideSuggest();
        if (seps > 0) openDetail(sid); else soonPopup(sid, { title: stitle });
      } else if (e.key === 'Escape') {
        hideSuggest();
      }
    });
    td.addEventListener('pointerdown', function (e) { e.preventDefault(); });
    td.addEventListener('click', function (e) {
      var sb = e.target.closest('[data-sid]');
      if (sb) {
        var sid = sb.dataset.sid, stitle = sb.dataset.stitle || '', seps = +(sb.dataset.seps || 0);
        if (stitle) saveRecent(stitle);
        hideSuggest();
        if (seps > 0) openDetail(sid); else soonPopup(sid, { title: stitle });
        return;
      }
      var b = e.target.closest('[data-sq]');
      if (!b) return;
      var q = b.dataset.sq;
      ti.value = q;
      if (tc) tc.hidden = !q;
      hideSuggest();
      openSearch(q);
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.top-search-wrap')) hideSuggest();
    });
    tf.addEventListener('submit', function (e) {
      e.preventDefault();
      hideSuggest();
      var q = ti.value.trim();
      openSearch(q);
    });
    if (tc) tc.onclick = function () {
      ti.value = ''; tc.hidden = true; ti.focus();
      fetchTopSuggest();
    };
  })();

  // ------------------------------------------------------------ 详情：海报 + 信息 + 选集（简介只出现一次）
  function epGroups(n) { return n > 110 ? LV.group(n, 100) : [[1, n]]; }
  function epNum(e, i, cur, seen, playing) {
    return '<button class="epn' + (cur ? ' cur' : '') + (seen ? ' seen' : '') + '" data-ep="' + i + '" title="第 ' + e.index + ' 集' + (e.duration ? ' · ' + LV.time(e.duration) : '') + '">' +
      (cur && playing ? '<i class="eq"><b></b><b></b><b></b></i>' : '') + '<span>' + e.index + '</span></button>';
  }
  function epSk(n) { return Array.from({ length: n }, function () { return '<div class="epn sk skel"></div>'; }).join(''); }
  function epTabs(G, gi, attr) { return G.length > 1 ? '<div class="eptabs">' + G.map(function (g, i) { return '<button class="' + (i === gi ? 'on' : '') + '" ' + attr + '="' + i + '">' + g[0] + '–' + g[1] + '</button>'; }).join('') + '</div>' : ''; }
  async function detail(id) {
    var s = cache[id] || {}, p0 = progressOf(id), warmVid0 = (p0 && p0.vid) || s.firstVid || ''; title(s.title || '');
    if (warmVid0) playInfo(warmVid0, LV.get('quality')).catch(function () {});
    var root = mount('<div class="dpage"><button class="dback" data-back>' + ic('back') + '<span>返回</span></button>' +
      '<section class="dhead"><div class="dposter poster">' + (s.cover ? LV.img(s.cover, s.title, 600, true) : '') + '</div>' +
      '<div class="dinfo">' + (s.title ? '<h1>' + esc(s.title) + '</h1>' : '<div class="skel" style="width:60%;height:44px"></div>') + '<div class="skel t" style="width:40%;margin-top:22px"></div><div class="skel t" style="width:92%;margin-top:22px"></div><div class="skel t" style="width:86%;margin-top:12px"></div><div class="skel t s" style="margin-top:12px"></div><div class="skel" style="width:190px;height:48px;border-radius:12px;margin-top:30px"></div></div></section>' +
      '<section class="dsec"><div class="sh2"><h2>选集</h2></div><div class="epg">' + epSk(30) + '</div></section></div>');
    var r; try { r = await api('/api/detail', { query: { id: id }, ttl: TTL }); } catch (e) {
      var unavail = isUnavailableErr(e && e.message);
      if (unavail) offIds[id] = 1;
      if (!$('.dposter .im', root)) $('.dposter', root).innerHTML = LV.img('', s.title || '暂无封面', 600, true);
      var di0 = $('.dinfo', root);
      if (di0) {
        di0.innerHTML = '<h1>' + esc(s.title || '剧集暂不可用') + '</h1>' +
          '<div class="dsoon"><span class="tag">' + (unavail ? '已下架' : '加载失败') + '</span><span>' + esc(unavail ? '该剧已下架或暂不可播放' : (e && e.message || '请稍后重试')) + '</span></div>';
      }
      $('.dsec', root).outerHTML = unavail
        ? empty('film', '该剧已下架或暂不可用', '上游已移除该剧集，无法查看详情或播放', '<button class="btn primary" data-back>' + ic('back') + '返回上一页</button>')
        : failed(e && e.message);
      return;
    }
    if (stripBase(location.pathname) !== '/detail/' + id) return;
    var d = r.detail, prog = latestProgress(id, r.progress), fav = !!r.favorite, cur = prog ? prog.episodeIndex : -1, n = d.episodes.length;
    d.favorite = fav;
    if (LV.loggedIn) setFavCache(id, fav);
    if (n === 0) { if (hops > 0) window.history.back(); else go('/'); setTimeout(function () { soonPopup(id); }, 60); return; }   // 未上线：弹出追更提示，不进详情
    remember([{ id: id, title: d.title, cover: d.cover, episodes: d.count || n, intro: d.intro, plays: d.plays, category: d.category }]);
    title(d.title);
    var info = { id: id, title: d.title, cover: d.cover, rating: d.rating, tag: d.tag, count: d.count || n, plays: d.plays, category: d.category };
    if (!$('.dposter .im', root)) { $('.dposter', root).innerHTML = LV.img(d.cover, d.title, 600, true); }
    var long = (d.intro || '').length > 120;
    var rv = r.reservation || null, reserved = !!r.reserved;
    var when = rv ? (rv.publishText || (rv.time ? LV.day(rv.time) + ' 上线' : '')) : '';
    function resvBtn() { return reserved
      ? '<button class="btn lg resv on" data-act="resv">' + ic('check') + '<span>追更中</span></button>'
      : '<button class="btn primary lg resv" data-act="resv">' + ic('bell') + '<span>加入追更</span></button>'; }
    var authorRowHtml = '';
    if (d.author) {
      authorRowHtml = '<div class="dcast"><span class="dcast-label">原著作者</span>' +
        '<button type="button" class="creator-chip" data-creator="' + esc(d.author) + '" data-creator-kind="author"' + (d.authorId ? ' data-creator-id="' + esc(d.authorId) + '"' : '') + '>' + esc(d.author) + '</button>' +
        (d.originalBook ? '<span class="dcast-note">（' + esc(d.originalBook) + '）</span>' : '') + '</div>';
    } else if (d.originalBook) {
      authorRowHtml = '<div class="dcast"><span class="dcast-label">原著</span>' +
        '<span class="dcast-note">' + esc(d.originalBook) + '</span></div>';
    }
    var castList = (Array.isArray(d.cast) && d.cast.length)
      ? d.cast
      : (Array.isArray(d.actors) ? d.actors.map(function (a) { return { name: a }; }) : []);
    $('.dinfo', root).innerHTML = '<h1>' + esc(d.title) + '</h1>' +
      (n === 0 ? '<div class="dsoon"><span class="tag">待上线</span>' + (when ? '<span>' + esc(when) + '</span>' : '') + '</div>' : '<div class="dmeta">' + metaHtml(info) + '</div>') +
      (d.intro ? '<div class="dintro' + (long ? ' clamp' : '') + '"><p>' + esc(d.intro) + '</p>' + (long ? '<button class="more2" data-act="more">展开</button>' : '') + '</div>' : '') +
      authorRowHtml +
      (castList.length ? '<div class="dcast"><span class="dcast-label">主创 / 主演</span>' + castList.slice(0, 10).map(function (c) {
        return '<button type="button" class="creator-chip" data-creator="' + esc(c.name) + '" data-creator-kind="actor"' + (c.id ? ' data-creator-id="' + esc(c.id) + '"' : '') + (c.encryptedId ? ' data-creator-enc-id="' + esc(c.encryptedId) + '"' : '') + (c.role ? ' data-creator-role="' + esc(c.role) + '"' : '') + (c.avatar ? ' data-creator-avatar="' + esc(c.avatar) + '"' : '') + '>' +
          (c.avatar ? '<img class="cc-av" src="' + esc(LV.sized(c.avatar, 80)) + '" alt="">' : '') +
          esc(c.name) + (c.role ? '<small>· ' + esc(c.role) + '</small>' : '') + '</button>';
      }).join('') + '</div>' : '') +
      '<div class="dacts">' +
      // 未上线（没有可播集）→ 追更为主操作，替代「播放」；上线的才显示播放。追更入口只对未上线的剧/季出现。
      (n === 0
        ? resvBtn()
        : '<button class="btn primary lg" data-act="play">' + ic('play2') + (prog ? '继续观看 第 ' + (cur + 1) + ' 集' : '播放第 1 集') + '</button>') +
      '<button class="btn lg' + (fav ? ' faved' : '') + '" data-act="fav">' + ic(fav ? 'heartfill' : 'heart') + '<span>' + (fav ? '已收藏' : '收藏') + '</span></button>' +
      (n > 0 && LV.caps.download ? '<button class="btn lg" data-act="dl">' + ic('download') + '<span>下载剧集</span></button>' : '') + '</div>';
    var di = $('.dintro.clamp', root); if (di) { var p = $('p', di); if (p.scrollHeight <= p.clientHeight + 2) { di.classList.remove('clamp'); $('.more2', di).remove(); } }
    var warmed = false, targetEp = d.episodes[Math.max(0, cur)];
    if (!PL && targetEp) { warmed = true; prewarm(targetEp.vid, undefined, id, targetEp.duration || 0); }
    $('.dhead', root).addEventListener('pointerover', function (e) { if (!warmed && e.target.closest('[data-act=play]') && d.episodes[Math.max(0, cur)]) { warmed = true; var tep = d.episodes[Math.max(0, cur)]; prewarm(tep.vid, undefined, id, tep.duration || 0); } });
    $('.dhead', root).addEventListener('click', function (e) {
      var cr = e.target.closest('[data-creator]');
      if (cr) { openCreatorPage(cr.dataset); return; }
      var a = e.target.closest('[data-act]'); if (!a) return;
      if (a.dataset.act === 'more') { var w = a.parentNode, c = w.classList.toggle('clamp'); a.textContent = c ? '展开' : '收起'; return; }
      if (a.dataset.act === 'play') return openPlayer(d, Math.max(0, cur), prog ? prog.positionMs : 0);
      if (a.dataset.act === 'dl') return openDownloadDialog(d);
      if (a.dataset.act === 'resv') {
        var add = !reserved;
        // 取消追更必须二次确认，避免误触
        return (add ? Promise.resolve(true) : confirmBox('取消追更？', '《' + d.title + '》上线后将不再提醒。', '取消追更', true)).then(function (ok) {
          if (!ok) return;
          a.disabled = true;
          return api('/api/reservation', { body: { id: id, add: add, title: d.title, cover: d.cover, episodeCount: d.count || 0, desc: d.intro || '' } }).then(function () {
            reserved = add; a.outerHTML = resvBtn();
            LV.toast(add ? '已加入本地追更' : '已取消本地追更');
          }, function (er) { a.disabled = false; LV.toast(er.message); });
        });
      }
      var want = !fav; a.disabled = true;
      api('/api/favorite', { body: { id: id, add: want, title: d.title, cover: d.cover } }).then(function () { fav = want; setFavCache(id, fav); a.classList.toggle('faved', fav); a.innerHTML = ic(fav ? 'heartfill' : 'heart') + '<span>' + (fav ? '已收藏' : '收藏') + '</span>'; LV.toast(fav ? '已加入本地收藏' : '已取消本地收藏'); }, function (e2) { LV.toast(e2.message); }).then(function () { a.disabled = false; });
    });
    var G = epGroups(n), gi = cur > 0 && G.length > 1 ? Math.floor(cur / 100) : 0, sec = $('.dsec', root);
    function applyDetailProgress(nextProg) {
      if (!nextProg || nextProg.seriesId !== id) return;
      if (prog && (nextProg.time || 0) < (prog.time || 0) && nextProg.episodeIndex === prog.episodeIndex) return;
      prog = nextProg; cur = prog.episodeIndex; gi = cur > 0 && G.length > 1 ? Math.floor(cur / 100) : 0;
      var button = $('[data-act=play]', root);
      if (button) button.innerHTML = ic('play2') + '继续观看 第 ' + (cur + 1) + ' 集';
      drawEps(false);
    }
    function progressChanged(e) { applyDetailProgress(e && e.detail); }
    function historyChanged() { applyDetailProgress(progressOf(id)); }
    window.addEventListener('lv:progress', progressChanged);
    window.addEventListener('lv:history', historyChanged);
    cleanups.push(function () {
      window.removeEventListener('lv:progress', progressChanged);
      window.removeEventListener('lv:history', historyChanged);
    });
    function drawEps(anim) {
      sec.innerHTML = '<div class="sh2"><h2>选集</h2><span>共 ' + n + ' 集' + (prog ? ' · 上次看到第 ' + (cur + 1) + ' 集' : '') + '</span>' + epTabs(G, gi, 'data-gi') + '</div>' +
        '<div class="epg' + (anim ? ' swap' : '') + '">' + d.episodes.slice(G[gi][0] - 1, G[gi][1]).map(function (e, k) { var i = G[gi][0] - 1 + k; return epNum(e, i, i === cur, i < cur, false); }).join('') + '</div>';
    }
    if (n === 0) { sec.innerHTML = ''; sec.hidden = true; }   // 未上线没有选集，不放空壳（保留节点给季选择器定位）
    else drawEps(false);
    {
      // 多季剧先放占位（季列表第一次要几秒），避免看起来「不能选季」
      var box = null;
      if (d.multiSeason) {
        box = document.createElement('section'); box.className = 'dseasons';
        box.innerHTML = '<div class="sh2"><h2>选择季</h2><span>' + (d.seasonIndex ? '当前第 ' + d.seasonIndex + ' 季' : '') + '</span></div><div class="seasrow">' + [1, 2, 3, 4].map(function () { return '<span class="seachip sk skel"></span>'; }).join('') + '</div>';
        sec.parentNode.insertBefore(box, sec);
      }
      var cachedDetailSeas = seasonsCache.get(id);
      var seasPromise = (cachedDetailSeas && Date.now() - cachedDetailSeas.at < 600e3)
        ? Promise.resolve({ seasons: cachedDetailSeas.list })
        : api('/api/seasons', { query: { id: id, quick: '1' }, ttl: TTL }).then(function (sr) {
            var list = (sr && sr.seasons) || [];
            var entry = { at: Date.now(), list: list };
            seasonsCache.set(id, entry);
            list.forEach(function (x) { if (x && x.id) seasonsCache.set(x.id, entry); });
            return sr;
          });
      seasPromise.then(function (sr) {
        var list = (sr && sr.seasons) || [];
        if (stripBase(location.pathname) !== '/detail/' + id) return;
        if (list.length < 2) { if (box) box.remove(); return; }
        if (!box) { box = document.createElement('section'); box.className = 'dseasons'; sec.parentNode.insertBefore(box, sec); }
        box.innerHTML = '<div class="sh2"><h2>选择季</h2><span>共 ' + list.length + ' 季</span></div><div class="seasrow">' +
          list.map(function (se) {
            var cur = String(se.id) === String(id) || (d && d.id && String(se.id) === String(d.id)), soon = !se.episodes;
            return '<button class="seachip' + (cur ? ' on' : '') + (soon ? ' soon' : '') + '" data-sid="' + se.id + '">' +
              '<b>第 ' + se.number + ' 季</b>' + (soon ? '<i>待上线</i>' : '') + '</button>';
          }).join('') + '</div>';
        var on = $('.seachip.on', box), row = $('.seasrow', box); if (on && row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
        box.addEventListener('click', function (e) {
          var b = e.target.closest('[data-sid]'); if (!b || b.dataset.sid === id) return;
          if (b.classList.contains('soon')) soonPopup(b.dataset.sid); else go('/detail/' + b.dataset.sid);
        });
      }).catch(function () { if (box) box.remove(); });
    }
    sec.addEventListener('click', function (e) {
      var g = e.target.closest('[data-gi]'), ep = e.target.closest('[data-ep]');
      if (g && +g.dataset.gi !== gi) { gi = +g.dataset.gi; drawEps(true); }
      else if (ep) { var i = +ep.dataset.ep; openPlayer(d, i, prog && i === cur ? prog.positionMs : 0); }
    });
    ready(); onScroll();
  }


  // ------------------------------------------------------------ 我的
  // 资料行（无卡片）+ 页签（观看历史 / 收藏 / 追更）同页切换，记录可直接删除
  function histCard(c, i, del) {   // 历史卡：海报 + 进度条 + 看到第几集，点击直接续播
    var pr = c.episodeCount ? Math.min(1, ((c.episodeIndex || 0) + (c.positionMs > 0 ? 0.5 : 0)) / c.episodeCount) : 0;
    return '<button class="card rise" style="--i:' + Math.min(i, 17) + '" data-cw="' + c.seriesId + '"><div class="poster">' + LV.img(c.cover, c.title, 360) +
      '<div class="cwpb"><i style="width:' + pr * 100 + '%"></i></div>' + (del ? '<span class="x" data-x="history" data-t="' + esc(c.title) + '" title="删除记录">' + ic('close') + '</span>' : '') + '</div>' +
      '<div class="t">' + esc(c.title) + '</div><div class="s">' + (isCompletedItem(c) ? ('已看完' + (c.episodeCount ? ' · 共 ' + c.episodeCount + ' 集' : '')) : ('看到第 ' + ((c.episodeIndex || 0) + 1) + ' 集' + (c.episodeCount ? ' · 共 ' + c.episodeCount + ' 集' : ''))) + '</div></button>';
  }
  function rsvWhen(c) {   // 待上线：有预计时间就写时间，没有就只写「待上线」
    if (c.online) return '已上线';
    if (c.publishText) return c.publishText;
    if (c.time) return LV.day(c.time) + ' 上线';
    return '待上线';
  }
  function rsvCard(c, i) {
    var h = card({ id: c.seriesId, title: c.title, cover: c.cover, episodes: c.online ? c.episodeCount : 0 }, { i: i, nobadge: true });
    if (!c.online) h = h.replace('data-id="', 'data-soon="');
    return '<div class="rsv' + (c.online ? ' on' : ' soon') + '">' + h +
      '<span class="soon-tag' + (c.online ? ' live' : '') + '">' + esc(rsvWhen(c)) + '</span></div>';
  }
  function favCard(c, i, del) { var x = card({ id: c.seriesId, title: c.title, cover: c.cover, episodes: c.episodeCount }, { i: i, sub: '', x: del ? 'fav' : '' }); return del ? x.replace('data-x="fav"', 'data-x="fav" data-t="' + esc(c.title) + '"') : x; }
  function mine(kind) {
    var META = {
      fav: { title: '我的收藏', icon: 'heart', emptyTitle: '还没有收藏短剧', emptySub: '在详情页或刷剧时点击收藏，喜欢的剧会出现在这里' },
      history: { title: '观看历史', icon: 'clock', emptyTitle: '还没有观看记录', emptySub: '观看任意剧集后，进度会自动保存在这里' },
      reserve: { title: '追更清单', icon: 'bell', emptyTitle: '还没有追更作品', emptySub: '待上线作品可在详情或推荐中加入本地追更' }
    };
    var cur = META[kind] ? kind : 'history', meta = META[cur];
    title(meta.title);
    var data = {}, err = {}, limited = {}, uncertain = {}, inf = null;
    function descText() {
      if (cur === 'history') return '观看记录与播放进度保存在本机，点击卡片即可断点续播';
      if (cur === 'fav') return '本机收藏列表，不需要账号或云端同步';
      return '本地追更列表；应用运行期间会检查是否有新剧集';
    }
    function headActions() {
      var h = '';
      if (cur === 'history') {
        var doneCnt = (data.history || []).filter(isCompletedItem).length;
        if (doneCnt > 0) h += '<button class="btn" type="button" data-clear-done-hist>' + ic('check') + '清空已看完 (' + doneCnt + ')</button>';
        if (data.history && data.history.length) h += '<button class="btn" type="button" data-clear-all-hist>' + ic('trash') + '清空记录</button>';
        h += '<button class="btn" type="button" data-mine-refresh>' + ic('refresh') + '刷新</button>';
      } else {
        h += '<button class="btn" type="button" data-mine-refresh>' + ic('refresh') + '刷新</button>';
      }
      return h;
    }
    var root = mount('<div class="minep">' +
      '<header class="mine-head" data-kind="' + cur + '">' +
        '<div class="mine-hl"><span class="mine-ico">' + ic(meta.icon) + '</span>' +
        '<div class="mine-meta"><div class="mine-title-row"><h1>' + meta.title + '</h1><span class="mine-cnt" data-cnt>—</span></div>' +
        '<p class="mine-desc">' + descText() + '</p></div></div>' +
        '<div class="mine-acts" data-macts>' + headActions() + '</div>' +
      '</header>' +
      '<div id="mc"><div class="grid">' + gridSk(2) + '</div></div></div>');

    function drawHeadState() {
      var cntEl = $('[data-cnt]', root), actsEl = $('[data-macts]', root), list = data[cur];
      if (cntEl) {
        cntEl.textContent = (err[cur] || uncertain[cur] || !list) ? '—'
          : (list.length + (limited[cur] ? '+' : '') + ' 部');
      }
      if (actsEl) actsEl.innerHTML = headActions();
    }
    function cardOf(k) { return k === 'history' ? function (c, i) { return histCard(c, i, true); } : k === 'fav' ? function (c, i) { return favCard(c, i, true); } : rsvCard; }
    function draw() {
      if (inf) { inf.stop(); inf = null; }
      var mc = $('#mc', root), list = data[cur];
      drawHeadState();

      if (err[cur]) { mc.innerHTML = failed(err[cur]); return; }
      if (!list) { mc.innerHTML = '<div class="grid">' + gridSk(2) + '</div>'; return; }
      if (!list.length) { mc.innerHTML = empty(meta.icon, meta.emptyTitle, meta.emptySub, '<a class="btn" href="/">去首页看看</a>'); return; }
      mc.innerHTML = '<div class="grid" id="mg"></div><div class="sentinel" id="msent"></div>';
      var g = $('#mg', mc), at = 0, render = cardOf(cur), k = cur;
      function more() { var part = list.slice(at, at + 36); at += part.length; g.insertAdjacentHTML('beforeend', part.map(function (c, i) { return render(c, i); }).join('')); return at < list.length; }
      if (more()) { inf = LV.infinite($('#msent', mc), async function () { return cur === k && more(); }, { host: g, skel: function () { return ''; } }); cleanups.push(inf.stop); }
      ready();
    }
    function load(k, url, pick) {
      return api(url).then(function (r) {
        var list = pick(r) || []; data[k] = list; err[k] = null; limited[k] = k === 'history' ? list.length >= 300 : k === 'reserve' ? !!r.limited : false;
        uncertain[k] = k === 'reserve' && !!r.partial;
        if (k === 'history') { ++historyRequest; hist = mergeRecentHistory(list); historyLoaded = true; data[k] = hist; }
        if (k === 'fav') { favIds.clear(); list.forEach(function (c) { setFavCache(c.seriesId || c.id, true); }); favIdsLoaded = true; }
        remember(list.map(function (c) { return { id: c.seriesId, title: c.title, cover: c.cover, episodes: c.episodeCount }; }));
      }, function (e) { err[k] = e.message; }).then(function () { if (!root.isConnected) return; drawHeadState(); if (cur === k) draw(); });
    }
    function reloadCur() {
      if (cur === 'history') load('history', '/api/history?fresh=1', function (r) { return r && r.items; });
      else if (cur === 'fav') load('fav', '/api/favorites', function (r) { return r.items; });
      else if (cur === 'reserve') load('reserve', '/api/reservations', function (r) { return r.items || (r.upcoming || []).concat(r.online || []); });
      else draw();
    }
    reloadCur();
    if (cur === 'reserve') {
      function checkFollowups() {
        if (!root.isConnected || document.visibilityState === 'hidden') return;
        api('/api/reservations/check').then(function (r) {
          var count = r && Number(r.count) || 0;
          if (count > 0) {
            LV.toast('发现 ' + count + ' 部追更作品有新集上线');
            data.reserve = null; err.reserve = null; reloadCur();
          }
        }).catch(function () {});
      }
      // Open the follow-up page with an immediate check, then recheck while it stays active.
      checkFollowups();
      var followCheckTimer = window.setInterval(checkFollowups, 30 * 60 * 1000);
      cleanups.push(function () { window.clearInterval(followCheckTimer); });
    }

    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-mine-refresh]')) {
        data[cur] = null; err[cur] = null; draw(); reloadCur();
      } else if (e.target.closest('[data-clear-done-hist]')) {
        var doneList = (data.history || []).filter(isCompletedItem);
        if (!doneList.length) return;
        confirmBox('清空已看完的剧？', '将删除 ' + doneList.length + ' 部已看完的观看记录，未看完的剧会保留。', '清空已看完', true).then(function (ok) {
          if (!ok) return;
          var doneIds = new Set(doneList.map(function (c) { markHistoryDeleted(c.seriesId); return c.seriesId; }));
          hist = hist.filter(function (c) { return !doneIds.has(c.seriesId); });
          data.history = (data.history || []).filter(function (c) { return !doneIds.has(c.seriesId); });
          saveCachedHist();
          window.dispatchEvent(new CustomEvent('lv:history', { detail: hist }));
          draw();
          Promise.all(doneList.map(function (c) { return api('/api/history/delete', { body: { id: c.seriesId } }).catch(function () {}); })).then(function () {
            LV.toast('已清空 ' + doneList.length + ' 部已看完记录');
          });
        });
      } else if (e.target.closest('[data-clear-all-hist]')) {
        var list = data.history || [];
        if (!list.length) return;
        confirmBox('清空观看历史？', '将删除全部 ' + list.length + ' 条观看记录，此操作无法撤销。', '清空记录', true).then(function (ok) {
          if (!ok) return;
          list.forEach(function (c) { markHistoryDeleted(c.seriesId); });
          hist = []; data.history = []; recentPlayback.clear(); saveCachedHist();
          window.dispatchEvent(new CustomEvent('lv:history', { detail: hist }));
          draw();
          Promise.all(list.map(function (c) { return api('/api/history/delete', { body: { id: c.seriesId } }).catch(function () {}); })).then(function () {
            LV.toast('观看历史已清空');
          });
        });
      }
    });

    function patchHistoryGrid(list) {
      var g = $('#mg', root);
      if (!g || !list || !list.length) return false;
      var render = cardOf('history');
      var existing = new Map();
      $$(':scope > [data-cw]', g).forEach(function (node) { existing.set(node.dataset.cw, node); });
      if (!existing.size) return false;
      var shownCount = Math.max(existing.size, Math.min(36, list.length));
      var slice = list.slice(0, shownCount);
      var keep = new Set();
      var ordered = slice.map(function (c, i) {
        keep.add(c.seriesId);
        var pr = c.episodeCount ? Math.min(1, (c.episodeIndex + (c.positionMs > 0 ? 0.5 : 0)) / c.episodeCount) : 0;
        var subText = isCompletedItem(c) ? ('已看完' + (c.episodeCount ? ' · 共 ' + c.episodeCount + ' 集' : '')) : ('看到第 ' + ((c.episodeIndex || 0) + 1) + ' 集' + (c.episodeCount ? ' · 共 ' + c.episodeCount + ' 集' : ''));
        var node = existing.get(c.seriesId);
        if (node) {
          var bar = $('.cwpb i', node); if (bar) bar.style.width = (pr * 100) + '%';
          var t = $('.t', node); if (t && c.title && t.textContent !== c.title) t.textContent = c.title;
          var s = $('.s', node); if (s && s.textContent !== subText) s.textContent = subText;
          return node;
        }
        var tmp = document.createElement('div');
        tmp.innerHTML = render(c, i);
        node = tmp.firstElementChild;
        if (node) node.classList.add('cw-new');
        return node;
      }).filter(Boolean);
      existing.forEach(function (node, id) { if (!keep.has(id)) node.remove(); });
      ordered.forEach(function (node, idx) {
        var curNode = g.children[idx];
        if (curNode !== node) g.insertBefore(node, curNode || null);
      });
      return true;
    }
    function syncHistory(e) {
      if (!root.isConnected) return;
      data.history = e.detail && e.detail.seriesId ? mergeRecentHistory([e.detail].concat(data.history || [])) : (e.detail || hist);
      limited.history = data.history.length >= 300; err.history = null; drawHeadState();
      if (cur === 'history' && !patchHistoryGrid(data.history)) draw();
    }
    function libraryChanged(e) {
      if (!root.isConnected) return;
      if (e.detail === 'fav' && cur === 'fav') load('fav', '/api/favorites', function (r) { return r.items; });
      if (e.detail === 'reserve' && cur === 'reserve') load('reserve', '/api/reservations', function (r) { return (r.upcoming || []).concat(r.online || []); });
    }
    window.addEventListener('lv:history', syncHistory); window.addEventListener('lv:progress', syncHistory); window.addEventListener('lv:library-changed', libraryChanged);
    mineRemoved = function (id, isHist) {
      var k = isHist ? 'history' : 'fav'; if (!data[k]) return;
      data[k] = data[k].filter(function (c) { return c.seriesId !== id; }); drawHeadState();
      if (cur === k && !data[k].length) draw();
    };
    cleanups.push(function () { mineRemoved = null; window.removeEventListener('lv:history', syncHistory); window.removeEventListener('lv:progress', syncHistory); window.removeEventListener('lv:library-changed', libraryChanged); });
  }
  var mineRemoved = null;
  async function removeItem(x) {
    var c = x.closest('[data-id],[data-cw]'), id = c.dataset.id || c.dataset.cw, isHist = x.dataset.x === 'history', t = x.dataset.t || '';
    // 删除记录 / 取消收藏都要二次确认（和取消追更一样）
    var ok = await confirmBox(isHist ? '删除这条观看记录？' : '取消收藏？', (t ? '《' + t + '》' : '') + (isHist ? (!LV.loggedIn ? '将从本地观看历史中删除。' : '将从本机观看历史中删除。') : '将从本机收藏中移除。'), isHist ? '删除' : '取消收藏', true);
    if (!ok) return;
    try {
      if (isHist) await api('/api/history/delete', { body: { id: id } }); else { await api('/api/favorite', { body: { id: id, add: false } }); setFavCache(id, false); }
      c.style.transition = 'transform .45s var(--ease),opacity .3s'; c.style.transform = 'scale(.85)'; c.style.opacity = 0;
      setTimeout(function () { var row = c.parentNode; c.remove(); if (row && row.classList.contains('row')) arrState(row); }, 360);
      if (isHist) {
        markHistoryDeleted(id);
        hist = hist.filter(function (h) { return h.seriesId !== id; });
        saveCachedHist();
        window.dispatchEvent(new CustomEvent('lv:history', { detail: hist }));
      }
      if (mineRemoved) setTimeout(function () { if (mineRemoved) mineRemoved(id, isHist); }, 380);
      LV.toast(isHist ? '已删除' : '已取消收藏');
    } catch (e) { LV.toast(e.message); }
  }

  // ------------------------------------------------------------ 下载管理（桌面高级能力）
  function fmtBytes(n) {
    n = +n || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  function openDownloadDialog(d) {
    var w = document.createElement('div'); w.className = 'cfm';
    var selected = Object.create(null);
    d.episodes.forEach(function (ep) { selected[ep.vid] = true; });
    var total = d.episodes.length;
    w.innerHTML = '<div class="cfm-card dl-dlg-card"><h3>批量下载 · ' + esc(d.title) + '</h3>' +
      '<p>多线程断点续传，加密剧集自动解密保存至本地</p>' +
      '<div class="dl-dlg-bar"><div class="dl-acts"><button type="button" class="btn sm" data-sel="all">全选</button><button type="button" class="btn sm" data-sel="none">全不选</button></div><span class="dl-dlg-cnt"></span></div>' +
      '<div class="dl-ep-grid">' + d.episodes.map(function (ep) {
        return '<button type="button" data-dlvid="' + esc(ep.vid) + '" class="on">第' + ep.index + '集</button>';
      }).join('') + '</div>' +
      '<div class="cfm-acts"><button type="button" class="btn" data-c="0">取消</button><button type="button" class="btn primary" data-c="1"></button></div></div>';
    var cntEl = $('.dl-dlg-cnt', w), goBtn = $('[data-c="1"]', w), epBtns = $$('[data-dlvid]', w);
    var cnt = total;
    function syncCounts() {
      if (cntEl) cntEl.textContent = '已选 ' + cnt + ' / ' + total + ' 集';
      if (goBtn) goBtn.textContent = '开始下载 (' + cnt + ')';
    }
    syncCounts();
    (document.fullscreenElement || document.body).appendChild(w);
    requestAnimationFrame(function () { w.classList.add('on'); });
    function close() { w.classList.remove('on'); setTimeout(function () { w.remove(); }, 200); }
    w.addEventListener('click', function (e) {
      if (e.target === w || e.target.closest('[data-c="0"]')) return close();
      var sb = e.target.closest('[data-sel]');
      if (sb) {
        var allOn = sb.dataset.sel === 'all';
        epBtns.forEach(function (btn) {
          selected[btn.dataset.dlvid] = allOn;
          btn.classList.toggle('on', allOn);
        });
        cnt = allOn ? total : 0;
        syncCounts();
        return;
      }
      var eb = e.target.closest('[data-dlvid]');
      if (eb) {
        var vid = eb.dataset.dlvid;
        var next = !selected[vid];
        selected[vid] = next;
        eb.classList.toggle('on', next);
        cnt += next ? 1 : -1;
        syncCounts();
        return;
      }
      if (e.target.closest('[data-c="1"]')) {
        var items = d.episodes.filter(function (ep) { return selected[ep.vid]; }).map(function (ep) {
          return { seriesId: d.id, seriesTitle: d.title, cover: d.cover, vid: ep.vid, episodeIndex: ep.index, episodeTitle: ep.title, definition: LV.get('quality') };
        });
        if (!items.length) return LV.toast('请至少选择一集');
        api('/api/download/add-batch', { body: { items: items } }).then(function (r) {
          close();
          LV.toast('已加入 ' + (r.count || items.length) + ' 个下载任务');
        }, function (er) { LV.toast(er.message); });
      }
    });
  }

  function downloadsPage() {
    title('下载管理');
    var root = mount('<div class="dlp">' +
      '<header class="dl-head">' +
        '<div class="dl-hl">' +
        '<div class="dl-hmeta"><div class="dl-title-row"><h1>下载管理</h1><span class="dl-stats" id="dl-stats"></span></div>' +
        '<p class="dl-desc">进行中 <b data-dlm="active">0</b> · 已完成 <b data-dlm="done">0</b> · 速率 <b data-dlm="speed">空闲</b></p></div></div>' +
        '<div class="dl-acts"><button class="btn sm" type="button" data-dlopenroot title="打开本地下载文件夹">' + ic('folder') + '<span>下载目录</span></button></div>' +
      '</header>' +
      '<div class="dl-bar">' +
        '<div class="dl-tabs" role="tablist"><button type="button" class="on" data-dltab="active">正在下载 (0)</button><button type="button" data-dltab="done">已完成 (0)</button></div>' +
        '<div class="dl-acts">' +
          '<button class="btn sm primary" type="button" data-dlact="resume_all">全部开始</button>' +
          '<button class="btn sm" type="button" data-dlact="pause_all">全部暂停</button>' +
          '<button class="btn sm" type="button" data-dlact="clear_completed">清理已完成</button>' +
          '<button class="btn sm danger" type="button" data-dldel-sel hidden>删除已选 (0)</button>' +
        '</div>' +
      '</div>' +
      '<div class="dl-list" id="dl-list"></div></div>');
    var listEl = $('#dl-list', root), statsEl = $('#dl-stats', root), alive = true, timer = 0;
    var mActive = $('[data-dlm="active"]', root), mDone = $('[data-dlm="done"]', root), mSpeed = $('[data-dlm="speed"]', root);
    var curTab = 'active', userPickedTab = false, expanded = Object.create(null), selected = Object.create(null);
    var lastItems = [];
    var STATUS_TXT = { queued: '排队中', downloading: '下载中', paused: '已暂停', completed: '已完成', failed: '失败', canceled: '已取消' };

    function groupItems(items, onlyDone) {
      var groups = [], bySid = Object.create(null);
      items.forEach(function (t) {
        var isDone = t.status === 'completed';
        if (onlyDone ? !isDone : isDone) return;
        var sid = t.seriesId || t.id;
        var g = bySid[sid];
        if (!g) {
          g = { seriesId: sid, title: t.seriesTitle || sid, cover: t.cover || '', items: [], doneCount: 0, activeCount: 0, totalBytes: 0, downloadedBytes: 0, speed: 0 };
          bySid[sid] = g;
          groups.push(g);
        }
        g.items.push(t);
        if (isDone) g.doneCount++;
        if (t.status === 'downloading' || t.status === 'queued') g.activeCount++;
        g.totalBytes += (+t.totalBytes || 0);
        g.downloadedBytes += (+t.downloadedBytes || 0);
        if (t.status === 'downloading') g.speed += (+t.speedBytesPerSec || 0);
      });
      groups.forEach(function (g) { g.items.sort(function (a, b) { return (+a.episodeIndex || 0) - (+b.episodeIndex || 0); }); });
      return groups;
    }

    function syncToolbar(items) {
      var activeN = 0, doneN = 0, totalSpeed = 0;
      var valid = Object.create(null);
      items.forEach(function (t) {
        valid[t.id] = 1;
        if (t.status === 'completed') doneN++; else activeN++;
        if (t.status === 'downloading') totalSpeed += (+t.speedBytesPerSec || 0);
      });
      Object.keys(selected).forEach(function (k) { if (!valid[k]) delete selected[k]; });
      var tbA = $('[data-dltab="active"]', root), tbD = $('[data-dltab="done"]', root);
      if (tbA) { tbA.textContent = '正在下载 (' + activeN + ')'; tbA.classList.toggle('on', curTab === 'active'); }
      if (tbD) { tbD.textContent = '已完成 (' + doneN + ')'; tbD.classList.toggle('on', curTab === 'done'); }
      if (statsEl) statsEl.textContent = totalSpeed > 0 ? ('总速度 ' + fmtBytes(totalSpeed) + '/s') : '';
      if (mActive) mActive.textContent = activeN;
      if (mDone) mDone.textContent = doneN;
      if (mSpeed) mSpeed.textContent = totalSpeed > 0 ? (fmtBytes(totalSpeed) + '/s') : '空闲';
      var selCount = Object.keys(selected).filter(function (k) { return selected[k]; }).length;
      var delSelBtn = $('[data-dldel-sel]', root);
      if (delSelBtn) {
        delSelBtn.hidden = selCount === 0;
        delSelBtn.textContent = '删除已选 (' + selCount + ')';
      }
    }

    function patchEpRow(epNode, t, g) {
      var epPct = t.totalBytes > 0 ? Math.min(100, Math.round(t.downloadedBytes * 100 / t.totalBytes)) : (t.status === 'completed' ? 100 : 0);
      var epSub = (STATUS_TXT[t.status] || t.status) + ' · ' + fmtBytes(t.downloadedBytes) + (t.totalBytes ? ' / ' + fmtBytes(t.totalBytes) : '') + (t.status === 'downloading' && t.speedBytesPerSec ? ' · ' + fmtBytes(t.speedBytesPerSec) + '/s' : '') + (t.error ? ' · ' + t.error : '');
      var epBtns = (t.status === 'completed'
          ? '<button class="btn sm icon-only primary" data-dlplay="' + esc(t.seriesId || g.seriesId) + '" data-dlep="' + Math.max(0, (+t.episodeIndex || 1) - 1) + '" title="离线播放" aria-label="离线播放">' + ic('play2') + '</button>'
          : ((t.status === 'downloading' || t.status === 'queued')
              ? '<button class="btn sm icon-only" data-dltask="pause" data-dlid="' + esc(t.id) + '" title="暂停下载" aria-label="暂停下载">' + ic('pause') + '</button>'
              : '<button class="btn sm icon-only primary" data-dltask="resume" data-dlid="' + esc(t.id) + '" title="继续下载" aria-label="继续下载">' + ic('play2') + '</button>')) +
        '<button class="btn sm icon-only soft-danger" data-dltask="delete" data-dlid="' + esc(t.id) + '" title="删除任务" aria-label="删除任务">' + ic('trash') + '</button>';
      var chk = $('[data-dlchk]', epNode);
      if (chk) chk.checked = !!selected[t.id];
      var bEl = $('.dl-info b', epNode), targetTitle = '第 ' + t.episodeIndex + ' 集（' + (t.definition || '1080p') + '）';
      if (bEl && bEl.textContent !== targetTitle) bEl.textContent = targetTitle;
      var sEl = $('.dl-info small', epNode);
      if (sEl && sEl.textContent !== epSub) sEl.textContent = epSub;
      var barEl = $('.dl-prog i', epNode), wStr = epPct + '%';
      if (barEl && barEl.style.width !== wStr) barEl.style.width = wStr;
      var btnsEl = $('.dl-btns', epNode);
      if (btnsEl && btnsEl.dataset.sig !== epBtns) { btnsEl.dataset.sig = epBtns; btnsEl.innerHTML = epBtns; }
    }

    function buildGroupNode(g) {
      var wrap = document.createElement('div');
      wrap.className = 'dl-group';
      wrap.dataset.dlgroup = g.seriesId;
      wrap.dataset.dlcover = g.cover || '';
      wrap.innerHTML = '<div class="dl-ghead" data-dlexpand="' + esc(g.seriesId) + '">' +
        '<div class="dl-cov poster">' + (g.cover ? LV.img(g.cover, g.title, 160, true) : '') + '</div>' +
        '<div class="dl-info"><div class="dl-gtitle"><b></b><span class="dl-tag"></span><span class="dl-gpct"></span></div>' +
        '<small></small></div>' +
        '<div class="dl-btns"></div></div>';
      return wrap;
    }

    function patchGroupNode(node, g) {
      var open = !!expanded[g.seriesId];
      var pct = g.totalBytes > 0 ? Math.min(100, Math.round(g.downloadedBytes * 100 / g.totalBytes)) : (g.doneCount === g.items.length ? 100 : 0);
      var hasCompleted = g.doneCount > 0;
      var hasPauseable = g.activeCount > 0;
      var hasResumable = g.items.some(function (t) { return t.status === 'paused' || t.status === 'failed' || t.status === 'canceled'; });
      var sub = '共 ' + g.items.length + ' 集 · ' + (curTab === 'done' ? '已全部解密保存' : ('已完成 ' + g.doneCount + ' 集')) +
        (g.totalBytes ? ' · ' + fmtBytes(g.downloadedBytes) + ' / ' + fmtBytes(g.totalBytes) : (g.downloadedBytes ? ' · ' + fmtBytes(g.downloadedBytes) : '')) +
        (g.speed > 0 ? ' · ' + fmtBytes(g.speed) + '/s' : '');
      var openTargetId = (g.items.find(function (x) { return x.status === 'completed'; }) || g.items[0]).id;
      var primaryBtn = curTab === 'done' && hasCompleted
        ? '<button class="btn sm icon-only primary" data-dlplay="' + esc(g.seriesId) + '" data-dlep="' + Math.max(0, (g.items.find(function (x) { return x.status === 'completed'; }) || g.items[0]).episodeIndex - 1) + '" title="离线播放" aria-label="离线播放">' + ic('play2') + '</button>'
        : (hasPauseable
            ? '<button class="btn sm icon-only" data-dlgrp="pause" data-dlsid="' + esc(g.seriesId) + '" title="全部暂停" aria-label="全部暂停">' + ic('pause') + '</button>'
            : (hasResumable
                ? '<button class="btn sm icon-only primary" data-dlgrp="resume" data-dlsid="' + esc(g.seriesId) + '" title="继续下载" aria-label="继续下载">' + ic('play2') + '</button>'
                : (hasCompleted ? '<button class="btn sm icon-only primary" data-dlplay="' + esc(g.seriesId) + '" data-dlep="' + Math.max(0, (g.items.find(function (x) { return x.status === 'completed'; }) || g.items[0]).episodeIndex - 1) + '" title="离线播放" aria-label="离线播放">' + ic('play2') + '</button>' : '')));
      var gBtns = primaryBtn +
        '<button class="btn sm icon-only" data-dlopen="' + esc(openTargetId) + '" title="打开所在目录" aria-label="打开所在目录">' + ic('folder') + '</button>' +
        '<button class="btn sm icon-only soft-danger" data-dlgrp="delete" data-dlsid="' + esc(g.seriesId) + '" title="删除整剧缓存" aria-label="删除整剧缓存">' + ic('trash') + '</button>';

      if ((node.dataset.dlcover || '') !== (g.cover || '')) {
        node.dataset.dlcover = g.cover || '';
        var covEl = $('.dl-cov', node);
        if (covEl) covEl.innerHTML = g.cover ? LV.img(g.cover, g.title, 160, true) : '';
      }
      var titleEl = $('.dl-gtitle b', node);
      if (titleEl && titleEl.textContent !== g.title) titleEl.textContent = g.title;
      var tagEl = $('.dl-tag', node), tagTxt = open ? '收起分集' : ('共 ' + g.items.length + ' 集');
      if (tagEl) {
        tagEl.classList.toggle('done', curTab === 'done');
        if (tagEl.textContent !== tagTxt) tagEl.textContent = tagTxt;
      }
      var subEl = $('.dl-ghead > .dl-info > small', node);
      if (subEl && subEl.textContent !== sub) subEl.textContent = sub;
      var pctEl = $('.dl-gpct', node), pctTxt = pct + '%';
      if (pctEl && pctEl.textContent !== pctTxt) pctEl.textContent = pctTxt;
      var btnsEl = $('.dl-ghead > .dl-btns', node);
      if (btnsEl && btnsEl.dataset.sig !== gBtns) { btnsEl.dataset.sig = gBtns; btnsEl.innerHTML = gBtns; }

      var geps = $('.dl-geps', node);
      if (!open) {
        if (geps) geps.remove();
        return;
      }
      if (!geps) {
        geps = document.createElement('div');
        geps.className = 'dl-geps';
        node.appendChild(geps);
      }
      var existingEps = new Map();
      $$(':scope > .dl-ep[data-dlepid]', geps).forEach(function (epNode) { existingEps.set(epNode.dataset.dlepid, epNode); });
      var keepEps = new Set();
      var orderedEps = g.items.map(function (t) {
        keepEps.add(t.id);
        var epNode = existingEps.get(t.id);
        if (!epNode) {
          epNode = document.createElement('div');
          epNode.className = 'dl-ep';
          epNode.dataset.dlepid = t.id;
          epNode.innerHTML = '<input type="checkbox" data-dlchk="' + esc(t.id) + '" aria-label="选中">' +
            '<div class="dl-info"><b></b><small></small><div class="dl-prog"><i></i></div></div>' +
            '<div class="dl-btns"></div>';
        }
        patchEpRow(epNode, t, g);
        return epNode;
      });
      existingEps.forEach(function (epNode, id) { if (!keepEps.has(id)) epNode.remove(); });
      orderedEps.forEach(function (epNode, idx) {
        if (geps.children[idx] !== epNode) geps.insertBefore(epNode, geps.children[idx] || null);
      });
    }

    function render(items) {
      lastItems = items || [];
      if (!userPickedTab && curTab === 'active') {
        var hasAct = lastItems.some(function (t) { return t.status !== 'completed'; });
        var hasDn = lastItems.some(function (t) { return t.status === 'completed'; });
        if (!hasAct && hasDn) curTab = 'done';
      }
      syncToolbar(lastItems);
      var groups = groupItems(lastItems, curTab === 'done');
      if (!groups.length) {
        listEl.innerHTML = empty('download', curTab === 'done' ? '暂无已完成剧集' : '暂无进行中的下载任务', '可在剧集详情页点击「下载剧集」添加到离线队列', '<a class="btn" href="/">去首页逛逛</a>');
        return;
      }
      var existing = new Map();
      $$(':scope > .dl-group[data-dlgroup]', listEl).forEach(function (node) { existing.set(node.dataset.dlgroup, node); });
      if (!existing.size) listEl.innerHTML = '';
      var keep = new Set();
      var ordered = groups.map(function (g) {
        keep.add(g.seriesId);
        var node = existing.get(g.seriesId) || buildGroupNode(g);
        patchGroupNode(node, g);
        return node;
      });
      existing.forEach(function (node, sid) { if (!keep.has(sid)) node.remove(); });
      ordered.forEach(function (node, idx) {
        if (listEl.children[idx] !== node) listEl.insertBefore(node, listEl.children[idx] || null);
      });
    }

    async function refresh() {
      try {
        var r = await api('/api/download/list');
        if (!alive || !root.isConnected) return;
        render(r.items || []);
      } catch (e) { if (alive) listEl.innerHTML = failed(e.message); }
    }

    root.addEventListener('change', function (e) {
      var chk = e.target.closest('[data-dlchk]');
      if (chk) { selected[chk.dataset.dlchk] = !!chk.checked; syncToolbar(lastItems); }
    });
    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-dlchk]')) return;
      var tb = e.target.closest('[data-dltab]');
      if (tb) { userPickedTab = true; curTab = tb.dataset.dltab; render(lastItems); return; }
      var a = e.target.closest('[data-dlact]'), tk = e.target.closest('[data-dltask]'), op = e.target.closest('[data-dlopen]'), pl = e.target.closest('[data-dlplay]'), grp = e.target.closest('[data-dlgrp]');
      if (e.target.closest('[data-dlopenroot]')) { api('/api/download/open', { body: {} }).catch(function (er) { LV.toast(er.message); }); return; }
      if (e.target.closest('[data-dldel-sel]')) {
        var ids = Object.keys(selected).filter(function (k) { return selected[k]; });
        if (!ids.length) return;
        confirmBox('批量删除 (' + ids.length + ' 集)', '确定移除已选任务并删除对应本地视频及空目录吗？', '删除', true).then(function (ok) {
          if (!ok) return;
          api('/api/download/delete-batch', { body: { ids: ids, removeFile: true } }).then(function (res) { selected = Object.create(null); render((res && res.items) || []); LV.toast('已删除 ' + ids.length + ' 个任务'); }, function (er) { LV.toast(er.message); });
        });
        return;
      }
      if (pl) {
        var sid = pl.dataset.dlplay, epI = +pl.dataset.dlep || 0;
        api('/api/detail', { query: { id: sid, lite: '1' }, ttl: TTL }).then(function (res) {
          if (res && res.detail && res.detail.episodes && res.detail.episodes.length) { res.detail.favorite = !!res.favorite; openPlayer(res.detail, Math.min(epI, res.detail.episodes.length - 1), 0, false); }
        }, function (er) { LV.toast(er.message); });
        return;
      }
      if (grp) {
        var gAct = grp.dataset.dlgrp, gSid = grp.dataset.dlsid;
        var gItems = lastItems.filter(function (t) { return (t.seriesId || t.id) === gSid && (curTab === 'done' ? t.status === 'completed' : t.status !== 'completed'); });
        if (gAct === 'delete') {
          confirmBox('删除整剧缓存', '确定移除该剧下的 ' + gItems.length + ' 个任务并清空本地目录吗？', '删除', true).then(function (ok) {
            if (!ok) return;
            api('/api/download/delete-batch', { body: { ids: gItems.map(function (x) { return x.id; }), removeFile: true } }).then(function (res) { render((res && res.items) || []); LV.toast('已清空剧集下载'); }, function (er) { LV.toast(er.message); });
          });
        } else {
          Promise.all(gItems.map(function (x) { return api('/api/download/action', { body: { action: gAct, id: x.id } }); })).then(refresh, function (er) { LV.toast(er.message); });
        }
        return;
      }
      if (a) { api('/api/download/action', { body: { action: a.dataset.dlact } }).then(refresh, function (er) { LV.toast(er.message); }); return; }
      if (tk) { api('/api/download/action', { body: { action: tk.dataset.dltask, id: tk.dataset.dlid, removeFile: tk.dataset.dltask === 'delete' } }).then(refresh, function (er) { LV.toast(er.message); }); return; }
      if (op) { api('/api/download/open', { body: { id: op.dataset.dlopen } }).catch(function (er) { LV.toast(er.message); }); return; }
      var ex = e.target.closest('[data-dlexpand]');
      if (ex && !e.target.closest('.dl-btns')) { expanded[ex.dataset.dlexpand] = !expanded[ex.dataset.dlexpand]; render(lastItems); }
    });
    refresh();
    timer = setInterval(function () { if (alive && root.isConnected && !document.hidden) refresh(); }, 1500);
    cleanups.push(function () { alive = false; clearInterval(timer); });
  }

  // ------------------------------------------------------------ 设置
  function settings() {
    title('设置');
    var GROUPS = [['acct', '本地数据', 'database'], ['play', '播放', 'play2']];
    if (LV.caps.download) GROUPS.push(['dl', '下载', 'download']);
    if (LV.caps.desktop && LV.caps.coreUpdate) GROUPS.push(['core', '更新', 'refresh']);
    GROUPS.push(['dm', '弹幕', 'danmaku'], ['look', '外观', 'auto'], ['diag', '设备诊断', 'sliders'], ['keys', '快捷键', 'sliders'], ['about', '关于', 'film']);
    function row(t, s, right) { return '<div class="srow"><div class="sl"><b>' + t + '</b>' + (s ? '<small>' + s + '</small>' : '') + '</div>' + (right || '') + '</div>'; }
    function sw(k, t, s) { return row(t, s, '<button class="sw' + (LV.get(k) ? ' on' : '') + '" data-sw="' + k + '" role="switch" aria-checked="' + !!LV.get(k) + '" aria-label="' + t + '"></button>'); }
    function pickWrap(k, t, s, opts, badge) {
      return '<div class="srow sr-block"><div class="sr-head"><div class="sl"><b>' + t + '</b>' + (s ? '<small class="sr-sub" title="' + esc(s) + '">' + esc(s) + '</small>' : '') + '</div>' + (badge ? '<span class="sr-badge">' + esc(badge) + '</span>' : '') + '</div>' +
        seg(opts.map(function (o) { return [String(o[0]), o[1]]; }), String(LV.get(k)), 'data-pk-' + k).replace('class="seg"', 'class="seg seg-wrap"') + '</div>';
    }
    function pick(k, t, s, opts) { return row(t, s, seg(opts.map(function (o) { return [String(o[0]), o[1]]; }), String(LV.get(k)), 'data-pk-' + k)); }
    function rg(k, t, mn, mx, st, fmt) { return row(t, '', '<div class="rg"><input type="range" min="' + mn + '" max="' + mx + '" step="' + st + '" value="' + LV.get(k) + '" data-rg="' + k + '" aria-label="' + t + '"><em data-rv="' + k + '">' + fmt(LV.get(k)) + '</em></div>'); }
    var pct = function (v) { return Math.round(v * 100) + '%'; }, mul = function (v) { return (+v).toFixed(1) + 'x'; };
    var coreStatus = null, appUpdate = null, dlSettings = null, diagState = null, diagBusy = false, activeFlt = 'all';
    function fmtMb(bytes) { return bytes != null && isFinite(bytes) ? (bytes / 1048576).toFixed(bytes >= 104857600 ? 0 : 1) + ' MB' : '—'; }
    function kvRow(k, v) { return '<div class="diag-kv"><span>' + esc(k) + '</span><b>' + esc(v == null || v === '' ? '—' : String(v)) + '</b></div>'; }
    function measureFrameRate() {
      return new Promise(function (resolve) {
        if (typeof requestAnimationFrame !== 'function') return resolve({ fps: 0, frameMs: 0 });
        var frames = 0, t0 = performance.now();
        function step(now) {
          frames++;
          var dt = now - t0;
          if (dt >= 420 || frames >= 60) {
            resolve({ fps: dt > 0 ? Math.round(frames * 1000 / dt) : 0, frameMs: frames > 0 ? +(dt / frames).toFixed(1) : 0 });
            return;
          }
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    }
    function probeGpuInfo() {
      try {
        var c = document.createElement('canvas');
        var gl = c.getContext('webgl2') || c.getContext('webgl');
        if (!gl) return { webgl: '不支持', renderer: '不可用' };
        var isWgl2 = (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext);
        var dbg = gl.getExtension('WEBGL_debug_renderer_info');
        var renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        return { webgl: isWgl2 ? 'WebGL2' : 'WebGL1', renderer: renderer || '未知 GPU' };
      } catch (e) { return { webgl: '异常', renderer: '—' }; }
    }
    function probeCodecs() {
      var v = document.createElement('video');
      if (!v || typeof v.canPlayType !== 'function') return {};
      var test = function (mime) { return !!v.canPlayType(mime); };
      return {
        h264: test('video/mp4; codecs="avc1.42E01E"'),
        hevc: test('video/mp4; codecs="hvc1.1.6.L93.B0"') || test('video/mp4; codecs="hev1.1.6.L93.B0"'),
        vp9: test('video/webm; codecs="vp9"'),
        av1: test('video/mp4; codecs="av01.0.05M.08"')
      };
    }
    async function runDiagnostics() {
      if (diagBusy) return;
      diagBusy = true;
      redraw('diag');
      var rttStart = performance.now();
      var coreDiag = null;
      try { coreDiag = await api('/api/diagnostics?probe=1', { ttl: 0 }); } catch (e) { coreDiag = { error: e && e.message ? e.message : '探测失败' }; }
      var apiRttMs = Math.round(performance.now() - rttStart);
      var fpsSample = await measureFrameRate();
      var caps = await LV.detectGpuCaps();
      var gpuInfo = Object.assign(probeGpuInfo(), {
        webgpu: caps.hasWebGPU ? (caps.fp16 ? 'WebGPU (FP16)' : 'WebGPU') : '不支持',
        tier: caps.tier,
        rtx: caps.isRtx,
        renderer: caps.renderer || probeGpuInfo().renderer
      });
      var codecs = probeCodecs();
      var storageEst = null;
      try { if (navigator.storage && navigator.storage.estimate) storageEst = await navigator.storage.estimate(); } catch (e) {}
      var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
      var pm = performance && performance.memory ? performance.memory : null;
      diagState = {
        ts: Date.now(),
        apiRttMs: apiRttMs,
        coreDiag: coreDiag,
        online: navigator.onLine !== false,
        connType: conn ? [conn.effectiveType, conn.downlink ? conn.downlink + ' Mbps' : '', conn.rtt ? conn.rtt + ' ms' : ''].filter(Boolean).join(' · ') : '—',
        jsHeapUsed: pm ? fmtMb(pm.usedJSHeapSize) : '—',
        jsHeapLimit: pm ? fmtMb(pm.jsHeapSizeLimit) : '—',
        deviceMem: navigator.deviceMemory ? navigator.deviceMemory + ' GB' : '—',
        storageQuota: storageEst && storageEst.quota ? fmtMb(storageEst.used || storageEst.usage) + ' / ' + fmtMb(storageEst.quota) : '—',
        cores: navigator.hardwareConcurrency || '—',
        fps: fpsSample.fps,
        frameMs: fpsSample.frameMs,
        screen: screen.width + 'x' + screen.height + ' @ ' + (window.devicePixelRatio || 1) + 'x',
        gpu: gpuInfo,
        codecs: codecs,
        playback: Object.assign({}, LV.diagPlayback || {})
      };
      diagBusy = false;
      redraw('diag');
    }
    function diagBody() {
      var st = diagState;
      var netOk = st && st.coreDiag && st.coreDiag.network ? !!st.coreDiag.network.upstreamOk : null;
      var head = '<div class="diag-head"><span class="diag-summary">' +
        (diagBusy ? '正在采集网络、内存、性能与播放指标…' : (st ? '上次检测：' + new Date(st.ts).toLocaleTimeString() : '准备就绪')) +
        '</span><div class="diag-acts"><button type="button" class="btn sm ghost" data-diag-run' + (diagBusy ? ' disabled' : '') + '>' + (diagBusy ? '诊断中…' : '重新诊断') + '</button>' +
        '<button type="button" class="btn sm ghost" data-diag-copy' + (!st ? ' disabled' : '') + '>复制诊断报告</button></div></div>';
      if (!st) return head + '<div class="diag-grid"><div class="diag-card"><h3>网络诊断</h3><small>正在检测…</small></div><div class="diag-card"><h3>内存与存储</h3><small>正在检测…</small></div><div class="diag-card"><h3>性能与图形</h3><small>正在检测…</small></div><div class="diag-card"><h3>播放诊断</h3><small>正在检测…</small></div></div>';
      var cd = st.coreDiag || {}, net = cd.network || {}, mem = cd.memory || {}, dl = cd.downloads || {}, pb = st.playback || {};
      var cStr = ['H264:' + (st.codecs.h264 ? '✓' : '✗'), 'HEVC:' + (st.codecs.hevc ? '✓' : '✗'), 'VP9:' + (st.codecs.vp9 ? '✓' : '✗'), 'AV1:' + (st.codecs.av1 ? '✓' : '✗')].join(' · ');
      var pbInfo = pb.def ? (pb.def + (pb.width ? ' (' + pb.width + 'x' + pb.height + ')' : '') + (pb.codec ? ' · ' + pb.codec : '')) : '暂无活动播放';
      var pbDrop = pb.totalFrames > 0 ? (pb.droppedFrames + ' / ' + pb.totalFrames + ' 帧') : '0 帧';
      return head + '<div class="diag-grid">' +
        '<div class="diag-card"><h3>网络诊断<span class="diag-tag' + (st.online && netOk !== false ? '' : ' bad') + '">' + (st.online ? (netOk === true ? '连接正常' : (netOk === false ? '上游异常' : '本地在线')) : '离线') + '</span></h3>' +
        kvRow('本地服务延迟', st.apiRttMs + ' ms') +
        kvRow('内容上游延迟', net.upstreamOk ? (net.upstreamMs + ' ms (HTTP ' + (net.upstreamStatus || 200) + ')') : (net.probed ? '超时或不可达' : '未探测')) +
        kvRow('更新服务延迟', net.updateOk ? (net.updateMs + ' ms') : (net.probed ? '不可达' : '未探测')) +
        kvRow('网络环境', (st.online ? '在线' : '离线') + (st.connType !== '—' ? ' · ' + st.connType : '')) +
        '</div>' +
        '<div class="diag-card"><h3>内存与存储</h3>' +
        kvRow('Core 物理内存', mem && mem.rssKb ? Math.round(mem.rssKb / 1024) + ' MB (虚拟 ' + Math.round((mem.vmSizeKb || mem.rssKb) / 1024) + ' MB)' : '非 Linux/未上报') +
        kvRow('前端 JS 堆', st.jsHeapUsed + (st.jsHeapLimit !== '—' ? ' / ' + st.jsHeapLimit : '')) +
        kvRow('设备内存 / 存储', st.deviceMem + ' · ' + st.storageQuota) +
        kvRow('离线下载任务', '总 ' + (dl.total || 0) + '（进行 ' + (dl.active || 0) + ' · 完成 ' + (dl.completed || 0) + '）') +
        '</div>' +
        '<div class="diag-card"><h3>性能与图形</h3>' +
        kvRow('UI 实时帧率', st.fps ? (st.fps + ' FPS (' + st.frameMs + ' ms)') : '—') +
        kvRow('GPU / 计算后端', st.gpu.webgpu + ' / ' + st.gpu.webgl + ' · ' + ({ high: '高性能独显', mid: '中端/核显', low: '基础兼容', software: '软件渲染' }[st.gpu.tier] || '未知')) +
        kvRow('GPU 型号', st.gpu.renderer + (st.gpu.rtx ? ' (RTX 硬件可用)' : '')) +
        kvRow('CPU 核心 / 分辨率', st.cores + ' 核 · ' + st.screen) +
        kvRow('Core 运行平台', ((cd.core && cd.core.target) || LV.caps.target || 'web') + ' · 运行 ' + ((cd.core && cd.core.uptimeSec) || 0) + 's') +
        '</div>' +
        '<div class="diag-card"><h3>播放诊断</h3>' +
        kvRow('硬解/编码支持', cStr) +
        kvRow('当前画质超分/补帧', (LV.get('superRes') || 'off') + ' / ' + (LV.get('frameInterp') || 'off')) +
        kvRow('最近播放源', pbInfo) +
        kvRow('丢帧 / 缓冲', pbDrop + ' · 缓冲 ' + (pb.bufferSec ? pb.bufferSec.toFixed(1) + 's' : '0s')) +
        '</div></div>';
    }
    function coreBody() {
      var mode = (coreStatus && coreStatus.mode) || 'default';
      var appVer = (appUpdate && appUpdate.currentVersion) || LV.caps.appVersion || '';
      var coreVer = (coreStatus && coreStatus.currentVersion) || LV.caps.coreVersion || '';
      var verLine = 'App ' + (appVer || '—') + ' · Core ' + (coreVer || '—') + (LV.caps.target ? ' · ' + LV.caps.target : '');
      var channelHtml = row('更新渠道', verLine,
        seg([['default', '官方默认'], ['custom', '自建渠道'], ['disabled', '关闭更新']], mode, 'data-coremode')) +
        (mode === 'custom' ? row('更新地址', '', '<input class="dl-in" id="core-custom-url" placeholder="https://your-host/update" value="' + esc((coreStatus && coreStatus.customUrl) || '') + '">') : '');
      var appHtml = '';
      if (appUpdate && appUpdate.hasUpdate) {
        var dlUrl = appUpdate.downloadUrl || appUpdate.releaseUrl || '';
        var canDirectInstall = !!(LV.caps.desktop && appUpdate.downloadUrl);
        appHtml = row('软件更新', '发现新版本 ' + esc(appUpdate.latestVersion),
          '<div class="upd-acts"><button class="btn sm ghost" data-appcheck>重新检查</button>' +
          (canDirectInstall
            ? '<button class="btn sm primary" data-appinstall>下载并安装</button>' +
              '<a class="btn sm ghost" href="' + esc(dlUrl) + '" target="_blank" rel="noopener">手动下载</a>'
            : (dlUrl ? '<a class="btn sm primary" href="' + esc(dlUrl) + '" target="_blank" rel="noopener">下载</a>' : '')) + '</div>');
      } else {
        var appSub = !appUpdate ? '当前 ' + esc(appVer || '—')
          : (appUpdate.disabled ? '已关闭自动更新' : '当前 ' + esc(appUpdate.currentVersion || appVer || '—'));
        appHtml = row('软件更新', appSub, '<div class="upd-acts"><button class="btn sm ghost" data-appcheck>检查更新</button></div>');
      }
      if (!coreStatus) return channelHtml + appHtml + row('Core 更新', '', '');
      var compSub = coreStatus.restartRequired
        ? '新版本 ' + esc(coreStatus.stagedVersion || coreStatus.latestVersion) + ' 已下载，重启后生效'
        : (coreStatus.lastError ? '<span style="color:var(--danger)">' + esc(coreStatus.lastError) + '</span>'
          : '当前 ' + esc(coreVer || '—'));
      return channelHtml + appHtml +
        row('Core 更新', compSub, '<div class="upd-acts"><button class="btn sm ghost" data-core="check">检查更新</button>' +
          ((coreStatus.restartRequired || coreStatus.stagedExists) ? '<button class="btn sm ghost" data-core="rollback">恢复默认</button>' : '') + '</div>');
    }
    function dlBody() {
      if (!dlSettings) return row('下载配置', '正在读取…', '');
      return row('保存目录', '', '<div class="dl-acts"><input class="dl-in" id="dl-dir" value="' + esc(dlSettings.downloadDir || '') + '"><button class="btn" data-dlopenroot>打开目录</button></div>') +
        row('按剧集自动分目录', '', '<button class="sw' + (dlSettings.createSeriesSubdir !== false ? ' on' : '') + '" id="dl-subdir" role="switch" aria-checked="' + (dlSettings.createSeriesSubdir !== false) + '"></button>') +
        row('同时下载数', '', '<input class="dl-in" style="width:90px" id="dl-conc" type="number" min="1" max="4" value="' + (dlSettings.maxConcurrent || 2) + '">') +
        row('单任务线程数', '', '<input class="dl-in" style="width:90px" id="dl-threads" type="number" min="1" max="8" value="' + (dlSettings.threadsPerTask || 4) + '">') +
        row('限速（KB/s）', '', '<div class="dl-acts"><input class="dl-in" style="width:110px" id="dl-limit" type="number" min="0" value="' + (dlSettings.speedLimitKbps || 0) + '"><button class="btn primary" data-dlsave>保存</button></div>');
    }
    var secFmt = function (v) { return (+v || 0) ? (+v) + '秒' : '关闭'; };
    function srOptionsForCaps(gc) {
      var list = [['off', '关闭']];
      if (!gc || gc.tier === 'software') return list;
      if (gc.hasWebGL2) {
        list.push(['cas', 'CAS 锐化'], ['fsr', 'FSR 超分'], ['anime4k', '锐化增强']);
      }
      return list;
    }
    function gpuTierBadge(gc) {
      if (!gc) return '检测中';
      return gc.hasWebGL2 ? 'WebGL2 就绪' : '兼容模式';
    }
    function gpuTierText(gc) {
      if (!gc) return '检测中…';
      var tMap = { high: '高性能', mid: '均衡', low: '兼容', software: '软件渲染（已限制重负载）' };
      return (gc.renderer || '未知 GPU') + ' · ' + (gc.hasWebGPU ? 'WebGPU' : (gc.hasWebGL2 ? 'WebGL2' : '无 GPU')) + ' · ' + (tMap[gc.tier] || '');
    }
    function groupBody(k) {
      var gc = LV.gpuCaps || {};
      var gpuSupported = !!LV.supportsGpuEnhancement();
      if (k === 'acct') return row('匿名模式', '无需账号；收藏、观看历史、播放进度与追更清单保存在当前设备', '<span class="tag">仅本机</span>');
      if (k === 'play') return pick('quality', '默认清晰度', '', [['360p', '360P'], ['540p', '540P'], ['720p', '720P'], ['1080p', '1080P']]) +
        (LV.caps.desktop && LV.caps.gpuShaders && gpuSupported ? sw('gpuAccel', '硬件解码', '') : '') +
        (gpuSupported
          ? pickWrap('superRes', 'GPU 画质增强', gpuTierText(gc), srOptionsForCaps(gc), gpuTierBadge(gc)) +
            pick('frameInterp', '帧率增强补帧', '', [['off', '关闭'], ['smooth', '开启']])
          : pickWrap('superRes', 'GPU 画质增强', gpuTierText(gc), [['off', '关闭']], '已保护降级')) +
        row('显示视频实时帧率', '在播放画面右上角显示实时解码与渲染帧率', '<button class="sw' + (isShowFps() ? ' on' : '') + '" data-sw="showFps" role="switch" aria-checked="' + isShowFps() + '" aria-label="显示视频实时帧率"></button>') +
        sw('autonext', '自动连播', '') + sw('loopOne', '单集循环', '') + sw('keepRate', '换集保持倍速', '');
      if (k === 'dl') return dlBody();
      if (k === 'core') return coreBody();
      if (k === 'dm') {
        return sw('danmaku', '显示弹幕', '') +
          pick('dmDensity', '弹幕密度', '', [['sparse', '少'], ['normal', '正常'], ['dense', '多'], ['unlimited', '不限']]) +
          pick('dmArea', '显示区域', '', [[0.25, '1/4 屏'], [0.5, '半屏'], [0.75, '3/4 屏'], [1, '全屏']]) +
          rg('dmOpacity', '不透明度', 0.2, 1, 0.05, pct) + rg('dmSpeed', '速度', 0.6, 1.8, 0.1, mul) + rg('dmSize', '字号', 0.7, 1.6, 0.1, pct) +
          sw('dmDedup', '弹幕去重', '短时间内相同内容的刷屏弹幕仅保留首条（仅前端去重）');
      }
      if (k === 'diag') return diagBody();
      if (k === 'look') return pick('theme', '主题', '', [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']]);
      if (k === 'keys') return '<div class="skeys">' + [['/', '搜索'], ['空格 / K', '播放 / 暂停'], ['← →', '后退 / 前进 10 秒'], ['↑ ↓', '上一集 / 下一集'], ['滚轮', '切换剧集'], ['F', '全屏'], ['M', '静音'], ['D', '弹幕开关'], ['T', '选集弹窗'], ['Esc', '关闭弹窗 / 退出播放']].map(function (x) { return '<div><span>' + x[1] + '</span><kbd>' + x[0] + '</kbd></div>'; }).join('') + '</div>';
      var appVer = LV.caps.appVersion || (appUpdate && appUpdate.currentVersion) || '';
      var verTxt = (appVer ? 'App ' + appVer + ' · ' : '') + (LV.caps.coreVersion ? ('Core ' + LV.caps.coreVersion + (LV.caps.target ? ' · ' + LV.caps.target : '')) : '简洁、轻量的短剧播放器');
      return row(brandName(), verTxt, '');
    }
    var root = mount('<div class="setp-v2">' +
      '<div class="page-top set-top"><h1 class="lt">设置</h1><p class="set-sub">播放偏好、弹幕外观、离线存储与系统选项</p></div>' +
      '<div class="set-list">' +
      (function () {
        var leftSet = { play: 1, dl: 1 }, rightSet = { acct: 1, dm: 1, core: 1, look: 1, about: 1 };
        function renderGrp(g) {
          return '<section class="sgrp' + ((g[0] === 'keys' || g[0] === 'diag') ? ' wide' : '') + '" id="s-' + g[0] + '" data-grp="' + g[0] + '">' +
            '<h2><span class="sgrp-ico">' + ic(g[2]) + '</span><span>' + g[1] + '</span></h2>' +
            '<div class="scard" data-g="' + g[0] + '">' + groupBody(g[0]) + '</div></section>';
        }
        var colL = GROUPS.filter(function (g) { return leftSet[g[0]]; }).map(renderGrp).join('');
        var colR = GROUPS.filter(function (g) { return rightSet[g[0]]; }).map(renderGrp).join('');
        var fullW = GROUPS.filter(function (g) { return !leftSet[g[0]] && !rightSet[g[0]]; }).map(renderGrp).join('');
        return '<div class="set-bento-col">' + colL + '</div><div class="set-bento-col">' + colR + '</div>' + fullW;
      })() +
      '</div></div>');
    function fill(r) { r.style.setProperty('--p', (r.value - r.min) / (r.max - r.min) * 100 + '%'); }
    $$('[data-rg]', root).forEach(fill); placeSeg(root);
    function redraw(k) { var c = $('[data-g="' + k + '"]', root); if (c) { c.innerHTML = groupBody(k); placeSeg(c); } }
    if (LV.caps.desktop && LV.caps.coreUpdate) api('/api/core/update').then(function (s) { coreStatus = s; redraw('core'); }).catch(function () {});
    if (LV.caps.download) api('/api/download/settings').then(function (s) { dlSettings = s; redraw('dl'); }).catch(function () {});
    LV.detectGpuCaps().then(function () { if (root.isConnected) redraw('play'); }).catch(function () {});
    runDiagnostics();
    root.addEventListener('click', function (e) {
      var flt = e.target.closest('[data-sflt]');
      var s = e.target.closest('[data-sw]'), pk = e.target.closest('.seg button'), cm = e.target.closest('[data-coremode]'), co = e.target.closest('[data-core]'), ac = e.target.closest('[data-appcheck]'), ai = e.target.closest('[data-appinstall]');
      if (flt) {
        activeFlt = flt.dataset.sflt;
        $$('.set-pill', root).forEach(function (b) { b.classList.toggle('on', b.dataset.sflt === activeFlt); });
        var listEl = $('.set-list', root);
        if (listEl) listEl.classList.toggle('single', activeFlt !== 'all');
        $$('.sgrp', root).forEach(function (sec) { sec.hidden = activeFlt !== 'all' && sec.dataset.grp !== activeFlt; });
        placeSeg(root);
      }
      else if (ac) {
        ac.disabled = true;
        api('/api/app/update/check', { query: { version: LV.caps.appVersion || '' } }).then(function (r) {
          appUpdate = r; redraw('core');
          LV.toast(r.disabled ? '当前已关闭自动更新' : (r.hasUpdate ? '发现新版客户端 ' + r.latestVersion : '当前客户端已是最新版本'));
        }).catch(function (er) { LV.toast(er.message); }).then(function () { ac.disabled = false; });
      }
      else if (ai) {
        if (!appUpdate || !appUpdate.downloadUrl) return;
        ai.disabled = true;
        var origLabel = ai.textContent;
        ai.textContent = '正在下载…';
        LV.toast('正在下载新版安装程序，请稍候…');
        api('/api/app/update/download', { body: { url: appUpdate.downloadUrl, assetName: appUpdate.assetName || '' } }).then(function (res) {
          if (!res || !res.path) throw new Error('安装包下载失败');
          ai.textContent = '立即安装';
          ai.disabled = false;
          var name = res.fileName || appUpdate.assetName || '新版安装程序';
          if (hasNativeIpc()) {
            confirmBox('安装新版客户端', '安装包（' + name + '）已下载完成。点击「立即安装」将自动关闭当前应用并启动安装程序。', '立即安装').then(function (ok) {
              if (!ok) return;
              try {
                window.ipc.postMessage(JSON.stringify({ type: 'installUpdate', path: res.path }));
              } catch (err) {
                LV.toast('启动安装程序失败，请手动运行：' + res.path);
              }
            });
          } else {
            LV.toast('安装包已下载至：' + res.path);
          }
        }).catch(function (er) {
          ai.disabled = false;
          ai.textContent = origLabel;
          LV.toast((er && er.message) || '下载安装程序失败');
        });
      }
      else if (cm) {
        var nextMode = cm.dataset.coremode;
        var customUrl = ($('#core-custom-url', root) || {}).value || (coreStatus && coreStatus.customUrl) || '';
        api('/api/core/update/channel', { body: { mode: nextMode, customUrl: customUrl } }).then(function (st) { coreStatus = st; redraw('core'); LV.toast('更新渠道已保存'); }, function (er) { LV.toast(er.message); });
      }
      else if (co) {
        var actName = co.dataset.core;
        if (actName === 'rollback') {
          api('/api/core/update/rollback', { body: {} }).then(function (st) { coreStatus = st; redraw('core'); LV.toast('已恢复默认 Core，重启后生效'); }, function (er) { LV.toast(er.message); });
        } else {
          var urlInput = $('#core-custom-url', root);
          var p = (coreStatus && coreStatus.mode === 'custom' && urlInput)
            ? api('/api/core/update/channel', { body: { mode: 'custom', customUrl: urlInput.value } })
            : Promise.resolve();
          co.disabled = true;
          p.then(function () { return api('/api/core/update/check', { body: { autoDownload: true } }); })
            .then(function (st) { coreStatus = st; redraw('core'); LV.toast(st.restartRequired ? '已下载新版 Core ' + st.stagedVersion + '，重启生效' : '当前 Core 已是最新'); })
            .catch(function (er) { LV.toast(er.message); })
            .then(function () { co.disabled = false; });
        }
      }
      else if (e.target.closest('#dl-subdir')) {
        var subBtn = $('#dl-subdir', root);
        var nextSub = !subBtn.classList.contains('on');
        subBtn.classList.toggle('on', nextSub);
        subBtn.setAttribute('aria-checked', nextSub);
        if (dlSettings) dlSettings.createSeriesSubdir = nextSub;
      }
      else if (e.target.closest('[data-dlopenroot]')) {
        api('/api/download/open', { body: {} }).catch(function (er) { LV.toast(er.message); });
      }
      else if (e.target.closest('[data-dlsave]')) {
        var nextDl = Object.assign({}, dlSettings || {}, {
          downloadDir: ($('#dl-dir', root) || {}).value || '',
          createSeriesSubdir: $('#dl-subdir', root) ? $('#dl-subdir', root).classList.contains('on') : true,
          maxConcurrent: +($('#dl-conc', root) || {}).value || 2,
          threadsPerTask: +($('#dl-threads', root) || {}).value || 4,
          speedLimitKbps: +($('#dl-limit', root) || {}).value || 0
        });
        api('/api/download/settings', { body: nextDl }).then(function (st) { dlSettings = st; redraw('dl'); LV.toast('下载设置已保存'); }, function (er) { LV.toast(er.message); });
      }
      else if (s) {
        var sk = s.dataset.sw;
        var v = sk === 'showFps' ? !isShowFps() : !LV.get(sk);
        LV.set(sk, v); s.classList.toggle('on', v); s.setAttribute('aria-checked', v);
      }
      else if (pk) {
        var attr = Array.from(pk.attributes).find(function (a) { return a.name.indexOf('data-pk-') === 0; }); if (!attr) return;
        var k = attr.name.slice(8).replace(/-(\w)/g, function (_, c) { return c.toUpperCase(); }), raw = attr.value, val = isNaN(+raw) ? raw : +raw;
        var keyMap = { dmarea: 'dmArea', dmdensity: 'dmDensity', superres: 'superRes', frameinterp: 'frameInterp' };
        if (keyMap[k]) k = keyMap[k];
        LV.set(k, val); $$('button', pk.parentNode).forEach(function (b) { b.classList.toggle('on', b === pk); }); placeSeg(pk.parentNode.parentNode);
      }
      else if (e.target.closest('[data-diag-run]')) runDiagnostics();
      else if (e.target.closest('[data-diag-copy]')) {
        if (!diagState) return;
        var payload = JSON.stringify(diagState, null, 2);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(payload).then(function () { LV.toast('诊断报告已复制'); }, function () { LV.toast('复制失败，请手动查看'); });
        } else {
          LV.toast('当前环境不支持剪贴板写入');
        }
      }
      else if (e.target.closest('[data-login]')) showLogin(function () { route(); });
    });
    root.addEventListener('input', function (e) { var r = e.target.closest('[data-rg]'); if (r) { var k = r.dataset.rg; LV.set(k, +r.value); fill(r); var lab = $('[data-rv="' + k + '"]', root); if (lab) lab.textContent = k === 'dmSpeed' ? (+r.value).toFixed(1) + 'x' : ((k === 'skipIntro' || k === 'skipOutro') ? secFmt(+r.value) : Math.round(r.value * 100) + '%'); } });
  }

  // ------------------------------------------------------------ 播放器（全屏沉浸）
  var rep = new LV.Reporter(), PL = null, afterPlayer = null, OPENING = null, seasonsCache = new Map();
  // Cache successful source discovery briefly; recovery bypasses this cache to force a fresh model.
  function playInfo(vid, q, force, online) { return api('/api/play', { query: { vid: vid, q: q, fresh: force ? '1' : undefined, online: online ? '1' : undefined }, ttl: (force || online) ? 0 : 60000 }).then(function (r) { if (r && r.src) r.src = LV.apiUrl(r.src); return r; }); }
  // 预热：取播放地址并让服务端提前下载解密（缓存在服务端），同时按需预热弹幕与评论（严格隔离）
  function prewarmEngagement(seriesId, ep) {
    if (!seriesId || !ep || !ep.vid) return;
    if (LV.get('danmaku') && LV.Danmaku && typeof LV.Danmaku.preload === 'function') {
      LV.Danmaku.preload(seriesId, ep.vid, ep.duration || 0);
    }
    api('/api/comments', { query: { id: seriesId, vid: ep.vid }, ttl: 120000 }).catch(function () {});
  }
  function prewarm(vid, q, seriesId, duration) {
    playInfo(vid, q || LV.get('quality')).then(function (r) {
      fetch(r.src, { headers: { Range: 'bytes=0-1' } }).catch(function () {});
      if (seriesId) prewarmEngagement(seriesId, { vid: vid, duration: duration || 0 });
    }).catch(function () {});
  }

  function hideInlinePlayerOverlay() {
    if (PL) return;
    OPENING = null;
    var el = $('#player');
    if (el) { el.hidden = true; el.innerHTML = ''; el.className = ''; }
    if (history.state && history.state.p) {
      try { history.replaceState(null, '', location.href); } catch (_) {}
    }
  }
  function launchStandalonePlayer(playUrl) {
    if (LV.caps.desktop && LV.caps.standalonePlayer) {
      if (window.ipc && typeof window.ipc.postMessage === 'function') {
        window.ipc.postMessage(JSON.stringify({ type: 'openPlayer', url: location.origin + playUrl }));
        hideInlinePlayerOverlay();
        return true;
      }
      var w = window.open(playUrl, 'lvguo_player');
      if (w) {
        hideInlinePlayerOverlay();
        return true;
      }
      return false;
    }
    if (LV.caps.desktop) {
      var tab = window.open(playUrl, '_blank');
      if (tab) { try { tab.focus(); } catch (_) {} hideInlinePlayerOverlay(); return true; }
    }
    return false;
  }

  // Open immediately while the series metadata is fetched. The same history
  // entry is handed to the real player once the episodes are ready.
  function openSeriesLoader(id) {
    if (PL || OPENING) return;
    if (!isStandalonePlay() && !(LV.caps.desktop && LV.caps.nativePlayer && LV.get('nativePlayer'))) {
      var p0 = progressOf(id);
      var qUrl = '/play?id=' + encodeURIComponent(id);
      if (p0 && p0.episodeIndex >= 0) {
        qUrl += '&ep=' + p0.episodeIndex + '&pos=' + Math.max(0, Math.round(p0.positionMs || 0));
      }
      if (launchStandalonePlayer(fullPath(qUrl))) return;
    }
    closeMenu();var el=$('#player'),info=cache[id]||{},state={id:id,request:0};OPENING=state;
    el.hidden=false;el.className='';el.innerHTML='<div class="amb"><i style="background-image:url(\''+esc(LV.sized(info.cover,200)||'')+'\')"></i><b></b></div><div class="pload"><i></i><span>正在加载</span></div><div class="ui"><div class="shade t"></div><div class="ptop"><button class="cbtn" data-opening-close aria-label="返回">'+ic('back')+'</button><div class="title"><b>'+esc(info.title||'正在加载')+'</b></div></div></div>';
    window.history.pushState({p:1},'');
    function detach(){document.removeEventListener('keydown',key);window.removeEventListener('popstate',pop);el.removeEventListener('click',click)}
    function close(fromPop){if(OPENING!==state)return;OPENING=null;state.request++;detach();if(!fromPop&&history.state&&history.state.p)history.replaceState(null,'',location.href);el.hidden=true;el.innerHTML='';el.className=''}
    function key(e){if(e.key==='Escape'&&!document.fullscreenElement){e.preventDefault();close(false)}}
    function pop(){close(true)}
    function click(e){if(e.target.closest('[data-opening-close]'))close(false);else if(e.target.closest('[data-opening-retry]'))fetchDetail()}
    document.addEventListener('keydown',key);window.addEventListener('popstate',pop);el.addEventListener('click',click);
    function fetchDetail(){
      var n=++state.request,old=$('.perr',el);if(old)old.remove();$('.pload',el).classList.remove('hide');
      var p0=progressOf(id),warmVid=(p0&&p0.vid)||(info&&info.firstVid)||'';
      if(warmVid)playInfo(warmVid,LV.get('quality')).catch(function(){});
      api('/api/detail',{query:{id:id,lite:(historyLoaded||p0)?'1':undefined},ttl:TTL}).then(function(r){
        if(OPENING!==state||n!==state.request)return;
        if(!r.detail||!r.detail.episodes||!r.detail.episodes.length)throw new Error('暂无可播放的剧集');
        var p=latestProgress(id,r.progress);OPENING=null;detach();r.detail.favorite=!!r.favorite;openPlayer(r.detail,p?p.episodeIndex:0,p?p.positionMs:0,true);
      }).catch(function(e){
        if(OPENING!==state||n!==state.request)return;$('.pload',el).classList.add('hide');
        el.insertAdjacentHTML('beforeend','<div class="perr"><div class="box"><button class="perr-close" data-opening-close aria-label="关闭播放器">'+ic('close')+'</button><h3>加载失败</h3><p>'+esc(e.message||'请稍后重试')+'</p><button class="bplay" data-opening-retry>重试</button></div></div>');
      });
    }
    fetchDetail();
  }

  var FEED_COOLDOWN_KEY = 'lv_feed_seen_v1';
  var FEED_SKIP_MS = 7 * 86400e3;
  var FEED_SEEN_MS = 86400e3;
  function loadFeedCooldown() {
    var now = Date.now(), out = {};
    try {
      var raw = JSON.parse(localStorage.getItem(FEED_COOLDOWN_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        Object.keys(raw).forEach(function (id) {
          var ent = raw[id];
          if (!ent || !ent.ts) return;
          var ttl = ent.skip ? FEED_SKIP_MS : FEED_SEEN_MS;
          if (now - ent.ts < ttl) out[id] = { ts: ent.ts, skip: ent.skip ? 1 : 0 };
        });
      }
    } catch (_) {}
    return out;
  }
  function saveFeedCooldown(map) {
    try {
      var keys = Object.keys(map);
      if (keys.length > 400) {
        keys.sort(function (a, b) { return (map[b].ts || 0) - (map[a].ts || 0); });
        var pruned = {};
        keys.slice(0, 400).forEach(function (k) { pruned[k] = map[k]; });
        map = pruned;
      }
      localStorage.setItem(FEED_COOLDOWN_KEY, JSON.stringify(map));
    } catch (_) {}
  }
  function isFeedCooledDown(id, map) {
    var m = map || loadFeedCooldown(), ent = id && m[id];
    if (!ent || !ent.ts) return false;
    return (Date.now() - ent.ts) < (ent.skip ? FEED_SKIP_MS : FEED_SEEN_MS);
  }
  function markFeedSeen(id, skipped) {
    if (!id) return;
    var m = loadFeedCooldown(), prev = m[id];
    m[id] = { ts: Date.now(), skip: (skipped || (prev && prev.skip)) ? 1 : 0 };
    saveFeedCooldown(m);
  }
  function buildFilterIds(extraSeenObj, cdMap, limit) {
    var cap = limit || 60, out = [], seen = {};
    function pushId(id) {
      if (!id || seen[id] || out.length >= cap) return false;
      seen[id] = 1;
      out.push(id);
      return out.length < cap;
    }
    if (extraSeenObj && typeof extraSeenObj === 'object') {
      var extraKeys = Object.keys(extraSeenObj);
      for (var i = extraKeys.length - 1; i >= 0; i--) {
        if (!pushId(extraKeys[i])) break;
      }
    }
    var cd = cdMap || loadFeedCooldown();
    if (cd && typeof cd === 'object' && out.length < cap) {
      var cdKeys = Object.keys(cd);
      cdKeys.sort(function (a, b) { return ((cd[b] && cd[b].ts) || 0) - ((cd[a] && cd[a].ts) || 0); });
      for (var j = 0; j < cdKeys.length; j++) {
        if (!pushId(cdKeys[j])) break;
      }
    }
    return out.length ? out.join(',') : undefined;
  }
  function primaryGenre(item) {
    return ((item && (item.category || item.tag)) || '').split(/[,，\s/|·]+/)[0].trim();
  }
  function diversifyBatch(list, prevCat) {
    var pool = list.slice(), out = [], last = prevCat || '';
    while (pool.length) {
      var pick = -1;
      for (var i = 0; i < pool.length; i++) {
        var cat = primaryGenre(pool[i]);
        if (!cat || cat !== last) { pick = i; break; }
      }
      if (pick < 0) pick = 0;
      var chosen = pool.splice(pick, 1)[0];
      last = primaryGenre(chosen) || last;
      out.push(chosen);
    }
    return out;
  }
  var lastFeedFirstId = '';
  function feedPage() {
    if (PL) return;
    title('刷剧'); closeMenu();
    view.innerHTML = '';
    var el = $('#player'); el.hidden = false; el.className = 'feed';
    el.innerHTML = '<div class="pload"><i></i><span>正在加载</span></div>';
    var aborted = false, items = [], seen = {}, cdMap = loadFeedCooldown();
    var savedChs = persist('home_channels', undefined, 7 * 86400e3), chList = [];
    (Array.isArray(savedChs) ? ['16'].concat(savedChs).concat(['36', '39']) : ['16', '36', '39']).forEach(function (cid) {
      if (cid && chList.indexOf(cid) < 0) chList.push(cid);
    });
    var chIdx = 0, ch = chList[0], src = 'fy', next = 0, cell = '', sess = '', more = true, dry = 0, pending = null, bq = null, bi = 0, boff = 0, bsess = '';
    var fallbackPool = [], fallbackSeen = {};
    function shuffle(arr) {
      for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      }
      return arr;
    }
    function appendFresh(rawList) {
      var accepted = [], cooled = [];
      (rawList || []).forEach(function (s) {
        if (!s || !s.id || seen[s.id]) return;
        if (isFeedCooledDown(s.id, cdMap)) {
          if (!fallbackSeen[s.id]) { fallbackSeen[s.id] = 1; cooled.push(s); }
          return;
        }
        seen[s.id] = 1;
        accepted.push(s);
      });
      if (cooled.length) {
        shuffle(cooled);
        cooled.forEach(function (s) { fallbackPool.push(s); });
      }
      var lastCat = items.length ? primaryGenre(items[items.length - 1]) : '';
      diversifyBatch(accepted, lastCat).forEach(function (s) { items.push(s); });
      return accepted.length;
    }
    // 复用首页已缓存的推荐列表作为首屏种子（先洗牌、避开冷却期与上次首部），同时后台立即拉取推荐队列。
    var seedHome = persist('home');
    if (Array.isArray(seedHome) && seedHome.length) {
      var seedCopy = shuffle(seedHome.slice());
      if (seedCopy.length > 1 && seedCopy[0] && seedCopy[0].id === lastFeedFirstId) {
        var swap = seedCopy[0]; seedCopy[0] = seedCopy[1]; seedCopy[1] = swap;
      }
      appendFresh(seedCopy);
    }
    var seedCount = items.length, promoted = false, bootIndex = 0;
    function advanceFySource() {
      if (chIdx + 1 < chList.length) {
        chIdx++;
        ch = chList[chIdx];
        next = 0; cell = ''; sess = ''; dry = 0;
      } else {
        src = 'board';
        dry = 0;
      }
    }
    function fetchMore() {
      if (pending) return pending;
      if (!more) return Promise.resolve();
      var before = items.length, req;
      if (src === 'fy') {
        req = api('/api/foryou', {
          query: {
            channel: ch,
            offset: next,
            cell: cell || undefined,
            session: sess || undefined,
            filterIds: buildFilterIds(seen, cdMap, 60)
          },
          ttl: 0
        }).then(function (r) {
          var list = (r && r.page && r.page.items) || [];
          remember(list);
          appendFresh(list);
          next = r && r.page ? r.page.next : 0; cell = r ? r.cell : ''; sess = r ? r.session : '';
          if (!(r && r.page && r.page.more && list.length)) dry = 9;
        });
      } else {
        req = (bq ? Promise.resolve(bq) : boards().then(function (bl) { bq = shuffle(bl.map(function (b) { return b.id; })); return bq; })).then(function (ids) {
          if (bi >= ids.length) {
            // 若所有渠道和榜单都已耗尽但还有早期冷却候选，兜底补入防止刷剧彻底卡死
            if (fallbackPool.length) {
              var extra = [];
              while (fallbackPool.length && extra.length < 12) {
                var c = fallbackPool.shift();
                if (c && c.id && !seen[c.id]) { seen[c.id] = 1; extra.push(c); }
              }
              var lastCat = items.length ? primaryGenre(items[items.length - 1]) : '';
              diversifyBatch(extra, lastCat).forEach(function (s) { items.push(s); });
              if (!fallbackPool.length) more = false;
            } else {
              more = false;
            }
            return;
          }
          return api('/api/rank', { query: { board: ids[bi], offset: boff, session: bsess }, ttl: 0 }).then(function (r) {
            var list = (r && r.items) || [];
            remember(list);
            appendFresh(list);
            if (r && r.more && list.length) { boff = r.next; bsess = r.session; } else { bi++; boff = 0; bsess = ''; }
          });
        });
      }
      pending = req.then(function () {
        dry = items.length > before ? 0 : dry + 1;
        if (src === 'fy' && dry >= 2) advanceFySource();
        else if (src === 'board' && dry >= 2) { bi++; boff = 0; bsess = ''; dry = 0; }
      }).catch(function () {
        if (src === 'fy') advanceFySource(); else more = false;
      }).then(function () { pending = null; });
      return pending;
    }
    var feedCtrl = {
      items: items, index: 0,
      hasMore: function () { return more; },
      markSeen: function (id, skipped) {
        markFeedSeen(id, skipped);
        cdMap = loadFeedCooldown();
      },
      refreshBatch: async function () {
        var curItem = items[feedCtrl.index];
        if (curItem && curItem.id) markFeedSeen(curItem.id, true);
        cdMap = loadFeedCooldown();
        // 丢弃当前尚未滑到的排队尾部，切向下一个推荐频道或榜单换一批
        var cut = Math.min(items.length, Math.max(0, feedCtrl.index + 1));
        items.length = cut;
        if (pending) { try { await pending; } catch (_) {} items.length = cut; }
        if (src === 'fy') {
          if (chList.length > 1) advanceFySource();
          else if (more) { src = 'board'; dry = 0; }
        } else if (bq && bi + 1 < bq.length) {
          bi++; boff = 0; bsess = ''; dry = 0;
        } else if (chList.length > 1) {
          chIdx = (chIdx + 1) % chList.length;
          ch = chList[chIdx]; src = 'fy'; next = 0; cell = ''; sess = ''; dry = 0;
        }
        var targetStart = items.length;
        var tries = 0;
        while (items.length === targetStart && more && !aborted && tries < 6) {
          tries++;
          await fetchMore();
        }
        if (aborted) return -1;
        return items.length > targetStart ? targetStart : -1;
      },
      itemAt: async function (idx) {
        if (idx < 0) return null;
        while (idx >= items.length && more && !aborted) await fetchMore();
        if (aborted) return null;
        return items[idx] || null;
      },
      prefetchAhead: function (idx) {
        if (idx + 4 >= items.length && more && !aborted) fetchMore().catch(function () {});
        [idx + 1, idx + 2].forEach(function (k) {
          var s = items[k];
          if (s && s.id) {
            if (s.cover) new Image().src = LV.sized(s.cover, 720);
            api('/api/detail', { query: { id: s.id, lite: '1' }, ttl: TTL }).catch(function () {});
          }
        });
      }
    };
    cleanups.push(function () {
      aborted = true;
      if (PL && PL.feed === feedCtrl && PL.close) PL.close(true);
      else if (!PL && !OPENING) { el.hidden = true; el.innerHTML = ''; el.className = ''; }
    });
    function promoteFresh() {
      if (promoted || aborted || !seedCount || feedCtrl.index > bootIndex) return;
      var fresh = items.slice(seedCount);
      if (!fresh.length) return;
      promoted = true;
      items.length = seedCount;
      items.splice.apply(items, [bootIndex + 1, 0].concat(fresh));
      feedCtrl.prefetchAhead(feedCtrl.index);
    }
    async function boot() {
    LV.onAuthLost = function () {
      recentPlayback.clear(); clearFavCache();
      LV.toast('接口请求未获授权；本机收藏与观看数据仍保留');
    };
    var capsPromise = LV.loadCaps().then(function (caps) {
      document.documentElement.setAttribute('data-host', caps.desktop ? 'pc' : 'web');
      document.documentElement.setAttribute('data-titlebar', caps.customTitlebar ? '1' : '0');
      var winCtrls = $('#winCtrls');
      if (winCtrls) winCtrls.hidden = !caps.customTitlebar;
      var brandTxt = $('#nav .brand span');
      if (brandTxt) brandTxt.innerHTML = '绿果<b>' + ((LV.caps && LV.caps.desktop) ? 'PC' : 'WEB') + '</b>';
      if (!document.title || document.title === '绿果') document.title = brandName();
      var dlTab = $('#tabs [data-tab="downloads"]');
      if (dlTab) dlTab.hidden = !caps.download;
      return caps;
    });
    var cachedHist = persist('hist', undefined, 7 * 86400e3);
    if (Array.isArray(cachedHist) && cachedHist.length) {
      hist = mergeRecentHistory(cachedHist);
      remember(hist.map(function (c) { return { id: c.seriesId, title: c.title, cover: c.cover, episodes: c.episodeCount }; }));
    }
    renderAcct();
    await capsPromise;
    LV.loggedIn = false;
    checkCoreUpdateOnce();
    if (!isHomePath()) loadHistory();
    route();
    loadHotKeywords();
  }
  async function bootStandalone() {
    document.documentElement.setAttribute('data-standalone', '1');
    document.body.dataset.route = 'play';
    try {
      await LV.loadCaps();
      document.documentElement.setAttribute('data-host', LV.caps.desktop ? 'pc' : 'web');
      document.documentElement.setAttribute('data-titlebar', LV.caps.customTitlebar ? '1' : '0');
    } catch (e) {}
    title('播放');
    openStandalonePlay();
  }
  window.history.scrollRestoration = 'manual';
  if (isStandalonePlay()) bootStandalone(); else boot();
})();
