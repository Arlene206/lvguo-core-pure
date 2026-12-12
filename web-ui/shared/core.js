/* 绿果TV 前端共享层：接口、设置、主题、提示、卡片、弹幕、进度上报、扫码登录。PC / 手机共用。 */
(function () {
  var LV = (window.LV = {});
  var $ = (s, r) => (r || document).querySelector(s);
  var $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  LV.$ = $;
  LV.$$ = $$;
  LV.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------------------ 设置与主题
  var DEF = { theme: 'auto', quality: '1080p', autonext: true, danmaku: true, dmOpacity: 0.85, dmSpeed: 1, dmSize: 1, dmArea: 0.5, dmDensity: 'normal', dmDedup: true, keepRate: false, rate: 1, volume: 1, muted: false, nativePlayer: false, gpuAccel: true, superRes: 'off', frameInterp: 'off', splitCompare: false, showFps: false, aspect: 'fit', mirror: false, rotate: 0, loopOne: false, skipIntro: 0, skipOutro: 0, vBright: 1, vContrast: 1, vSat: 1 };
  // 设置存 cookie（名 lvguo_settings）：cookie 按主机名共享、不区分端口，
  // 因此换端口/重启 PC 都不会把设置当成新站点清空；仅设置项，无隐私，无需加密。
  function getCookie(name) {
    var parts = ('; ' + document.cookie).split('; ' + name + '=');
    if (parts.length === 2) { try { return decodeURIComponent(parts.pop().split(';').shift()); } catch (e) { return null; } }
    return null;
  }
  function setCookie(name, val, days) {
    try { document.cookie = name + '=' + encodeURIComponent(val) + '; path=/; max-age=' + ((days || 365) * 86400) + '; SameSite=Lax'; } catch (e) {}
  }
  var store = {};
  try { store = JSON.parse(getCookie('lvguo_settings') || '{}'); } catch (e) {}
  // 一次性迁移：旧版把设置存在 localStorage，升级后首次加载搬到 cookie，避免用户设置丢失。
  if (!getCookie('lvguo_settings')) {
    try {
      var _old = localStorage.getItem('lvguo.settings');
      if (_old) { store = JSON.parse(_old); setCookie('lvguo_settings', JSON.stringify(store), 365); }
    } catch (e) {}
  }
  // 旧版卡顿时会把「默认清晰度」悄悄改成 720p 并存下来，之后一直拿不到 1080p：清掉一次，回到默认（1080p）。之后只有用户自己选的才保存。
  if (store.quality && !store.qv) { delete store.quality; store.qv = 2; setCookie('lvguo_settings', JSON.stringify(store), 365); }
  LV.set = function (k, v) {
    store[k] = v; if (k === 'quality') store.qv = 2;
    setCookie('lvguo_settings', JSON.stringify(store), 365);
    if (k === 'theme') applyTheme();
  };
  LV.get = (k) => (store[k] === undefined ? DEF[k] : store[k]);
  function applyTheme() {
    var m = LV.get('theme');
    var dark = m === 'dark' || (m === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var meta = $('meta[name=theme-color]');
    if (meta) meta.content = dark ? '#0d1110' : '#f2f2f7';
  }
  applyTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  // ------------------------------------------------------------ 宿主能力与接口
  var baseMatch = location.pathname.match(/^\/(pc|preview)(?=\/|$)/);
  var BASE_PREFIX = baseMatch ? ('/' + baseMatch[1]) : '';
  LV.basePath = BASE_PREFIX;
  LV.apiUrl = function (p) {
    if (!p || p.charAt(0) !== '/' || !BASE_PREFIX) return p;
    if (p.indexOf(BASE_PREFIX + '/') === 0 || p === BASE_PREFIX) return p;
    return BASE_PREFIX + p;
  };
  var _gpuSupported = null;
  var _gpuCapsPromise = null;
  function classifyRenderer(str) {
    var s = String(str || ''), low = s.toLowerCase();
    var isSoftware = /swiftshader|llvmpipe|softpipe|microsoft basic render|software rasterizer|virtualbox|vmware/.test(low);
    var isNvidia = /nvidia|geforce|quadro|rtx|gtx|tesla/.test(low);
    var isRtx = /\brtx\s*(?:20|30|40|50|60|a\d|t\d|ada|blackwell)|quadro\s*rtx/.test(low);
    var isAmd = /\bamd\b|radeon|rx\s*\d/.test(low);
    var isIntel = /\bintel\b|iris|uhd|arc\b|hd\s*graphics/.test(low);
    var isApple = /apple\s*(m\d|gpu)/.test(low);
    return { renderer: s, isSoftware: isSoftware, isNvidia: isNvidia, isRtx: isRtx, isAmd: isAmd, isIntel: isIntel, isApple: isApple };
  }
  // 实验功能开关：mpv 外部播放器仍在打磨，默认下架。
  LV.FLAGS = { mpv: false };
  function computeGpuTier(caps) {
    if (caps.isSoftware || (!caps.hasWebGL2 && !caps.hasWebGPU)) return 'software';
    if (caps.hasWebGPU && (caps.isRtx || caps.isApple || caps.isAmd && /rx\s*(6|7|8|9)\d{3}/i.test(caps.renderer))) return 'high';
    if (caps.hasWebGPU) return 'mid';
    return 'low';
  }
  function recommendedSrFor(caps) {
    if (caps.tier === 'software') return 'off';
    if (caps.hasWebGL2) return 'fsr';
    return 'off';
  }
  LV.gpuCaps = {
    probed: false,
    hasWebGL2: false,
    hasWebGPU: false,
    fp16: false,
    vendor: '',
    architecture: '',
    renderer: '',
    isSoftware: true,
    isNvidia: false,
    isRtx: false,
    isAmd: false,
    isIntel: false,
    isApple: false,
    tier: 'software',
    recommendedSr: 'off'
  };
  LV.supportsGpuEnhancement = function () {
    if (_gpuSupported !== null) return _gpuSupported;
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl2', { failIfMajorPerformanceCaveat: true }) || c.getContext('webgl2');
      if (!gl) { _gpuSupported = false; return false; }
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      var renderer = String((dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '') || gl.getParameter(gl.RENDERER) || '');
      var cl = classifyRenderer(renderer);
      Object.assign(LV.gpuCaps, cl, { hasWebGL2: true });
      LV.gpuCaps.tier = computeGpuTier(LV.gpuCaps);
      LV.gpuCaps.recommendedSr = recommendedSrFor(LV.gpuCaps);
      if (cl.isSoftware) {
        _gpuSupported = false;
        return false;
      }
      _gpuSupported = true;
    } catch (e) {
      _gpuSupported = false;
    }
    return _gpuSupported;
  };
  LV.detectGpuCaps = function () {
    if (_gpuCapsPromise) return _gpuCapsPromise;
    _gpuCapsPromise = (async function () {
      LV.supportsGpuEnhancement();
      var caps = Object.assign({}, LV.gpuCaps);
      if (typeof navigator !== 'undefined' && navigator.gpu && typeof navigator.gpu.requestAdapter === 'function') {
        try {
          var ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }) || await navigator.gpu.requestAdapter();
          if (ad) {
            caps.hasWebGPU = true;
            caps.fp16 = !!(ad.features && ad.features.has && ad.features.has('shader-f16'));
            var info = ad.info || null;
            if (!info && typeof ad.requestAdapterInfo === 'function') {
              try { info = await ad.requestAdapterInfo(); } catch (e) {}
            }
            if (info) {
              caps.vendor = info.vendor || caps.vendor || '';
              caps.architecture = info.architecture || caps.architecture || '';
              var desc = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ').trim();
              if (desc && (!caps.renderer || /angle/i.test(caps.renderer))) caps.renderer = desc;
              var cl = classifyRenderer([caps.renderer, desc].filter(Boolean).join(' '));
              Object.assign(caps, cl, { renderer: caps.renderer || desc });
            }
            if (/swiftshader|llvmpipe|softpipe|microsoft basic render|software/i.test(caps.renderer || '')) {
              caps.isSoftware = true;
            }
          }
        } catch (e) {}
      }
      caps.tier = computeGpuTier(caps);
      caps.recommendedSr = recommendedSrFor(caps);
      caps.probed = true;
      LV.gpuCaps = caps;
      if (caps.hasWebGPU && !caps.isSoftware) _gpuSupported = true;
      return caps;
    })();
    return _gpuCapsPromise;
  };
  try { LV.detectGpuCaps(); } catch (e) {}
  LV.loggedIn = false;
  LV.caps = { desktop: false, download: false, nativePlayer: false, gpuShaders: false, standalonePlayer: false, customTitlebar: false, coreUpdate: false, coreVersion: '', appVersion: '', target: '' };
  LV.loadCaps = function () {
    return rawApi('/api/capabilities', {}).then(function (c) {
      if (c && typeof c === 'object') { LV.caps = Object.assign({}, LV.caps, c); if (!LV.FLAGS.mpv) { LV.caps.nativePlayer = false; LV.caps.mpvInstalled = false; } }
      return LV.caps;
    }).catch(function () { return LV.caps; });
  };
  // 短时缓存：返回、切换标签、悬停预取时立刻有内容（GET 才缓存；任何写操作会清空）
  var memo = new Map();
  LV.dropCache = () => memo.clear();
  LV.api = function (path, opt) {
    opt = opt || {};
    if (opt.body) {
      if (path === '/api/progress') {
        var pid = opt.body.id ? String(opt.body.id) : '';
        memo.forEach(function (_, k) {
          if (k.indexOf('/api/history?') === 0 || (pid && k.indexOf('/api/detail?') === 0 && k.indexOf(pid) >= 0)) memo.delete(k);
        });
      } else {
        memo.clear();
      }
    }
    if (opt.body || !opt.ttl) return rawApi(path, opt);
    var key = path + '?' + JSON.stringify(opt.query || {}), hit = memo.get(key);
    if (hit && Date.now() - hit.t < opt.ttl) return hit.p;
    var p = rawApi(path, opt); memo.set(key, { t: Date.now(), p: p });
    p.catch(() => memo.delete(key));
    return p;
  };
  async function rawApi(path, opt) {
    var url = LV.apiUrl(path);
    if (opt.query) {
      var qs = new URLSearchParams();
      for (var k in opt.query) if (opt.query[k] !== undefined && opt.query[k] !== '') [].concat(opt.query[k]).forEach((v) => qs.append(k, v));
      url += '?' + qs;
    }
    var init = { credentials: 'same-origin', keepalive: !!opt.keepalive };
    if (opt.body) { init.method = 'POST'; init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opt.body); }
    var res;
    try { res = await fetch(url, init); } catch (e) { throw new Error('网络连接失败，请检查网络'); }
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      var err = new Error((data && data.error) || '请求失败（' + res.status + '）');
      err.status = res.status;
      if (res.status === 401 && LV.onAuthLost) LV.onAuthLost();
      throw err;
    }
    if (opt.body && (path === '/api/favorite' || path === '/api/reservation')) {
      window.dispatchEvent(new CustomEvent('lv:library-changed', { detail: path === '/api/favorite' ? 'fav' : 'reserve' }));
    }
    return data;
  }

  // ------------------------------------------------------------ 提示
  var toastT;
  LV.toast = function (msg) {
    var t = $('#toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = msg; void t.offsetWidth; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600);
  };

  // ------------------------------------------------------------ 格式化
  LV.plays = function (n) {
    n = +n || 0;
    if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿次播放';
    if (n >= 1e4) return (n / 1e4).toFixed(1) + '万次播放';
    return n ? n + '次播放' : '';
  };
  LV.time = function (s) {
    s = Math.max(0, Math.floor(s || 0));
    var h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0, x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };
  LV.ago = function (ms) {
    var d = (Date.now() - ms) / 1000;
    if (d < 60) return '刚刚';
    if (d < 3600) return ((d / 60) | 0) + ' 分钟前';
    if (d < 86400) return ((d / 3600) | 0) + ' 小时前';
    if (d < 86400 * 30) return ((d / 86400) | 0) + ' 天前';
    return new Date(ms).toLocaleDateString('zh-CN');
  };
  LV.day = function (ms) { var d = new Date(ms); return (d.getMonth() + 1) + '月' + d.getDate() + '日'; };

  // ------------------------------------------------------------ 卡片
  /** 封面 CDN 支持按宽度缩放：列表用小图，大图场景再放大 */
  LV.sized = (u, w) => (u && u.indexOf('~tplv-noop.jpeg') > 0 ? u.replace('~tplv-noop.jpeg', '~tplv-shrink:' + w + ':0.jpeg') : u);
  /** 图片占位：进入视口前不发请求；先取 32px 缩略图模糊垫底，再淡入清晰图。eager=true 立即加载 */
  LV.img = (u, alt, w, eager) => u ? '<span class="im" role="img" aria-label="' + LV.esc(alt || '') + '" data-s="' + LV.esc(LV.sized(u, w || 420)) + '" data-q="' + (u.indexOf('~tplv-noop.jpeg') > 0 ? LV.esc(LV.sized(u, 32)) : '') + '"' + (eager ? ' data-e="1"' : '') + '></span>' : '<span class="im fail" data-d="1" role="img" aria-label="' + LV.esc(alt || '暂无封面') + '"></span>';
  var lzIO = 'IntersectionObserver' in window ? new IntersectionObserver((es) => {
    es.forEach((e) => {
      if (!e.isIntersecting) return;
      lzIO.unobserve(e.target); lzLoad(e.target);
      // 横向货架：屏幕外的卡片被滚动容器裁掉，不会触发；一排里任一张可见就整排预加载，横向滑动时不再一张张闪出来
      var row = e.target.closest('.row,.fchips');
      if (row) row.querySelectorAll('.im:not([data-d])').forEach((n) => { lzIO.unobserve(n); lzLoad(n); });
    });
  }, { rootMargin: '700px 200px' }) : null;
  function lzLoad(el) {
    if (el.dataset.d) return; el.dataset.d = '1';
    var q = el.dataset.q, s = el.dataset.s, lq = null, lqImg = null, done = false, attempt = 0, stallT = 0;
    var orig = s && /~tplv-shrink:\d+:0\.jpeg/.test(s) ? s.replace(/~tplv-shrink:\d+:0\.jpeg/, '~tplv-noop.jpeg') : '';
    if (q) {
      lq = document.createElement('i'); lq.className = 'lq'; lq.style.backgroundImage = 'url("' + q + '")';
      el.appendChild(lq);
      lqImg = new Image(); lqImg.referrerPolicy = 'no-referrer';
      lqImg.onload = () => { if (!done && lq && lq.isConnected) lq.classList.add('on'); };
      lqImg.src = q;
    }
    function loadHi(src) {
      clearTimeout(stallT);
      var img = new Image(); img.alt = ''; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      if (el.dataset.e) img.fetchPriority = 'high';
      function finish() {
        if (done) return;
        done = true; clearTimeout(stallT);
        if (lqImg) lqImg.onload = null;
        el.appendChild(img);
        requestAnimationFrame(() => { img.classList.add('on'); setTimeout(() => lq && lq.remove(), 500); });
      }
      function retryOrFail() {
        if (done) return;
        clearTimeout(stallT);
        attempt++;
        if (attempt === 1 && orig && orig !== src) { setTimeout(() => !done && loadHi(orig), 260); return; }
        if (attempt <= 2) { setTimeout(() => !done && loadHi(orig || src), 600); return; }
        done = true;
        if (lqImg) lqImg.onload = null;
        el.classList.add('fail');
        if (lq) lq.remove();
      }
      img.onload = finish;
      img.onerror = retryOrFail;
      // 防止高清图连接挂起导致永久停留在 32px 模糊缩略图
      stallT = setTimeout(() => { if (!done && !img.complete) retryOrFail(); }, 10000);
      img.src = src;
      if (img.complete && img.naturalWidth > 0) finish();
    }
    loadHi(s);
  }
  function lzScan(root) {
    if (!root.querySelectorAll) return;
    var list = root.matches && root.matches('.im:not([data-d])') ? [root] : [];
    root.querySelectorAll('.im:not([data-d])').forEach((n) => list.push(n));
    list.forEach((n) => (lzIO && !n.dataset.e ? lzIO.observe(n) : lzLoad(n)));
  }
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && lzScan(n)))).observe(document.documentElement, { childList: true, subtree: true });
  LV.card = function (s, o) {
    o = o || {};
    var id = s.id || s.seriesId;
    var rank = o.rank ? '<span class="rank' + (o.rank <= 3 ? ' top' : '') + '">' + o.rank + '</span>' : '';
    var eps = s.episodes || s.episodeCount;
    var badge = o.badge || (eps ? eps + ' 集' : '');
    var bar = o.progress > 0 ? '<span class="bar"><i style="width:' + Math.min(100, o.progress * 100) + '%"></i></span>' : '';
    var sub = o.sub !== undefined ? o.sub : (s.category || '').split(',').slice(0, 2).join(' · ');
    return '<button class="card' + (o.i != null ? ' rise' : '') + '" style="--i:' + Math.min(o.i || 0, 18) + '" data-id="' + id + '"><div class="poster">' + LV.img(s.cover, s.title) + rank +
      (badge ? '<span class="badge">' + LV.esc(badge) + '</span>' : '') + bar + '</div><div class="name">' + LV.esc(s.title) + '</div>' +
      (sub ? '<div class="sub">' + LV.esc(sub) + '</div>' : '') + '</button>';
  };
  /** 与真实卡片同结构的骨架，加载前后不跳动 */
  LV.skeletons = function (n) { return Array.from({ length: n }, () => '<div class="card sk"><div class="poster skel"></div><div class="name skel t m"></div><div class="sub skel t s"></div></div>').join(''); };
  LV.skelRows = function (n) { return Array.from({ length: n }, () => '<div class="rrow sk"><div class="skel" style="width:20px;height:20px;border-radius:6px"></div><div class="rp skel"></div><div class="ri"><div class="skel t m"></div><div class="skel t s"></div></div></div>').join(''); };

  /** 无限滚动：哨兵进入视口就调用 more()，返回 false 表示没有更多。
   *  opt.host + opt.skel(n)：加载期间把骨架直接补进网格末尾（补齐最后一行再多一行），数据到了原位替换，不留空档 */
  LV.infinite = function (sentinel, more, opt) {
    opt = opt || {};
    var busy = false, done = false;
    function cols(h) { var t = getComputedStyle(h).gridTemplateColumns; return t && t !== 'none' ? t.split(' ').length : 1; }
    function tail() {
      var h = opt.host; if (!h || !opt.skel || h.querySelector(':scope > .sk:not(.sk-tail)')) return;
      var n = h.querySelectorAll(':scope > :not(.sk-tail)').length, c = cols(h), k = (c - n % c) % c + c;
      var t = document.createElement('template'); t.innerHTML = opt.skel(k);
      Array.from(t.content.children).forEach((x) => x.classList.add('sk-tail')); h.appendChild(t.content);
    }
    function untail() { if (opt.host) opt.host.querySelectorAll(':scope > .sk-tail').forEach((x) => x.remove()); }
    var io = new IntersectionObserver(async (es) => {
      if (!es[0].isIntersecting || busy || done) return;
      busy = true; tail();
      try {
        var ok = await more(); untail();
        if (!ok) { done = true; io.disconnect(); sentinel.hidden = true; return; }
        // 哨兵可能仍在视口内（内容还没把页面撑满）：重新观察以便立刻续载
        busy = false; io.unobserve(sentinel); io.observe(sentinel);
      } catch (e) { untail(); LV.toast(e.message); done = true; io.disconnect(); sentinel.hidden = true; } finally { busy = false; }
    }, { rootMargin: '900px 0px' });
    io.observe(sentinel);
    return { stop: () => { done = true; io.disconnect(); untail(); }, poke: () => { if (!busy && !done) { io.unobserve(sentinel); io.observe(sentinel); } } };
  };

  // ------------------------------------------------------------ 评论/弹幕表情：[笑哭] → 表情图（与 TV 端同一套资源）
  var EMOJI = {"微笑": 1, "偷笑": 2, "笑": 3, "什么": 4, "害羞": 5, "爱慕": 6, "飞吻": 7, "奸笑": 8, "尬笑": 9, "思考": 10, "撇嘴": 11, "做鬼脸": 12, "酷": 13, "翻白眼": 14, "惊呆": 15, "震惊": 16, "送心": 17, "委屈": 18, "快哭了": 19, "笑哭": 20, "哭": 21, "大笑": 22, "舔屏": 23, "怒": 24, "捂脸": 25, "吐": 26, "恐惧": 27, "抓狂": 28, "敬礼": 29, "石化": 30, "OK": 31, "赞": 32, "爱心": 33, "伤心": 34, "KISS": 35, "懂了": 36, "探究": 37, "重拳出击": 38, "吃瓜": 39, "盯": 40, "你细品": 41, "赶稿中": 42, "注意": 43, "饱了": 44, "码住": 45, "学会了": 46, "顶帖": 47, "求爆更": 48, "求关注": 49, "爽": 50, "鼓掌": 51, "没看够": 52, "送花": 53};
  LV.emojiNames = Object.keys(EMOJI);
  LV.emojiSrc = function (name) { var n = EMOJI[name]; return n ? LV.apiUrl('/shared/emoji/e' + n + '.webp') : ''; };
  LV.emojiHTML = function (text) {
    return LV.esc(text || '').replace(/\[([^\[\]\r\n]{1,8})\]/g, function (all, name) {
      var n = EMOJI[name]; return n ? '<img class="emo" src="' + LV.apiUrl('/shared/emoji/e' + n + '.webp') + '" alt="[' + name + ']" draggable="false">' : all;
    });
  };

  // ------------------------------------------------------------ 弹幕（单层 Canvas 离屏位图缓存 + 对象池 + 物理追赶碰撞检测 + 低功耗 rAF）
  var DM_THUMB_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v10H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3Zm3 10h7a2 2 0 0 0 2-1.6l1.1-5.5a2 2 0 0 0-2-2.4H14V6a2 2 0 0 0-2-2l-1 4-2 2v10Z"/></svg>';

  var dmFirstPageCache = new Map();
  function fetchDanmakuFirstPage(seriesId, episodeVid, duration) {
    if (!seriesId || !episodeVid) return Promise.resolve(null);
    var key = seriesId + '|' + episodeVid;
    var hit = dmFirstPageCache.get(key);
    if (hit && Date.now() - hit.at < 300000) return hit.p;
    var durMs = duration ? Math.round(duration * 1000) : 0;
    var p = LV.api('/api/danmaku', {
      query: { id: seriesId, ep: episodeVid, startMs: 0, durationMs: durMs, count: 200 }
    });
    if (dmFirstPageCache.size >= 16) dmFirstPageCache.delete(dmFirstPageCache.keys().next().value);
    dmFirstPageCache.set(key, { at: Date.now(), p: p });
    p.catch(function () { if (dmFirstPageCache.get(key) && dmFirstPageCache.get(key).p === p) dmFirstPageCache.delete(key); });
    return p;
  }

  LV.Danmaku = function (layer, hooks) {
    this.raw = [];
    var items = [], next = 0, lanes = [], live = [], pool = [], playing = false, fetchGen = 0, lastEmitMs = 0;
    var rafId = 0, lastTs = 0, W = 0, H = 0, dpr = Math.min(window.devicePixelRatio || 1, 2);
    var cfg = { on: true, op: 0.85, speed: 1, size: 1, area: 1, density: 'normal', dedup: LV.get('dmDedup') !== false };
    var recentDedup = new Map();
    var DM_DENSITY = {
      sparse: { maxLive: 16, minIntervalMs: 180, gapPx: 68, allowStack: false },
      normal: { maxLive: 48, minIntervalMs: 0, gapPx: 36, allowStack: false },
      dense: { maxLive: 90, minIntervalMs: 0, gapPx: 20, allowStack: false },
      unlimited: { maxLive: 220, minIntervalMs: 0, gapPx: 10, allowStack: true }
    };
    var opt = hooks || {};
    var self = this;

    // 复用单层 Canvas、文本宽度 LRU 缓存与离屏位图缓存（上限 240 条）
    layer.innerHTML = '';
    var canvas = document.createElement('canvas');
    canvas.className = 'dm-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    layer.appendChild(canvas);
    var ctx = canvas.getContext('2d', { alpha: true });

    var hoverBar = document.createElement('div');
    hoverBar.className = 'dm-hover-bar';
    hoverBar.hidden = true;
    hoverBar.innerHTML = '<button type="button" class="dm-act dm-like" title="点赞弹幕" aria-label="点赞弹幕">' + DM_THUMB_SVG + '<span class="dm-cnt"></span></button>';
    layer.appendChild(hoverBar);
    var hoverLikeBtn = hoverBar.querySelector('.dm-like');
    var hoverCnt = hoverBar.querySelector('.dm-cnt');
    var hoveredRec = null;

    var scratchCanvas = document.createElement('canvas');
    var mctx = scratchCanvas.getContext('2d');
    var textWCache = new Map();
    var bmpCache = new Map();
    var emojiImgs = Object.create(null);
    var prevMaxY = 0;

    function syncSize() {
      W = layer.clientWidth || 0;
      H = layer.clientHeight || 0;
      dpr = Math.min(window.devicePixelRatio || 1, W > 1440 ? 1.25 : 1.5);
      if (W > 0 && H > 0) {
        var pw = Math.max(1, Math.round(W * dpr));
        var ph = Math.max(1, Math.round(H * dpr));
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        prevMaxY = H;
        if (live.length && cfg.on) renderFrame(0);
      }
    }
    syncSize();
    if (typeof ResizeObserver === 'function') {
      try { new ResizeObserver(syncSize).observe(layer); } catch (e) {}
    } else {
      window.addEventListener('resize', syncSize, { passive: true });
    }

    function measureStr(str, font) {
      var key = font + '|' + str;
      var hit = textWCache.get(key);
      if (hit !== undefined) {
        textWCache.delete(key);
        textWCache.set(key, hit);
        return hit;
      }
      if (!mctx) return str.length * 14;
      mctx.font = font;
      var w = mctx.measureText(str).width;
      if (textWCache.size >= 500) textWCache.delete(textWCache.keys().next().value);
      textWCache.set(key, w);
      return w;
    }

    function parseSegments(text) {
      var segs = [], re = /\[([^\[\]\r\n]{1,8})\]/g, last = 0, m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) segs.push({ t: 0, s: text.slice(last, m.index) });
        var name = m[1], n = EMOJI[name];
        if (n) segs.push({ t: 1, name: name, src: LV.apiUrl('/shared/emoji/e' + n + '.webp') });
        else segs.push({ t: 0, s: m[0] });
        last = m.index + m[0].length;
      }
      if (last < text.length) segs.push({ t: 0, s: text.slice(last) });
      return segs;
    }

    function getEmojiImg(name, src) {
      var rec = emojiImgs[name];
      if (!rec) {
        var img = new Image();
        rec = { img: img, ready: false };
        emojiImgs[name] = rec;
        img.onload = function () {
          rec.ready = true;
          bmpCache.clear();
          for (var i = 0; i < live.length; i++) live[i].dirty = true;
        };
        img.src = src;
      }
      return rec;
    }

    function buildBitmap(it, fontPx) {
      var cacheKey = fontPx + '|' + (it.color || '#FFFFFF') + '|' + (it.isMine ? 1 : 0) + '|' + (it.liked ? 1 : 0) + '|' + it.text;
      var hit = bmpCache.get(cacheKey);
      if (hit) {
        bmpCache.delete(cacheKey);
        bmpCache.set(cacheKey, hit);
        return hit;
      }

      var font = '700 ' + fontPx + 'px system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
      var segs = parseSegments(it.text || '');
      var emoSize = Math.round(fontPx * 1.18), emoPad = 2, padX = 6, padY = 4;
      var contentW = 0;
      for (var i = 0; i < segs.length; i++) {
        if (segs[i].t === 0) {
          segs[i].w = measureStr(segs[i].s, font);
          contentW += segs[i].w;
        } else {
          segs[i].imgRec = getEmojiImg(segs[i].name, segs[i].src);
          segs[i].w = emoSize + emoPad * 2;
          contentW += segs[i].w;
        }
      }
      var likedBadgeW = it.liked ? Math.round(fontPx * 0.95) : 0;
      var logW = Math.max(20, Math.ceil(contentW + likedBadgeW + padX * 2));
      var logH = Math.ceil(fontPx * 1.45 + padY * 2);

      var off = document.createElement('canvas');
      off.width = Math.max(1, Math.ceil(logW * dpr));
      off.height = Math.max(1, Math.ceil(logH * dpr));
      var oc = off.getContext('2d');
      oc.setTransform(dpr, 0, 0, dpr, 0, 0);
      oc.font = font;
      oc.textBaseline = 'middle';
      oc.lineJoin = 'round';
      oc.miterLimit = 2;
      oc.lineWidth = Math.max(2.6, fontPx * 0.14);
      oc.strokeStyle = 'rgba(0,0,0,0.85)';
      oc.fillStyle = (it.color && it.color !== '#FFFFFF') ? it.color : '#FFFFFF';

      var cx = padX, cy = logH / 2;
      for (var j = 0; j < segs.length; j++) {
        var sg = segs[j];
        if (sg.t === 0) {
          oc.strokeText(sg.s, cx, cy);
          oc.fillText(sg.s, cx, cy);
          cx += sg.w;
        } else {
          if (sg.imgRec && sg.imgRec.ready) {
            oc.drawImage(sg.imgRec.img, cx + emoPad, cy - emoSize / 2, emoSize, emoSize);
          }
          cx += sg.w;
        }
      }

      if (it.liked) {
        oc.save();
        oc.font = '700 ' + Math.round(fontPx * 0.72) + 'px system-ui,-apple-system,"PingFang SC",sans-serif';
        oc.fillStyle = '#ff5a6e';
        oc.strokeStyle = 'rgba(0,0,0,0.8)';
        oc.lineWidth = 2;
        oc.strokeText('♥', cx + 4, cy);
        oc.fillText('♥', cx + 4, cy);
        oc.restore();
      }

      if (it.isMine) {
        oc.strokeStyle = 'rgba(124,242,156,0.9)';
        oc.lineWidth = 2;
        oc.beginPath();
        oc.moveTo(padX, cy + fontPx * 0.56);
        oc.lineTo(padX + contentW, cy + fontPx * 0.56);
        oc.stroke();
      }

      var bmp = { off: off, logW: logW, logH: logH };
      if (bmpCache.size >= 240) bmpCache.delete(bmpCache.keys().next().value);
      bmpCache.set(cacheKey, bmp);
      return bmp;
    }

    function updateHoverBarPos(rec) {
      if (!rec) { hoverBar.hidden = true; return; }
      var fs = Math.max(14, Math.round(20 * (cfg.size || 1)));
      hoverBar.style.setProperty('--dm-fs', fs + 'px');
      var barW = hoverBar.offsetWidth || (fs + 30);
      var barH = hoverBar.offsetHeight || (fs + 6);
      var bx = Math.max(4, Math.min(Math.max(4, W - barW - 8), rec.x + rec.w + 4));
      var by = Math.max(2, Math.min(Math.max(2, H - barH - 2), rec.y + Math.round((rec.h - barH) / 2)));
      hoverBar.style.transform = 'translate3d(' + Math.round(bx) + 'px,' + Math.round(by) + 'px,0)';
    }

    function showHoverFor(rec) {
      if (hoveredRec && hoveredRec !== rec) hoveredRec.hovered = false;
      hoveredRec = rec;
      if (!rec || !rec.it || !rec.it.id) {
        hoverBar.hidden = true;
        if (!playing && live.length && cfg.on) renderFrame(0);
        return;
      }
      rec.hovered = true;
      var fs = Math.max(14, Math.round(20 * (cfg.size || 1)));
      hoverBar.style.setProperty('--dm-fs', fs + 'px');
      hoverLikeBtn.classList.toggle('on', !!rec.it.liked);
      hoverLikeBtn.classList.toggle('zero', rec.it.likes <= 0);
      hoverLikeBtn.title = rec.it.liked ? '取消点赞' : '点赞弹幕';
      hoverLikeBtn.setAttribute('aria-label', hoverLikeBtn.title);
      hoverCnt.textContent = rec.it.likes > 0 ? String(rec.it.likes) : '赞';
      hoverBar.hidden = false;
      updateHoverBarPos(rec);
      if (!playing && live.length && cfg.on) renderFrame(0);
    }

    function clearHover() {
      if (hoveredRec) {
        hoveredRec.hovered = false;
        hoveredRec = null;
      }
      hoverBar.hidden = true;
      if (!playing && live.length && cfg.on) renderFrame(0);
    }

    hoverBar.addEventListener('click', function (ev) { ev.stopPropagation(); });
    hoverBar.addEventListener('pointerdown', function (ev) { ev.stopPropagation(); });
    hoverLikeBtn.addEventListener('click', async function (ev) {
      ev.stopPropagation();
      ev.preventDefault();
      var rec = hoveredRec, it = rec && rec.it;
      if (!it || !it.id) return;
      if (!isLoggedIn()) {
        if (typeof opt.onRequireLogin === 'function') opt.onRequireLogin();
        else LV.toast('请先登录后再点赞弹幕');
        return;
      }
      if (hoverLikeBtn.disabled) return;
      hoverLikeBtn.disabled = true;
      var want = !it.liked;
      try {
        if (typeof opt.onLike === 'function') await opt.onLike(it, want);
        else await LV.api('/api/danmaku/like', { body: { commentId: it.id, liked: want } });
        it.liked = want;
        it.likes = Math.max(0, (it.likes || 0) + (want ? 1 : -1));
        rec.dirty = true;
        showHoverFor(rec);
        renderFrame(0);
      } catch (er) {
        LV.toast((er && er.message) || '操作失败');
      } finally {
        hoverLikeBtn.disabled = false;
      }
    });

    var moveTimer = 0;
    var hostTarget = layer.parentElement || layer;
    hostTarget.addEventListener('mousemove', function (ev) {
      if (!cfg.on || !live.length) { if (hoveredRec) clearHover(); return; }
      if (hoverBar.contains(ev.target)) return;
      if (moveTimer) return;
      moveTimer = setTimeout(function () { moveTimer = 0; }, 32);
      var rect = layer.getBoundingClientRect();
      var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
      if (mx < 0 || my < 0 || mx > rect.width || my > rect.height) {
        if (hoveredRec) clearHover();
        return;
      }
      var hit = null;
      for (var i = live.length - 1; i >= 0; i--) {
        var r = live[i];
        var barSpan = r === hoveredRec ? ((hoverBar.offsetWidth || 56) + 18) : 12;
        if (mx >= r.x - 10 && mx <= r.x + r.w + barSpan && my >= r.y - 4 && my <= r.y + r.h + 4) {
          hit = r; break;
        }
      }
      if (hit) showHoverFor(hit);
      else if (hoveredRec) clearHover();
    }, { passive: true });
    hostTarget.addEventListener('mouseleave', clearHover, { passive: true });

    function stopLoop() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      lastTs = 0;
    }

    function drawHoverPill(c, x, y, w, h, rad) {
      var r = Math.min(rad, w / 2, h / 2);
      c.beginPath();
      c.moveTo(x + r, y);
      c.lineTo(x + w - r, y);
      c.arcTo(x + w, y, x + w, y + r, r);
      c.lineTo(x + w, y + h - r);
      c.arcTo(x + w, y + h, x + w - r, y + h, r);
      c.lineTo(x + r, y + h);
      c.arcTo(x, y + h, x, y + h - r, r);
      c.lineTo(x, y + r);
      c.arcTo(x, y, x + r, y, r);
      c.closePath();
    }

    function themePrimary() {
      var c = (getComputedStyle(layer).getPropertyValue('--primary') || getComputedStyle(document.documentElement).getPropertyValue('--primary') || '').trim();
      return c || '#15803d';
    }

    function renderFrame(dt) {
      if (!ctx || W <= 0 || H <= 0) return;
      var clearH = prevMaxY > 0 ? Math.min(H, Math.ceil(prevMaxY + 12)) : H;
      ctx.clearRect(0, 0, W, clearH);
      var hov = null, curMaxY = 0;
      for (var i = live.length - 1; i >= 0; i--) {
        var r = live[i];
        if (!r.hovered && dt > 0) r.x -= r.spd * dt;
        if (r.x + r.w < 0) {
          if (lanes[r.lane] === r) lanes[r.lane] = null;
          if (hoveredRec === r) clearHover();
          r.it = null;
          r.bmp = null;
          pool.push(r);
          live.splice(i, 1);
          continue;
        }
        if (r.dirty) {
          r.bmp = buildBitmap(r.it, Math.round(20 * cfg.size));
          r.w = r.bmp.logW;
          r.h = r.bmp.logH;
          r.dirty = false;
        }
        if (r.y + r.h > curMaxY) curMaxY = r.y + r.h;
        if (r === hoveredRec || r.hovered) { hov = r; continue; }
        if (r.bmp) ctx.drawImage(r.bmp.off, r.x | 0, r.y | 0, r.bmp.logW, r.bmp.logH);
      }
      if (hov) {
        var barW = (!hoverBar.hidden && hoverBar.offsetWidth) ? hoverBar.offsetWidth : 0;
        var px = hov.x - 10, py = hov.y - 4;
        var pillRight = hov.x + hov.w + 10;
        if (barW > 0) {
          var bx = Math.max(4, Math.min(Math.max(4, W - barW - 8), hov.x + hov.w + 4));
          pillRight = Math.max(pillRight, bx + barW + 8);
        }
        var pw = Math.max(hov.w + 20, pillRight - px), ph = hov.h + 8;
        if (py + ph > curMaxY) curMaxY = py + ph;
        ctx.save();
        drawHoverPill(ctx, px, py, pw, ph, ph / 2);
        ctx.fillStyle = 'rgba(16, 18, 22, 0.82)';
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = themePrimary();
        ctx.stroke();
        ctx.restore();
        if (hov.bmp) ctx.drawImage(hov.bmp.off, hov.x | 0, hov.y | 0, hov.bmp.logW, hov.bmp.logH);
        if (hoveredRec === hov) updateHoverBarPos(hov);
      }
      prevMaxY = curMaxY;
    }

    function loop(ts) {
      if (!playing || !cfg.on || document.hidden || !live.length) {
        rafId = 0; lastTs = 0; return;
      }
      var dt = lastTs ? Math.min(64, Math.max(0, ts - lastTs)) : 0;
      lastTs = ts;
      renderFrame(dt);
      if (live.length && playing && cfg.on && !document.hidden) {
        rafId = requestAnimationFrame(loop);
      } else {
        rafId = 0; lastTs = 0;
      }
    }

    function ensureLoop() {
      if (!rafId && playing && cfg.on && !document.hidden && live.length > 0) {
        lastTs = 0;
        rafId = requestAnimationFrame(loop);
      }
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stopLoop();
      else { ensureLoop(); if (!playing && cfg.on && live.length) renderFrame(0); }
    });

    this.setHooks = function (h) { opt = Object.assign({}, opt, h || {}); };
    this.config = (c) => {
      var prevSize = cfg.size;
      Object.assign(cfg, c);
      if (!DM_DENSITY[cfg.density]) cfg.density = 'normal';
      layer.style.opacity = cfg.on ? cfg.op : 0;
      layer.style.visibility = cfg.on ? 'visible' : 'hidden';
      if (cfg.size !== prevSize) {
        for (var i = 0; i < live.length; i++) live[i].dirty = true;
      }
      if (!cfg.on) clearLive();
      else { ensureLoop(); if (!playing) renderFrame(0); }
    };

    function clearLive() {
      stopLoop();
      clearHover();
      recentDedup.clear();
      for (var i = 0; i < live.length; i++) {
        live[i].it = null; live[i].bmp = null; pool.push(live[i]);
      }
      live.length = 0;
      lanes.length = 0;
      if (ctx && W > 0 && H > 0) ctx.clearRect(0, 0, W, H);
      prevMaxY = 0;
    }

    function normalizeItem(x, i, total, d) {
      var hasOffset = typeof x.offsetMs === 'number' && x.offsetMs >= 0;
      return {
        id: x.id ? String(x.id) : '',
        t: hasOffset ? x.offsetMs / 1000 : (i + 0.5) * d / Math.max(1, total) * 0.96,
        offsetMs: hasOffset ? x.offsetMs : Math.round(((i + 0.5) * d / Math.max(1, total) * 0.96) * 1000),
        text: x.text || '',
        likes: Math.max(0, Number(x.likes) || 0),
        liked: !!x.liked,
        isMine: !!x.isMine,
        color: x.color || '#FFFFFF',
        avatar: x.avatar || '',
        native: hasOffset || !!x.id
      };
    }

    this.load = function (list, duration) {
      items = []; next = 0; clearLive();
      list = (list || []).filter((x) => x.text && x.text.length <= 100);
      var d = Math.max(30, duration || 120);
      items = list.map((x, i) => normalizeItem(x, i, list.length, d)).sort((a, b) => a.t - b.t);
    };

    function mergeRawItems(moreList, duration) {
      var valid = (moreList || []).filter((x) => x.text && x.text.length <= 100);
      if (!valid.length) return 0;
      var seen = Object.create(null);
      items.forEach((x) => { seen[x.id ? ('id:' + x.id) : ('t:' + x.offsetMs + ':' + x.text)] = 1; });
      var d = Math.max(30, duration || 120), added = 0;
      var lastFiredT = next > 0 && items[next - 1] ? items[next - 1].t : -1;
      valid.forEach((raw) => {
        var it = normalizeItem(raw, items.length, items.length + valid.length, d);
        var key = it.id ? ('id:' + it.id) : ('t:' + it.offsetMs + ':' + it.text);
        if (seen[key]) return;
        seen[key] = 1;
        self.raw.push(raw);
        items.push(it);
        added++;
      });
      if (added > 0) {
        items.sort((a, b) => a.t - b.t);
        if (lastFiredT >= 0) {
          var idx = items.findIndex((x) => x.t > lastFiredT);
          next = idx < 0 ? items.length : idx;
        }
      }
      return added;
    }

    this.clear = function () { fetchGen++; items = []; next = 0; clearLive(); };
    this.seekKeepLive = function (t) { next = items.findIndex((x) => x.t >= t); if (next < 0) next = items.length; };
    this.seek = function (t, forceClear) {
      var prev = next > 0 && items[next - 1] ? items[next - 1].t : 0;
      next = items.findIndex((x) => x.t >= t);
      if (next < 0) next = items.length;
      if (forceClear || Math.abs(t - prev) > 2.5) clearLive();
    };
    this.setPlaying = function (p) {
      playing = !!p;
      if (playing) ensureLoop();
      else { stopLoop(); if (live.length && cfg.on) renderFrame(0); }
    };
    this.tick = function (t) {
      if (!cfg.on || !playing) return;
      while (next < items.length && items[next].t <= t) {
        if (t - items[next].t < 10) emit(items[next]);
        next++;
      }
    };

    this.push = function (rawItem) {
      if (!rawItem || !rawItem.text) return;
      var it = normalizeItem(rawItem, items.length, items.length + 1, 120);
      it.isMine = true;
      self.raw.push(it);
      if (cfg.on) emit(it, true);
    };

    function isLoggedIn() {
      return typeof opt.isLoggedIn === 'function' ? !!opt.isLoggedIn() : !!LV.loggedIn;
    }

    function laneCanFit(tail, spd, gapPx) {
      if (!tail || !tail.it) return true;
      if (tail.hovered && tail.x + tail.w > 0) return false;
      var right = tail.x + tail.w;
      if (right + gapPx > W) return false;
      if (spd > tail.spd) {
        var tCatch = (W - right - gapPx) / Math.max(0.001, spd - tail.spd);
        var tExit = right / Math.max(0.001, tail.spd);
        if (tCatch < tExit) return false;
      }
      return true;
    }

    function emit(it, force) {
      if (W <= 0 || H <= 0) syncSize();
      if (W <= 0 || H <= 0) return;
      var preset = DM_DENSITY[cfg.density] || DM_DENSITY.normal;
      var now = performance.now();
      if (!force && !it.isMine && cfg.dedup) {
        var norm = String(it.text || '').trim().toLowerCase().replace(/\s+/g, '');
        if (norm) {
          var lastSeen = recentDedup.get(norm);
          if (lastSeen && now - lastSeen < 12000) return;
          for (var li = 0; li < live.length; li++) {
            var ltxt = live[li].it && String(live[li].it.text || '').trim().toLowerCase().replace(/\s+/g, '');
            if (ltxt === norm) return;
          }
          if (recentDedup.size >= 300) {
            recentDedup.forEach(function (ts, k) { if (now - ts >= 12000) recentDedup.delete(k); });
            if (recentDedup.size >= 300) recentDedup.clear();
          }
          recentDedup.set(norm, now);
        }
      }
      if (!force && live.length >= preset.maxLive) return;
      if (!force && preset.minIntervalMs > 0 && lastEmitMs > 0 && now - lastEmitMs < preset.minIntervalMs) return;

      var fontPx = Math.round(20 * cfg.size);
      var bmp = buildBitmap(it, fontPx);
      var w = bmp.logW, h = bmp.logH;
      var lh = Math.max(h + 2, Math.round(34 * cfg.size));
      var n = Math.max(1, Math.floor((H * (cfg.area || 1)) / lh));
      if (lanes.length > n) lanes.length = n;

      var dist = W + w;
      var dur = 8200 / Math.max(0.4, cfg.speed);
      var spd = dist / dur;

      // 自顶向下顺序扫描轨道，匹配 B 站齐头并进的排布节奏
      var chosen = -1;
      for (var idx = 0; idx < n; idx++) {
        if (laneCanFit(lanes[idx], spd, preset.gapPx)) {
          chosen = idx;
          break;
        }
      }
      if (chosen < 0) {
        if (!force && !preset.allowStack) return;
        var minRight = Infinity;
        for (var k = 0; k < n; k++) {
          var tail = lanes[k];
          var r = tail && tail.it ? (tail.x + tail.w) : -Infinity;
          if (r < minRight) { minRight = r; chosen = k; }
        }
        if (chosen < 0) chosen = 0;
      }

      lastEmitMs = now;
      var rec = pool.pop() || {};
      rec.it = it;
      rec.bmp = bmp;
      rec.x = W;
      rec.y = chosen * lh + 6;
      rec.w = w;
      rec.h = h;
      rec.spd = spd;
      rec.lane = chosen;
      rec.hovered = false;
      rec.dirty = false;
      lanes[chosen] = rec;
      live.push(rec);
      ensureLoop();
      if (!playing && force) renderFrame(0);
    }

    /** 拉取本集原生时间轴弹幕（默认返回全集，由上层控制渲染密度，绝不混入评论） */
    this.fetch = async function (seriesId, episodeVid, duration, onFirstPage) {
      var gen = ++fetchGen, firstItems = [];
      var durMs = duration ? Math.round(duration * 1000) : 0;
      var cursor = '', hasMore = false;
      try {
        var dm = await fetchDanmakuFirstPage(seriesId, episodeVid, duration);
        if (gen !== fetchGen) return 0;
        if (dm && Array.isArray(dm.items)) firstItems = dm.items;
        hasMore = !!(dm && dm.hasMore && dm.cursor);
        cursor = (dm && dm.cursor) || '';
      } catch (e) {}
      self.raw = firstItems.slice();
      self.load(firstItems, duration);
      if (typeof onFirstPage === 'function') onFirstPage(items.length);

      if (hasMore && cursor && gen === fetchGen) {
        (async function () {
          var pages = 0, emptyStreak = 0;
          while (hasMore && cursor && gen === fetchGen && pages < 15 && self.raw.length < 2000) {
            pages++;
            await new Promise((r) => setTimeout(r, 80));
            if (gen !== fetchGen) return;
            try {
              var nextPage = await LV.api('/api/danmaku', {
                query: { id: seriesId, ep: episodeVid, durationMs: durMs, count: 200, cursor: cursor }
              });
              if (gen !== fetchGen) return;
              var arr = (nextPage && Array.isArray(nextPage.items)) ? nextPage.items : [];
              if (arr.length) { emptyStreak = 0; mergeRawItems(arr, duration); }
              else emptyStreak++;
              hasMore = !!(nextPage && nextPage.hasMore && nextPage.cursor);
              cursor = (nextPage && nextPage.cursor) || '';
              if (emptyStreak >= 4) break;
            } catch (e) {
              break;
            }
          }
        })();
      }
      return items.length;
    };
  };

  LV.Danmaku.preload = function (seriesId, episodeVid, duration) {
    return fetchDanmakuFirstPage(seriesId, episodeVid, duration).catch(function () {});
  };

  // ------------------------------------------------------------ 播放进度上报
  // 只写本站的本地播放记录库（服务端再由后台上传器批量交给红果），不直接触达上游。
  // 播放中每 15 秒记一次位置；暂停 / 切集 / 关闭时带 final，服务端几秒后批量上传。
  // 任何情况下两次发送至少隔 3 秒，位置没变不发——防止出错重试时变成每秒几次的风暴。
  LV.Reporter = function () {
    var cur = null, timer = 0, last = -1, sentAt = 0, pend = 0, queue = Promise.resolve();
    function send(final) {
      if (!cur) return queue;
      var pos = Math.round(cur.pos() * 1000);
      if (!Number.isFinite(pos)) return queue;
      if (Math.abs(pos - last) < 1000 && !(final && !cur.finalSent)) return queue;
      var now = Date.now(), wait = final ? 0 : 3000 - (now - sentAt);
      if (wait > 0) { clearTimeout(pend); var c = cur; pend = setTimeout(function () { if (cur === c) send(final); }, wait); return queue; }
      last = pos; sentAt = now; cur.finalSent = !!final;
      var body = { id: cur.id, vid: cur.vid, index: cur.index, pos: Math.max(0, pos), final: !!final };
      if (cur.meta) { body.title = cur.meta.title; body.cover = cur.meta.cover; body.episodeCount = cur.meta.episodeCount; }
      // Keep reports in viewing order, even when a previous request is slow.
      queue = queue.catch(function () {}).then(function () { return LV.api('/api/progress', { body: body, keepalive: true }); });
      queue.catch(function () {});
      return queue;
    }
    this.start = function (id, vid, index, pos, meta) { this.stop(); cur = { id: id, vid: vid, index: index, pos: pos, meta:meta }; last = -1; send(false); timer = setInterval(() => send(false), 15000); };
    this.flush = () => send(true);
    this.stop = function () { clearInterval(timer); clearTimeout(pend); var saved = queue; if (cur) { sentAt = 0; saved = send(true); } cur = null; return saved; };
    var self = this;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') self.flush(); });
    window.addEventListener('pagehide', () => self.flush());
  };

  // ------------------------------------------------------------ 登录（扫码 / 手机号）
  LV.mountLogin = function (host, onDone, onClose) {
    var brand = (LV.caps && LV.caps.desktop) ? '绿果PC' : '绿果WEB';
    host.innerHTML = '<div class="login"><div class="panel">' + (onClose ? '<button class="lclose" aria-label="关闭">' + ic('close') + '</button>' : '') + '<img class="logo" src="' + LV.apiUrl('/shared/logo.png') + '" alt="">' +
      '<h1>' + brand + '</h1>' +
      '<div class="ltabs" role="tablist"><button type="button" class="on" data-ltab="qr">扫码登录</button><button type="button" data-ltab="phone">手机号登录</button></div>' +
      '<div class="login-qr"><p>用手机红果 App 扫码登录<br>收藏与观看进度自动同步</p><div class="qr"><div class="qr-skeleton" role="status" aria-label="正在生成二维码"><svg viewBox="0 0 160 160" aria-hidden="true"><path fill-rule="evenodd" d="M12 12h42v42H12zM19 19v28h28V19zM106 12h42v42h-42zM113 19v28h28V19zM12 106h42v42H12zM19 113v28h28v-28z"/><path d="M26 26h14v14H26zM120 26h14v14h-14zM26 120h14v14H26zM66 12h8v8h-8zM80 12h8v8h-8zM66 26h8v8h-8zM80 40h8v8h-8zM66 54h8v8h-8zM94 54h8v8h-8zM66 68h8v8h-8zM80 68h8v8h-8zM94 68h8v8h-8zM108 68h8v8h-8zM122 68h8v8h-8zM136 68h8v8h-8zM66 82h8v8h-8zM94 82h8v8h-8zM122 82h8v8h-8zM66 96h8v8h-8zM80 96h8v8h-8zM94 96h8v8h-8zM108 96h8v8h-8zM136 96h8v8h-8zM66 110h8v8h-8zM80 124h8v8h-8zM94 110h8v8h-8zM108 124h8v8h-8zM122 110h8v8h-8zM136 124h8v8h-8zM66 138h8v8h-8zM94 138h8v8h-8zM108 138h8v8h-8zM136 138h8v8h-8z"/></svg></div><img alt="" hidden><div class="veil"></div></div>' +
      '<div class="qr-meta"><div class="count" aria-live="polite">正在生成二维码</div><button class="qr-refresh" type="button" aria-label="刷新二维码">' + ic('refresh') + '<span>刷新二维码</span></button></div></div>' +
      '<div class="login-phone" hidden><p id="lp-sub">输入红果账号绑定的手机号验证码登录</p><div id="lp-step-form" class="lform">' +
      '<input id="lp-phone" class="lfield" type="tel" inputmode="numeric" maxlength="11" autocomplete="tel" placeholder="请输入手机号">' +
      '<div class="lrow"><input id="lp-code" class="lfield" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="短信验证码"><button id="lp-send" class="lbtn" type="button">获取验证码</button></div>' +
      '<button id="lp-go" class="lbtn primary" type="button">登录</button>' +
      '</div><div id="lp-mfa" class="lmfa" hidden><div class="lmfa-hd">短信安全验证</div><p class="lmfa-tip">请使用本机号码发送以下短信内容至指定号码，发送完成后点击确认</p><div class="lmfa-rows"><div class="lmfa-row"><span>收件号码</span><code id="lp-mfa-num"></code></div><div class="lmfa-row"><span>短信内容</span><code id="lp-mfa-content"></code></div></div><button id="lp-verify" class="lbtn primary" type="button">我已发送短信，确认登录</button><button id="lp-mfa-back" class="lbtn" type="button">返回验证码登录</button></div>' +
      '</div><div class="hint"></div></div></div>';

    var qrPane = $('.login-qr', host), phonePane = $('.login-phone', host), tabBtns = $$('[data-ltab]', host);
    var img = $('.qr img', host), skeleton = $('.qr-skeleton', host), veil = $('.veil', host), hint = $('.hint', host), count = $('.count', host), refresh = $('.qr-refresh', host);
    var phoneSub = $('#lp-sub', host), phoneStepForm = $('#lp-step-form', host), phoneIn = $('#lp-phone', host), codeIn = $('#lp-code', host), sendBtn = $('#lp-send', host), goBtn = $('#lp-go', host), mfaBox = $('#lp-mfa', host), mfaNum = $('#lp-mfa-num', host), mfaContent = $('#lp-mfa-content', host), verifyBtn = $('#lp-verify', host), mfaBackBtn = $('#lp-mfa-back', host);
    var alive = true, expires = 0, polling = 0, tick = 0, failures = 0, generation = 0, mode = 'qr';
    var phoneSid = '', countdownTimer = 0, countdownLeft = 0;

    function setHint(text, ok) {
      hint.className = ok ? 'hint ok' : 'hint';
      hint.textContent = text || '';
    }
    function stopQr() {
      generation++;
      img.onload = img.onerror = null;
      clearTimeout(polling);
      clearInterval(tick);
    }
    async function startQr() {
      if (!alive || mode !== 'qr') return;
      var gen = ++generation;
      clearTimeout(polling); clearInterval(tick);
      veil.className = 'veil'; veil.textContent = ''; veil.onclick = null;
      skeleton.hidden = false; img.hidden = true; img.removeAttribute('src');
      refresh.disabled = true; count.textContent = '正在生成二维码';
      setHint('');
      try {
        var r = await LV.api('/api/login/start', { body: {} });
        if (!alive || gen !== generation) return;
        expires = r.expiresAt; failures = 0;
        img.onload = function () {
          if (!alive || gen !== generation) return;
          img.hidden = false; skeleton.hidden = true; refresh.disabled = false;
        };
        img.onerror = function () {
          if (!alive || gen !== generation) return;
          refresh.disabled = false; veil.textContent = '二维码加载失败，请刷新重试'; veil.className = 'veil on';
          veil.onclick = startQr;
        };
        img.src = r.qr;
        if (img.complete && img.naturalWidth > 0) img.onload();
        tick = setInterval(function () {
          var left = Math.round((expires - Date.now()) / 1000);
          count.textContent = left > 0 ? '二维码 ' + left + ' 秒后失效' : '';
          if (left <= -1) startQr();
        }, 500);
        poll(gen);
      } catch (e) {
        if (!alive || gen !== generation) return;
        refresh.disabled = false; veil.textContent = '二维码获取失败，请刷新重试'; veil.className = 'veil on'; veil.onclick = startQr;
      }
    }
    async function poll(gen) {
      if (!alive || gen !== generation) return;
      try {
        var r = await LV.api('/api/login/poll');
        if (!alive || gen !== generation) return;
        if (r.state === 'confirmed') { setHint('登录成功', true); alive = false; clearInterval(tick); setTimeout(onDone, 350); return; }
        if (r.state === 'scanned') setHint('已扫码，请在手机上确认', true);
        else if (r.state === 'canceled') { setHint('已取消，正在刷新二维码'); return startQr(); }
        else if (r.state === 'expired') return startQr();
        else setHint('');
        failures = 0;
      } catch (e) { if (++failures > 4) { setHint(e.message); return startQr(); } }
      if (alive && gen === generation) polling = setTimeout(function () { poll(gen); }, 1600);
    }

    function updateSendBtn() {
      if (!sendBtn) return;
      if (countdownLeft > 0) {
        sendBtn.disabled = true;
        sendBtn.textContent = countdownLeft + 's';
      } else {
        sendBtn.disabled = false;
        sendBtn.textContent = '获取验证码';
      }
    }
    function startCountdown() {
      clearInterval(countdownTimer);
      countdownLeft = 60;
      updateSendBtn();
      countdownTimer = setInterval(function () {
        countdownLeft--;
        updateSendBtn();
        if (countdownLeft <= 0) clearInterval(countdownTimer);
      }, 1000);
    }

    function showMfaStep(number, content) {
      if (phoneSub) phoneSub.hidden = true;
      if (phoneStepForm) phoneStepForm.hidden = true;
      if (mfaNum) mfaNum.textContent = number || '';
      if (mfaContent) mfaContent.textContent = content || '';
      mfaBox.hidden = false;
    }
    function hideMfaStep() {
      mfaBox.hidden = true;
      if (phoneSub) phoneSub.hidden = false;
      if (phoneStepForm) phoneStepForm.hidden = false;
    }

    sendBtn.onclick = async function () {
      var phone = (phoneIn.value || '').trim();
      if (!/^1\d{10}$/.test(phone)) { setHint('请输入正确的 11 位手机号'); phoneIn.focus(); return; }
      sendBtn.disabled = true;
      setHint('正在发送验证码…');
      try {
        var r = await LV.api('/api/login/phone/send', { body: { phone: phone, sessionId: phoneSid } });
        if (!alive) return;
        phoneSid = r.sessionId || phoneSid;
        hideMfaStep();
        setHint('验证码已发送，请注意查收', true);
        startCountdown();
        codeIn.focus();
      } catch (e) {
        if (!alive) return;
        setHint(e.message || '发送验证码失败');
        updateSendBtn();
      }
    };

    async function finishPhoneResult(r) {
      if (!alive) return;
      if (r && r.status === 'ok') {
        setHint('登录成功', true);
        alive = false;
        clearInterval(countdownTimer);
        setTimeout(onDone, 300);
        return;
      }
      if (r && r.status === 'mfa') {
        showMfaStep(r.number, r.content);
        setHint('');
        return;
      }
      setHint('暂未检测到验证结果，请稍后重试');
    }

    if (mfaBackBtn) {
      mfaBackBtn.onclick = function () {
        hideMfaStep();
        setHint('');
        codeIn.focus();
      };
    }

    goBtn.onclick = async function () {
      var phone = (phoneIn.value || '').trim();
      var code = (codeIn.value || '').trim();
      if (!phoneSid) { setHint('请先获取短信验证码'); return; }
      if (!/^1\d{10}$/.test(phone)) { setHint('请输入正确的 11 位手机号'); return; }
      if (!code) { setHint('请输入短信验证码'); codeIn.focus(); return; }
      goBtn.disabled = true;
      setHint('正在登录…');
      try {
        var r = await LV.api('/api/login/phone/login', { body: { sessionId: phoneSid, code: code } });
        await finishPhoneResult(r);
      } catch (e) {
        if (alive) setHint(e.message || '登录失败');
      } finally {
        if (alive) goBtn.disabled = false;
      }
    };

    verifyBtn.onclick = async function () {
      if (!phoneSid) return;
      verifyBtn.disabled = true;
      setHint('正在校验登录状态…');
      try {
        var r = await LV.api('/api/login/phone/verify', { body: { sessionId: phoneSid } });
        await finishPhoneResult(r);
      } catch (e) {
        if (alive) setHint(e.message || '验证失败');
      } finally {
        if (alive) verifyBtn.disabled = false;
      }
    };

    tabBtns.forEach(function (btn) {
      btn.onclick = function () {
        var next = btn.dataset.ltab;
        if (next === mode) return;
        mode = next;
        tabBtns.forEach(function (b) { b.classList.toggle('on', b.dataset.ltab === mode); });
        qrPane.hidden = mode !== 'qr';
        phonePane.hidden = mode !== 'phone';
        setHint('');
        if (mode === 'qr') startQr();
        else { stopQr(); hideMfaStep(); phoneIn.focus(); }
      };
    });

    refresh.onclick = startQr;
    var esc = null;
    var stop = function () {
      alive = false;
      stopQr();
      clearInterval(countdownTimer);
      if (esc) { document.removeEventListener('keydown', esc); esc = null; }
    };
    var cb = $('.lclose', host);
    var close = function () { var l = $('.login', host); stop(); if (!l) return onClose(); l.classList.add('out'); setTimeout(function () { host.innerHTML = ''; }, 260); onClose(); };
    if (cb) cb.onclick = close;
    var lg = $('.login', host);
    if (onClose && lg) { lg.addEventListener('mousedown', function (e) { if (e.target === lg) close(); }); esc = function (e) { if (e.key === 'Escape' && host.firstChild) close(); }; document.addEventListener('keydown', esc); }
    startQr();
    return stop;
  };

  // ------------------------------------------------------------ 杂项
  LV.group = function (n, size) { var g = []; for (var i = 0; i < n; i += size) g.push([i + 1, Math.min(n, i + size)]); return g; };
  LV.debounce = (fn, ms) => { var t; return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(() => fn.apply(s, a), ms); }; };
  // 页面转场：由视图容器 CSS 过渡，避免全页快照残影与白屏闪烁
  LV.vt = function (fn) {
    return fn();
  };
})();
