/* 觅食 · 界面、地图、数据存取（依赖 engine.js 暴露的 window.FoodEngine） */
(function () {
  'use strict';
  const E = window.FoodEngine;
  if (!E) { document.body.innerHTML = '<p style="padding:20px">engine.js 没有加载成功。</p>'; return; }

  const CUISINES = ['川菜', '湘菜', '粤菜', '火锅', '烧烤', '日料', '韩餐', '西餐', '东南亚', '西北', '面食', '小吃', '海鲜', '素食', '咖啡', '甜品'];
  const FLAVORS = ['辣', '清淡', '重口', '甜', '酸', '鲜'];
  const PLATFORMS = ['小红书', '抖音', '大众点评', '美团', 'B站视频', '头条网友', '朋友推荐', '其他'];
  const KEY = {
    profile: 'fd.profile', radius: 'fd.radius', manual: 'fd.manual', reviews: 'fd.reviews',
    center: 'fd.center', amapKey: 'fd.amapKey', searchProvider: 'fd.searchProvider', searchKey: 'fd.searchKey',
  };
  // 浏览器可直接调用的搜索 API（都已验证支持跨域 CORS）：用它们搜被收录的小红书/抖音/点评/美团页面
  const SEARCH_API = {
    bocha: 'https://api.bochaai.com/v1/web-search',
    serper: 'https://google.serper.dev/search',
  };
  const LOCAL_CONFIG = window.FOOD_FINDER_CONFIG || {};
  // 分数颜色分档：≥85 深绿 / ≥70 绿 / ≥55 橙 / ≥40 黄 / 其余灰
  const scoreTier = (s) => s >= 85 ? 't85' : s >= 70 ? 't70' : s >= 55 ? 't55' : s >= 40 ? 't40' : 't0';
  // 默认中心 / 示例数据用 WGS-84 书写，统一转成地图坐标（GCJ-02，与高德瓦片对齐）
  const DEMO_CENTER = E.wgsToGcj(30.6586, 104.0648); // 成都市中心附近
  const AMAP_ERR = {
    INVALID_USER_KEY: 'Key 无效，检查是否复制完整',
    USERKEY_PLAT_NOMATCH: 'Key 类型不对，请到高德控制台创建「Web服务」平台的 Key',
    INVALID_PARAMS: '请求参数有误',
    DAILY_QUERY_OVER_LIMIT: '今日免费调用量用完了，明天再试',
    ACCESS_TOO_FREQUENT: '请求太频繁，稍等一下再试',
    SERVICE_NOT_AVAILABLE: '高德服务暂时不可用',
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* 隐私模式等忽略 */ } },
  };
  const haversine = (lat1, lon1, lat2, lon2) => {
    const R = 6371000, t = Math.PI / 180;
    const dLat = (lat2 - lat1) * t, dLon = (lon2 - lon1) * t;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * t) * Math.cos(lat2 * t) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  };
  const fmtDist = (m) => m < 1000 ? Math.round(m) + 'm' : (m / 1000).toFixed(1) + 'km';

  /* =========================================================
     状态
     ========================================================= */
  const state = {
    profile: Object.assign({ likedCuisines: [], likedFlavors: [], dislikes: [], budget: 0 }, store.get(KEY.profile, {})),
    center: store.get(KEY.center, { lat: DEMO_CENTER.lat, lon: DEMO_CENTER.lon }),
    radius: store.get(KEY.radius, 1500),
    amapKey: String(store.get(KEY.amapKey, '') || LOCAL_CONFIG.amapKey || '').trim(),
    amap: [],
    manual: store.get(KEY.manual, []),
    reviews: store.get(KEY.reviews, {}),
    pois: [],
    selectedId: null,
    expanded: {},
    searchProvider: store.get(KEY.searchProvider, '') || '',
    searchKey: String(store.get(KEY.searchKey, '') || '').trim(),
    autoLoading: {},
    autoCache: {},
    loading: false,
  };
  let pendingAutoId = null;

  // 支持 https://.../#key=你的Key 一次性保存到本机浏览器（不写进代码/仓库）
  (function applyHashKey() {
    try {
      const m = location.hash.match(/(?:^#|&)key=([^&]+)/);
      if (!m) return;
      const k = decodeURIComponent(m[1]).trim();
      if (k) {
        state.amapKey = k;
        store.set(KEY.amapKey, k);
        history.replaceState(null, '', location.pathname + location.search);
      }
    } catch (_) {}
  })();

  /* =========================================================
     迷你地图（无第三方依赖：高德瓦片 + 自绘标记；坐标为 GCJ-02）
     ========================================================= */
  class MiniMap {
    constructor(el) {
      this.el = el;
      el.innerHTML = '<canvas class="tiles"></canvas><div class="markers"></div><div class="crosshair"></div>';
      this.canvas = $('canvas', el);
      this.ctx = this.canvas.getContext('2d');
      this.markerLayer = $('.markers', el);
      this.center = { lat: DEMO_CENTER.lat, lon: DEMO_CENTER.lon };
      this.zoom = 15;
      this.tiles = new Map();
      this.markers = [];
      this.markerEls = {};
      this.w = 1; this.h = 1; this.dpr = 1;
      this.view = { left: 0, top: 0 };
      this.onClick = null;
      this.onMarkerClick = null;
      this.onUserMove = null;
      this._moveTimer = 0;
      this.raf = 0;
      this.bind();
      if (window.ResizeObserver) new ResizeObserver(() => this.resize()).observe(el);
      window.addEventListener('resize', () => this.resize());
      this.resize();
    }

    resize() {
      const r = this.el.getBoundingClientRect();
      this.w = Math.max(1, r.width);
      this.h = Math.max(1, r.height);
      const dpr = window.devicePixelRatio || 1;
      this.dpr = dpr;
      this.canvas.width = Math.round(this.w * dpr);
      this.canvas.height = Math.round(this.h * dpr);
      this.canvas.style.width = this.w + 'px';
      this.canvas.style.height = this.h + 'px';
      this.draw();
    }

    project(lat, lon) {
      const n = 256 * Math.pow(2, this.zoom);
      const x = (lon + 180) / 360 * n;
      const s = Math.sin(lat * Math.PI / 180);
      const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
      return { x, y };
    }

    unproject(x, y) {
      const n = 256 * Math.pow(2, this.zoom);
      const lon = x / n * 360 - 180;
      const lat = (360 / Math.PI) * Math.atan(Math.exp((0.5 - y / n) * 2 * Math.PI)) - 90;
      return { lat, lon };
    }

    setView(lat, lon, zoom) {
      this.center = { lat, lon };
      if (zoom) this.zoom = clamp(Math.round(zoom), 3, 19);
      this.render();
    }

    zoomBy(delta) {
      const nz = clamp(this.zoom + delta, 3, 19);
      if (nz === this.zoom) return;
      this.zoom = nz;
      this.render();
    }

    // 用户拖动/滚轮缩放后，把地图中心同步给外层（作为新的搜索中心）
    notifyMove() {
      if (this.onUserMove) this.onUserMove(this.center.lat, this.center.lon);
    }

    setMarkers(list) {
      this.markers = list || [];
      this.render();
    }

    render() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
    }

    draw() {
      const ctx = this.ctx;
      const { w, h, dpr } = this;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#eef0ec';
      ctx.fillRect(0, 0, w, h);

      const c = this.project(this.center.lat, this.center.lon);
      const left = c.x - w / 2;
      const top = c.y - h / 2;
      this.view = { left, top };
      const nTiles = Math.pow(2, this.zoom);
      const x0 = Math.floor(left / 256), x1 = Math.floor((left + w) / 256);
      const y0 = Math.floor(top / 256), y1 = Math.floor((top + h) / 256);
      for (let ty = Math.max(0, y0); ty <= Math.min(nTiles - 1, y1); ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const tw = ((tx % nTiles) + nTiles) % nTiles;
          const key = this.zoom + '/' + tw + '/' + ty;
          let tile = this.tiles.get(key);
          if (!tile) {
            tile = { loaded: false, img: new Image() };
            tile.img.onload = () => { tile.loaded = true; this.render(); };
            tile.img.src = 'https://webrd0' + (((tw + ty) % 4) + 1) + '.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=' + tw + '&y=' + ty + '&z=' + this.zoom;
            this.tiles.set(key, tile);
          }
          if (tile.loaded) ctx.drawImage(tile.img, Math.round(tx * 256 - left), Math.round(ty * 256 - top));
        }
      }
      this.drawMarkers();
    }

    drawMarkers() {
      const { left, top } = this.view;
      const alive = new Set();
      this.markers.forEach(m => {
        alive.add(m.id);
        let wrap = this.markerEls[m.id];
        if (!wrap) {
          wrap = document.createElement('div');
          wrap.className = 'mk';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pin';
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (this.onMarkerClick) this.onMarkerClick(m.id);
          });
          wrap.appendChild(btn);
          this.markerLayer.appendChild(wrap);
          this.markerEls[m.id] = wrap;
        }
        const p = this.project(m.lat, m.lon);
        wrap.style.transform = 'translate(' + Math.round(p.x - left) + 'px,' + Math.round(p.y - top) + 'px)';
        const btn = wrap.firstChild;
        btn.textContent = m.label;
        btn.title = m.title || '';
        btn.className = 'pin ' + (m.cls || '') + (m.selected ? ' sel' : '');
      });
      Object.keys(this.markerEls).forEach(id => {
        if (!alive.has(id)) { this.markerEls[id].remove(); delete this.markerEls[id]; }
      });
    }

    bind() {
      let drag = null;
      this.el.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.pin') || e.target.closest('.mapctrl')) return;
        const c = this.project(this.center.lat, this.center.lon);
        drag = { sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY, moved: false, wx: c.x, wy: c.y };
        try { this.el.setPointerCapture(e.pointerId); } catch (_) {}
      });
      this.el.addEventListener('pointermove', (e) => {
        if (!drag) return;
        if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) drag.moved = true;
        if (!drag.moved) return;
        drag.cx = e.clientX; drag.cy = e.clientY;
        this.center = this.unproject(drag.wx - (drag.cx - drag.sx), drag.wy - (drag.cy - drag.sy));
        this.render();
      });
      const endDrag = (e) => {
        if (!drag) return;
        const d = drag; drag = null;
        if (d.moved) { this.notifyMove(); return; }
        const rect = this.el.getBoundingClientRect();
        const c = this.project(this.center.lat, this.center.lon);
        const ll = this.unproject(c.x - this.w / 2 + (e.clientX - rect.left), c.y - this.h / 2 + (e.clientY - rect.top));
        if (this.onClick) this.onClick(ll.lat, ll.lon);
      };
      this.el.addEventListener('pointerup', endDrag);
      this.el.addEventListener('pointercancel', () => { drag = null; });
      this.el.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = this.el.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        const cp = this.project(this.center.lat, this.center.lon);
        const anchor = this.unproject(cp.x - this.w / 2 + mx, cp.y - this.h / 2 + my);
        const nz = clamp(this.zoom + (e.deltaY < 0 ? 1 : -1), 3, 19);
        if (nz === this.zoom) return;
        this.zoom = nz;
        const np = this.project(anchor.lat, anchor.lon);
        this.center = this.unproject(np.x - mx + this.w / 2, np.y - my + this.h / 2);
        this.render();
        clearTimeout(this._moveTimer);
        this._moveTimer = setTimeout(() => this.notifyMove(), 250);
      }, { passive: false });
    }
  }

  /* =========================================================
     POI 转换
     ========================================================= */
  function amapToPoi(p) {
    const loc = String(p.location || '').split(',');
    const lon = parseFloat(loc[0]), lat = parseFloat(loc[1]);
    if (!p.name || isNaN(lat) || isNaN(lon)) return null;
    const typeWords = String(p.type || '').split(';').join(' ');
    const cuisines = E.detectTags(p.name + ' ' + typeWords);
    CUISINES.forEach(c => { if (typeWords.includes(c) && !cuisines.includes(c)) cuisines.push(c); });
    // 只取高德的店名/类型/位置（+ 参考人均用于预算），不用高德评分或推荐排序
    const biz = p.biz_ext || {};
    const cost = parseFloat(biz.cost);
    const typeParts = String(p.type || '').split(';').filter(Boolean);
    return {
      id: 'amap:' + p.id,
      name: String(p.name),
      lat, lon,
      cuisines,
      price: isNaN(cost) || cost <= 0 ? undefined : Math.round(cost),
      address: typeof p.address === 'string' ? p.address : '',
      source: 'amap',
      manual: false,
      amenityLabel: typeParts[1] || '餐厅',
    };
  }

  function toPoi(m) {
    const cuisines = E.detectTags([m.cuisineText, m.name].filter(Boolean).join(' '));
    String(m.cuisineText || '').split(/[,，、/\s]+/).forEach(s => {
      s = s.trim();
      if ((CUISINES.includes(s) || FLAVORS.includes(s)) && !cuisines.includes(s)) cuisines.push(s);
    });
    return {
      id: m.id, name: m.name, lat: m.lat, lon: m.lon,
      cuisines, price: m.price, address: m.address || '',
      source: m.demo ? 'demo' : 'manual', manual: true, demo: !!m.demo,
      amenityLabel: '手记店铺',
    };
  }

  /* =========================================================
     地图 & 标记
     ========================================================= */
  const map = new MiniMap($('#map'));
  const resultsEl = $('#results');
  const statusEl = $('#status');
  const setStatus = (t) => { statusEl.textContent = t; };

  function setCenter(lat, lon, zoom) {
    state.center = { lat, lon };
    store.set(KEY.center, state.center);
    map.setView(lat, lon, zoom || map.zoom);
    rerank();
  }

  map.onClick = (lat, lon) => {
    setCenter(lat, lon);
    setStatus('搜索中心已设在地图上选中的位置（' + lat.toFixed(4) + ', ' + lon.toFixed(4) + '），并已记住。点“搜索附近美食”，或直接“手动添加店铺”。');
  };

  // 拖动/滚轮缩放地图：地图中心就是搜索中心，实时保存到本机（下次打开仍在这里）
  map.onUserMove = (lat, lon) => {
    state.center = { lat, lon };
    store.set(KEY.center, state.center);
    setStatus('搜索中心已移到地图中心（已记住，下次打开还是这里）。点“搜索附近美食”按这个位置查。');
  };

  function selectPoi(id, scroll) {
    state.selectedId = id;
    renderResults();
    syncMarkers();
    const item = state.pois.find(x => x.poi.id === id);
    if (!item) return;
    if (scroll) {
      const card = [...resultsEl.querySelectorAll('.card')].find(c => c.dataset.id === id);
      if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    const cp = map.project(map.center.lat, map.center.lon);
    const mp = map.project(item.poi.lat, item.poi.lon);
    const sx = mp.x - cp.x + map.w / 2, sy = mp.y - cp.y + map.h / 2;
    if (sx < 30 || sy < 30 || sx > map.w - 30 || sy > map.h - 30) {
      // 自动平移到这家店时，搜索中心跟随地图中心一起更新，避免准星和实际搜索位置不一致
      state.center = { lat: item.poi.lat, lon: item.poi.lon };
      store.set(KEY.center, state.center);
      map.setView(item.poi.lat, item.poi.lon, map.zoom);
    }
  }

  map.onMarkerClick = (id) => selectPoi(id, true);

  function syncMarkers() {
    map.setMarkers(state.pois.map(x => ({
      id: x.poi.id,
      lat: x.poi.lat,
      lon: x.poi.lon,
      label: String(x.info.score),
      title: x.poi.name + ' · ' + x.info.score + ' 分',
      cls: scoreTier(x.info.score),
      selected: x.poi.id === state.selectedId,
    })));
  }

  /* =========================================================
     口味面板 & 数据源设置
     ========================================================= */
  function renderProfile() {
    const chip = (label, on) => '<button type="button" class="chip' + (on ? ' on' : '') + '" data-tag="' + esc(label) + '">' + esc(label) + '</button>';
    $('#likeCuisines').innerHTML = CUISINES.map(c => chip(c, state.profile.likedCuisines.includes(c))).join('');
    $('#likeFlavors').innerHTML = FLAVORS.map(c => chip(c, state.profile.likedFlavors.includes(c))).join('');
    $('#budget').value = state.profile.budget || '';
    $('#dislikes').value = (state.profile.dislikes || []).join('、');
    $('#radius').value = String(state.radius);
  }

  const saveProfile = () => store.set(KEY.profile, state.profile);

  const keyStateEl = $('#keyState');
  const amapKeyInput = $('#amapKey');
  function renderKeyState() {
    amapKeyInput.value = state.amapKey;
    keyStateEl.textContent = state.amapKey ? '已设置' : '未设置';
  }
  amapKeyInput.addEventListener('input', () => {
    state.amapKey = amapKeyInput.value.trim();
    store.set(KEY.amapKey, state.amapKey);
    keyStateEl.textContent = state.amapKey ? '已设置' : '未设置';
  });

  const searchProviderEl = $('#searchProvider');
  const searchKeyEl = $('#searchKey');
  function renderSearchSettings() {
    searchProviderEl.value = state.searchProvider || '';
    searchKeyEl.value = state.searchKey || '';
  }
  searchProviderEl.addEventListener('change', () => {
    state.searchProvider = searchProviderEl.value;
    store.set(KEY.searchProvider, state.searchProvider);
  });
  searchKeyEl.addEventListener('input', () => {
    state.searchKey = searchKeyEl.value.trim();
    store.set(KEY.searchKey, state.searchKey);
  });

  document.addEventListener('click', (e) => {
    const chipEl = e.target.closest('.chip[data-tag]');
    if (!chipEl) return;
    const box = chipEl.closest('#likeCuisines, #likeFlavors');
    if (!box) return;
    const key = box.id === 'likeCuisines' ? 'likedCuisines' : 'likedFlavors';
    const tag = chipEl.dataset.tag;
    const arr = state.profile[key];
    const i = arr.indexOf(tag);
    if (i >= 0) arr.splice(i, 1); else arr.push(tag);
    chipEl.classList.toggle('on');
    saveProfile();
    rerank();
  });

  $('#budget').addEventListener('input', (e) => {
    const v = parseInt(e.target.value, 10);
    state.profile.budget = isNaN(v) || v < 0 ? 0 : v;
    saveProfile();
    rerank();
  });

  $('#dislikes').addEventListener('change', (e) => {
    state.profile.dislikes = e.target.value.split(/[,，、;；\s]+/).map(s => s.trim()).filter(Boolean);
    saveProfile();
    rerank();
  });

  $('#radius').addEventListener('change', (e) => {
    state.radius = parseInt(e.target.value, 10) || 1500;
    store.set(KEY.radius, state.radius);
    rerank();
    if (state.amap.length) setStatus('搜索半径已改为 ' + state.radius + ' 米，点“搜索附近美食”按新半径重新查询。');
  });

  /* =========================================================
     排序与渲染
     ========================================================= */
  function rerank() {
    const center = state.center;
    const list = [];
    const all = state.amap.concat(state.manual.map(toPoi));
    all.forEach(poi => {
      const distance = haversine(center.lat, center.lon, poi.lat, poi.lon);
      if (distance > state.radius * 1.05) return;
      const reviews = state.reviews[poi.id] || [];
      const info = E.scorePOI(poi, state.profile, reviews, { distance, radius: state.radius });
      list.push({ poi, distance, reviews, info });
    });
    list.sort((a, b) => b.info.score - a.info.score || a.distance - b.distance);
    state.pois = list;
    if (state.selectedId && !list.some(x => x.poi.id === state.selectedId)) state.selectedId = null;
    renderResults();
    syncMarkers();
  }

  function reviewFormHtml(id) {
    return '<form class="review-form" data-id="' + esc(id) + '">' +
      '<div class="rf-row">' +
      '<select name="platform">' + PLATFORMS.map(p => '<option value="' + p + '">' + p + '</option>').join('') + '</select>' +
      '<input name="url" placeholder="链接（选填）">' +
      '</div>' +
      '<textarea name="text" rows="2" required placeholder="粘贴分享文案，或写下你自己的评价"></textarea>' +
      '<button type="submit" class="btn sm primary">保存评价并重新排序</button>' +
      '</form>';
  }

  function cardHtml(item) {
    const { poi, distance, reviews, info } = item;
    const cls = scoreTier(info.score);
    const selected = state.selectedId === poi.id;
    const expanded = !!state.expanded[poi.id];
    const cuis = (poi.cuisines || []).filter(t => CUISINES.includes(t)).slice(0, 3);
    const metaBits = [];
    if (cuis.length) metaBits.push(cuis.join(' / '));
    else if (poi.amenityLabel) metaBits.push(poi.amenityLabel);
    metaBits.push('距你 ' + fmtDist(distance));
    if (typeof poi.price === 'number' && poi.price > 0) metaBits.push('参考人均 ¥' + poi.price);
    if (reviews.length) metaBits.push('平台评价 ' + reviews.length + ' 条');
    const source = poi.source === 'amap' ? '高德候选' : poi.demo ? '示例' : '手记';
    const q = encodeURIComponent(poi.name);
    const platformLinks = [
      ['小红书', 'https://www.xiaohongshu.com/search_result?keyword=' + q],
      ['抖音', 'https://www.douyin.com/search/' + q],
      ['大众点评', 'https://www.dianping.com/search/keyword/0/0_' + q],
    ].map(([label, href]) => '<a class="btn sm link" href="' + href + '" target="_blank" rel="noopener" title="在' + label + '搜索「' + esc(poi.name) + '」">' + label + ' ↗</a>').join('');

    const reasonsHtml = info.reasons.map(r => '<span class="reason ' + r.kind + '">' + esc(r.text) + '</span>').join('');
    let summaryHtml = '';
    if (reviews.length) {
      const sum = E.summarize(reviews);
      const parts = ['关键词：<b>' + (sum.keywords.length ? esc(sum.keywords.join(' · ')) : '暂无') + '</b>'];
      if (sum.warnings.length) parts.push('<span class="warn">差评词：' + esc(sum.warnings.join(' · ')) + '</span>');
      parts.push('好评词 ' + sum.posTotal + ' / 差评词 ' + sum.negTotal);
      summaryHtml = '<div class="summary">' + parts.join('　') + '</div>';
    }
    const autoLoading = !!state.autoLoading[poi.id];
    const autoBtn = '<button type="button" class="btn sm primary" data-action="auto-fetch" data-id="' + esc(poi.id) + '"' +
      (autoLoading ? ' disabled' : '') +
      ' title="自动搜索小红书/抖音/大众点评/美团被收录的页面，并总结关键词与分数（需要搜索 API Key）">' + (autoLoading ? '搜索中…' : '自动搜平台评价') + '</button>';
    let reviewsHtml = '';
    if (reviews.length) {
      reviewsHtml = '<div class="reviews">' + reviews.map((r, i) => {
        const link = /^https?:\/\//i.test(r.url || '') ? ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener">看原文</a>' : '';
        return '<div class="rv"><span class="pf">' + esc(r.platform || '其他') + '</span>' +
          '<span class="rv-text">' + esc(r.text) + link + '</span>' +
          '<button type="button" class="x" data-action="del-review" data-id="' + esc(poi.id) + '" data-idx="' + i + '" title="删除这条评价">×</button></div>';
      }).join('') + '</div>';
    }
    const addr = poi.address ? '<div class="addr">' + esc(poi.address) + '</div>' : '';
    return '<article class="card' + (selected ? ' sel' : '') + '" data-id="' + esc(poi.id) + '">' +
      '<div class="card-head" data-action="select" data-id="' + esc(poi.id) + '">' +
      '<div class="score ' + cls + '">' + info.score + '<small>分</small></div>' +
      '<div class="card-title">' +
      '<div class="name">' + esc(poi.name) + ' <span class="src">' + source + '</span></div>' +
      '<div class="meta">' + esc(metaBits.join(' · ')) + '</div>' + addr +
      '</div></div>' +
      '<div class="reasons">' + reasonsHtml + '</div>' +
      summaryHtml +
      reviewsHtml +
      '<div class="actions">' + autoBtn + platformLinks +
      '<button type="button" class="btn sm" data-action="toggle-review" data-id="' + esc(poi.id) + '">' + (expanded ? '收起评价输入' : '＋ 贴入/添加平台评价') + '</button>' +
      (poi.manual ? '<button type="button" class="btn sm danger" data-action="del-poi" data-id="' + esc(poi.id) + '">删除店铺</button>' : '') +
      '</div>' +
      (expanded ? reviewFormHtml(poi.id) : '') +
      '</article>';
  }

  function emptyHtml() {
    return '<div class="empty">这里还没有结果。<br>' +
      '① 填高德 Key 点“搜索附近美食”，高德只负责找出附近的店名和位置；<br>' +
      '② 点卡片上的 <strong>“自动搜平台评价”</strong>，直接抓取小红书/抖音/大众点评/美团被收录的页面并总结关键词与分数（需在“数据源设置”填一个搜索 API Key：博查或 Serper）；<br>' +
      '③ 或点卡片上的 小红书 / 抖音 / 大众点评 按钮看原文，复制分享文本后用“从分享文本导入”整段粘贴，自动识别平台并匹配店名。<br>' +
      '没有 Key 也可以点地图 + “手动添加店铺”，或先“载入示例”。</div>';
  }

  function renderResults() {
    if (state.loading) {
      resultsEl.innerHTML = '<div class="empty">正在搜索附近餐厅…</div>';
      return;
    }
    if (!state.pois.length) {
      resultsEl.innerHTML = emptyHtml();
      return;
    }
    resultsEl.innerHTML = state.pois.map(cardHtml).join('');
  }

  resultsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (action === 'auto-fetch') {
      autoFetchEvidence(id);
    } else if (action === 'select') {
      selectPoi(id, false);
    } else if (action === 'toggle-review') {
      state.expanded[id] = !state.expanded[id];
      renderResults();
    } else if (action === 'del-review') {
      const idx = parseInt(btn.dataset.idx, 10);
      const arr = state.reviews[id] || [];
      arr.splice(idx, 1);
      if (!arr.length) delete state.reviews[id]; else state.reviews[id] = arr;
      store.set(KEY.reviews, state.reviews);
      rerank();
    } else if (action === 'del-poi') {
      state.manual = state.manual.filter(m => m.id !== id);
      store.set(KEY.manual, state.manual);
      rerank();
      setStatus('已删除手记店铺。');
    }
  });

  // 贴入分享文案/链接时自动切换平台
  resultsEl.addEventListener('input', (e) => {
    const form = e.target.closest('.review-form');
    if (!form) return;
    if (e.target.name !== 'text' && e.target.name !== 'url') return;
    const p = E.detectPlatform(e.target.value);
    if (p) form.elements['platform'].value = p;
  });

  resultsEl.addEventListener('submit', (e) => {
    const form = e.target.closest('.review-form');
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.id;
    const el = form.elements;
    const platform = el['platform'].value;
    const text = el['text'].value.trim();
    const url = el['url'].value.trim();
    if (!text) return;
    if (!state.reviews[id]) state.reviews[id] = [];
    state.reviews[id].push({ platform, text, url, ts: Date.now() });
    store.set(KEY.reviews, state.reviews);
    delete state.expanded[id];
    rerank();
    setStatus('已保存来自「' + platform + '」的评价，排名已更新。');
  });

  /* =========================================================
     高德 Web 服务（需要用户自己的免费 Key）
     ========================================================= */
  function amapError(data) {
    const info = String(data.info || '查询失败');
    return info + (AMAP_ERR[info] ? '（' + AMAP_ERR[info] + '）' : '');
  }

  async function amapAround(key) {
    const out = [];
    const seen = new Set();
    for (let page = 1; page <= 2; page++) {
      const params = new URLSearchParams({
        key,
        location: state.center.lon.toFixed(6) + ',' + state.center.lat.toFixed(6),
        types: '050000',
        radius: String(Math.min(state.radius, 50000)),
        offset: '25',
        page: String(page),
        extensions: 'all',
        sortrule: 'distance',
      });
      const res = await fetch('https://restapi.amap.com/v3/place/around?' + params.toString());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data.status !== '1') throw new Error(amapError(data));
      const list = data.pois || [];
      list.forEach(p => {
        const poi = amapToPoi(p);
        if (poi && !seen.has(poi.id)) { seen.add(poi.id); out.push(poi); }
      });
      if (list.length < 25) break;
    }
    return out;
  }

  /* =========================================================
     定位 / 搜索
     ========================================================= */
  async function locateByQuery(q) {
    setStatus('正在查找地点…');
    if (state.amapKey) {
      const params = new URLSearchParams({ key: state.amapKey, address: q, output: 'JSON' });
      const res = await fetch('https://restapi.amap.com/v3/geocode/geo?' + params.toString());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data.status !== '1') throw new Error(amapError(data));
      const hit = (data.geocodes || [])[0];
      if (!hit) throw new Error('没有找到这个地点');
      const loc = String(hit.location || '').split(',');
      const lon = parseFloat(loc[0]), lat = parseFloat(loc[1]);
      if (isNaN(lat) || isNaN(lon)) throw new Error('地点坐标无效');
      setCenter(lat, lon, 16);
      setStatus('搜索中心：' + String(hit.formatted_address || q).slice(0, 48));
      return;
    }
    // 没填 Key 的兜底：Open-Meteo 地名库（城市/区县级；WGS-84 → 地图坐标）
    const res = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&name=' + encodeURIComponent(q));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const hit = (data.results || [])[0];
    if (!hit) throw new Error('没找到（没填高德 Key 时只能搜城市/区县名，商圈请直接点地图）');
    const g = E.wgsToGcj(hit.latitude, hit.longitude);
    setCenter(g.lat, g.lon, 13);
    setStatus('搜索中心：' + [hit.name, hit.admin1, hit.country].filter(Boolean).join(' · ') + '（填高德 Key 后可精确到商圈/街道）');
  }

  $('#btnGo').addEventListener('click', async () => {
    const q = $('#q').value.trim();
    if (!q) { setStatus('先输入城市、商圈或地址。'); return; }
    try { await locateByQuery(q); }
    catch (err) { setStatus('地点查找失败：' + (err && err.message || '网络错误') + '。可以直接在地图上点选位置。'); }
  });

  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#btnGo').click(); }
  });

  $('#btnGeo').addEventListener('click', () => {
    if (!navigator.geolocation) { setStatus('当前浏览器不支持定位，请改用地点搜索或点地图。'); return; }
    setStatus('正在获取你的位置…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const g = E.wgsToGcj(pos.coords.latitude, pos.coords.longitude);
        setCenter(g.lat, g.lon, 16);
        setStatus('已定位到你的位置，点“搜索附近美食”。');
      },
      (err) => setStatus('定位失败：' + (err && err.message || '被拒绝') + '。可输入地点搜索，或直接点地图。'),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  async function searchNearby() {
    if (state.loading) return;
    if (!state.amapKey) {
      $('#sourceBox').open = true;
      setStatus('还没填高德 Key：在“数据源设置”里填入免费的高德 Web 服务 Key，才能搜出附近的候选店名（高德只负责找店，不参与打分）。不填也可以：点地图 + “手动添加店铺” + 导入分享文本，或先“载入示例”。');
      return;
    }
    state.loading = true;
    renderResults();
    setStatus('正在通过高德地图查询附近餐厅…');
    try {
      const pois = await amapAround(state.amapKey);
      state.amap = pois;
      setStatus(pois.length
        ? '附近找到 ' + pois.length + ' 家候选店（高德只提供店名和位置，不代表推荐）。点卡片上的平台按钮看评价，复制分享文本后用“从分享文本导入”贴回来，排名才算数。'
        : '这个范围没搜到餐厅，试试扩大半径或换个中心。');
    } catch (err) {
      setStatus('高德查询失败：' + (err && err.message || '网络错误') + '。');
    }
    state.loading = false;
    rerank();
  }
  $('#btnSearch').addEventListener('click', searchNearby);

  /* =========================================================
     手动添加
     ========================================================= */
  const addDlg = $('#addDlg');
  const addForm = $('#addForm');

  $('#btnAdd').addEventListener('click', () => {
    $('#addPos').textContent = state.center.lat.toFixed(5) + ', ' + state.center.lon.toFixed(5);
    if (addDlg.showModal) addDlg.showModal(); else addDlg.setAttribute('open', '');
  });
  $('#addCancel').addEventListener('click', () => { if (addDlg.close) addDlg.close(); else addDlg.removeAttribute('open'); });

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const el = addForm.elements;
    const name = el['name'].value.trim();
    if (!name) return;
    const priceRaw = parseInt(el['price'].value, 10);
    const manual = {
      id: 'manual:' + Date.now(),
      name,
      cuisineText: el['cuisineText'].value.trim(),
      price: isNaN(priceRaw) || priceRaw <= 0 ? undefined : priceRaw,
      address: el['address'].value.trim(),
      lat: state.center.lat,
      lon: state.center.lon,
    };
    state.manual.push(manual);
    store.set(KEY.manual, state.manual);
    addForm.reset();
    if (addDlg.close) addDlg.close();
    rerank();
    setStatus('已添加手记店铺「' + name + '」，可继续贴入平台评价。');
  });

  /* =========================================================
     从分享文本批量导入平台评价
     ========================================================= */
  const importDlg = $('#importDlg');
  const importForm = $('#importForm');

  // 把整段粘贴文本切成若干条：含链接的行结束一条；完全没有链接时每行一条
  function splitImportEntries(raw) {
    const lines = String(raw || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const out = [];
    let cur = [];
    let sawUrl = false;
    for (const line of lines) {
      cur.push(line);
      if (/https?:\/\//i.test(line)) { sawUrl = true; out.push(cur.join('\n')); cur = []; }
    }
    if (cur.length) out.push(cur.join('\n'));
    return sawUrl ? out : lines;
  }

  function matchPoiByName(text) {
    let best = null, bestLen = 0;
    state.pois.forEach(({ poi }) => {
      const names = [poi.name, poi.name.replace(/[（(][^）)]*[）)]/g, '').trim()];
      names.forEach(n => {
        if (n && n.length >= 2 && text.includes(n) && n.length > bestLen) { best = poi; bestLen = n.length; }
      });
    });
    return best;
  }

  $('#btnImport').addEventListener('click', () => {
    const sel = importForm.elements['target'];
    sel.innerHTML = '<option value="">按文本里出现的店名自动匹配</option>' +
      state.pois.map(x => '<option value="' + esc(x.poi.id) + '">全部挂到：' + esc(x.poi.name) + '</option>').join('');
    if (importDlg.showModal) importDlg.showModal(); else importDlg.setAttribute('open', '');
  });
  $('#importCancel').addEventListener('click', () => { if (importDlg.close) importDlg.close(); else importDlg.removeAttribute('open'); });

  importForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const el = importForm.elements;
    const targetId = el['target'].value;
    const entries = splitImportEntries(el['text'].value);
    const touched = new Set();
    const skipped = [];
    let added = 0;
    entries.forEach(raw => {
      const urlMatch = raw.match(/https?:\/\/[^\s，。；、]+/i);
      const url = urlMatch ? urlMatch[0] : '';
      const text = raw.replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
      if (text.length < 4) return;
      const platform = E.detectPlatform(raw) || '其他';
      let poi = null;
      if (targetId) {
        const item = state.pois.find(x => x.poi.id === targetId);
        poi = item ? item.poi : null;
      } else {
        poi = matchPoiByName(raw);
      }
      if (!poi) { skipped.push(text.slice(0, 14)); return; }
      if (!state.reviews[poi.id]) state.reviews[poi.id] = [];
      state.reviews[poi.id].push({ platform, text: text.slice(0, 400), url, ts: Date.now(), imported: true });
      added++;
      touched.add(poi.id);
    });
    if (!added) {
      setStatus(skipped.length
        ? '有 ' + skipped.length + ' 段文本没匹配到当前列表里的店名（如“' + skipped[0] + '…”）。可以先把目标店选成“全部挂到：某家店”，或先搜出/添加那家店。'
        : '没识别到有效文本，把 App 里“复制链接”的整段文字贴进来试试。');
      return;
    }
    store.set(KEY.reviews, state.reviews);
    importForm.reset();
    if (importDlg.close) importDlg.close();
    rerank();
    setStatus('已导入 ' + added + ' 条平台评价，涉及 ' + touched.size + ' 家店，排名已重新计算。' +
      (skipped.length ? '另有 ' + skipped.length + ' 段没匹配到店名：' + skipped.join('、') : ''));
  });

  /* =========================================================
     自动搜平台评价（搜索 API：博查 Bocha / Serper，网页直接调用）
     ========================================================= */
  function platformFromUrl(url, siteName) {
    const s = (String(url || '') + ' ' + String(siteName || '')).toLowerCase();
    if (/xiaohongshu\.com|xhslink\.com/.test(s)) return '小红书';
    if (/douyin\.com|iesdouyin/.test(s)) return '抖音';
    if (/dianping\.com/.test(s)) return '大众点评';
    if (/meituan\.com|meituan\.net/.test(s)) return '美团';
    if (/bilibili\.com/.test(s)) return 'B站视频';
    if (/toutiao\.com/.test(s)) return '头条网友';
    return '综合';
  }

  function autoApiError(provider, status, data) {
    const code = data && (data.code || (data.error && data.error.code));
    const msg = (data && (data.msg || data.message || (data.error && data.error.message))) || '';
    const label = provider === 'bocha' ? '博查' : 'Serper';
    if (status === 401 || status === 403 || code === 401 || code === 403 || /invalid api key|unauthorized|无效/i.test(String(msg))) {
      return 'API Key 无效或没有权限，请到“数据源设置”检查 ' + label + ' 的 Key';
    }
    if (status === 429 || code === 429) return '调用太频繁或额度用完了，稍后再试';
    return label + ' 返回错误' + (msg ? '：' + msg : (status ? '（HTTP ' + status + '）' : ''));
  }

  async function fetchBochaEvidence(name, key) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    let res, data;
    try {
      res = await fetch(SEARCH_API.bocha, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          query: name + ' 评价 推荐 探店',
          freshness: 'noLimit',
          summary: true,
          count: 20,
          include: 'xiaohongshu.com|douyin.com|dianping.com|meituan.com',
        }),
        signal: ctrl.signal,
      });
      data = await res.json().catch(() => ({}));
    } finally { clearTimeout(timer); }
    if (!res.ok || (data && data.code && data.code !== 200)) throw new Error(autoApiError('bocha', res.status, data));
    const pages = (((data.data || {}).webPages || {}).value) || [];
    return pages.map(p => ({
      platform: platformFromUrl(p.url, p.siteName),
      text: ((p.name || '') + '。' + (p.summary || p.snippet || '')).trim(),
      url: p.url || '',
    }));
  }

  async function fetchSerperEvidence(name, key) {
    const queries = [
      'site:xiaohongshu.com "' + name + '" 评价',
      'site:douyin.com "' + name + '" 探店',
      '(site:dianping.com OR site:meituan.com) "' + name + '"',
    ];
    const lists = await Promise.all(queries.map(async (q) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      let res, data;
      try {
        res = await fetch(SEARCH_API.serper, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
          body: JSON.stringify({ q, gl: 'cn', hl: 'zh-cn', num: 10 }),
          signal: ctrl.signal,
        });
        data = await res.json().catch(() => ({}));
      } finally { clearTimeout(timer); }
      if (!res.ok) throw new Error(autoApiError('serper', res.status, data));
      return (data.organic || []).map(o => ({
        platform: platformFromUrl(o.link),
        text: ((o.title || '') + '。' + (o.snippet || '')).trim(),
        url: o.link || '',
      }));
    }));
    return [].concat(...lists);
  }

  function pickAutoEvidence(name, items) {
    const tokens = [...new Set([
      String(name || '').trim(),
      String(name || '').replace(/[（(][^）)]*[）)]/g, '').trim(),
    ])].filter(t => t.length >= 2);
    const seen = new Set();
    const candidates = [];
    (items || []).forEach(it => {
      const text = String(it.text || '').replace(/\s+/g, ' ').replace(/\s*(首页|反馈)\s*$/, '').trim();
      if (text.length < 6) return;
      const key = text.slice(0, 24);
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ platform: it.platform || '综合', text: text.slice(0, 320), url: /^https?:\/\//i.test(it.url || '') ? it.url : '' });
    });
    let picked = candidates.filter(c => !tokens.length || tokens.some(t => c.text.includes(t)));
    if (!picked.length) picked = candidates; // 搜索关键词已带店名，结果不含完整店名时仍保留
    const perPlatform = {};
    return picked.filter(c => {
      if ((perPlatform[c.platform] || 0) >= 6) return false;
      perPlatform[c.platform] = (perPlatform[c.platform] || 0) + 1;
      return true;
    }).slice(0, 18);
  }

  const autoDlg = $('#autoDlg');
  const autoForm = $('#autoForm');
  function openAutoDlg() {
    const el = autoForm.elements;
    el['provider'].value = state.searchProvider || 'bocha';
    el['key'].value = state.searchKey || '';
    if (autoDlg.showModal) autoDlg.showModal(); else autoDlg.setAttribute('open', '');
  }
  $('#autoCancel').addEventListener('click', () => { if (autoDlg.close) autoDlg.close(); else autoDlg.removeAttribute('open'); });
  autoForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const el = autoForm.elements;
    const provider = el['provider'].value;
    const key = el['key'].value.trim();
    if (!key) return;
    state.searchProvider = provider;
    state.searchKey = key;
    store.set(KEY.searchProvider, provider);
    store.set(KEY.searchKey, key);
    renderSearchSettings();
    if (autoDlg.close) autoDlg.close();
    const id = pendingAutoId;
    pendingAutoId = null;
    if (id) autoFetchEvidence(id);
  });

  async function autoFetchEvidence(id) {
    const item = state.pois.find(x => x.poi.id === id);
    if (!item || state.autoLoading[id]) return;
    if (!state.searchProvider || !state.searchKey) {
      pendingAutoId = id;
      openAutoDlg();
      return;
    }
    const providerName = state.searchProvider === 'bocha' ? '博查' : 'Serper';
    const cacheKey = state.searchProvider + '|' + item.poi.name;
    const cached = state.autoCache[cacheKey];
    let rawItems;
    let fromCache = false;
    if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
      rawItems = cached.items;
      fromCache = true;
    } else {
      state.autoLoading[id] = true;
      renderResults();
      setStatus('正在通过 ' + providerName + ' 搜索「' + item.poi.name + '」在小红书/抖音/大众点评/美团的内容…');
      try {
        rawItems = state.searchProvider === 'bocha'
          ? await fetchBochaEvidence(item.poi.name, state.searchKey)
          : await fetchSerperEvidence(item.poi.name, state.searchKey);
        state.autoCache[cacheKey] = { ts: Date.now(), items: rawItems };
      } catch (err) {
        state.autoLoading[id] = false;
        const msg = (err && err.name === 'AbortError') ? '搜索超时，稍后再试' : ((err && err.message) || '网络错误');
        setStatus('自动搜平台评价失败：' + msg + '。可以检查“数据源设置”里的搜索 API Key，或改用平台直达 + 从分享文本导入。');
        rerank();
        return;
      }
    }
    const picked = pickAutoEvidence(item.poi.name, rawItems || []);
    if (!state.reviews[id]) state.reviews[id] = [];
    const existed = state.reviews[id];
    const pfCount = {};
    let added = 0;
    picked.forEach(it => {
      const dup = existed.some(r => r.text.slice(0, 24) === it.text.slice(0, 24) || (it.url && r.url && r.url === it.url));
      if (dup) return;
      existed.push({ platform: it.platform || '综合', text: it.text, url: it.url || '', ts: Date.now(), auto: true });
      added++;
      pfCount[it.platform] = (pfCount[it.platform] || 0) + 1;
    });
    state.autoLoading[id] = false;
    if (added) {
      store.set(KEY.reviews, state.reviews);
      const pfText = Object.keys(pfCount).map(k => k + ' ' + pfCount[k]).join(' / ');
      setStatus('已自动搜到 ' + added + ' 条平台内容（' + pfText + '）' + (fromCache ? '（10 分钟内缓存）' : '') + '，关键词与分数已更新。');
    } else if (picked.length) {
      setStatus('搜到的平台内容之前已经导入过了；可点平台直达按钮看原文补充。');
    } else {
      setStatus('搜索 API 没有返回「' + item.poi.name + '」在小红书/抖音/大众点评/美团的相关页面。可以换个更完整的店名，或用平台直达 + 从分享文本导入。');
    }
    rerank();
  }

  /* =========================================================
     示例数据
     ========================================================= */
  function demoData() {
    const pt = (lat, lon) => { const g = E.wgsToGcj(lat, lon); return { lat: g.lat, lon: g.lon }; };
    return {
      pois: [
        Object.assign({ id: 'demo:1', name: '巷子里老火锅', cuisineText: '川菜 火锅', price: 85, address: '示例数据 · 市中心附近', demo: true }, pt(30.6601, 104.0662)),
        Object.assign({ id: 'demo:2', name: '阿婆炭火烤兔', cuisineText: '烧烤', price: 55, address: '示例数据 · 市中心附近', demo: true }, pt(30.6568, 104.0621)),
        Object.assign({ id: 'demo:3', name: '一叶轻食沙拉', cuisineText: '素食 轻食', price: 42, address: '示例数据 · 市中心附近', demo: true }, pt(30.6615, 104.0605)),
        Object.assign({ id: 'demo:4', name: '深夜麻辣烫', cuisineText: '小吃 麻辣烫', price: 30, address: '示例数据 · 市中心附近', demo: true }, pt(30.6550, 104.0680)),
      ],
      reviews: {
        'demo:1': [
          { platform: '小红书', text: '牛油锅底麻辣鲜香，毛肚很新鲜，排队一小时但值得，强烈推荐！', url: '' },
          { platform: '抖音', text: '本地人带路，麻辣过瘾，太香了，爱吃辣的冲', url: '' },
        ],
        'demo:2': [
          { platform: '大众点评', text: '炭火现烤，外酥里嫩，香辣入味，性价比高', url: '' },
          { platform: '抖音', text: '宵夜宝藏小店，烤兔绝了，就是有点辣', url: '' },
        ],
        'demo:3': [
          { platform: '小红书', text: '清爽不油腻，鸡胸肉很嫩，适合减脂，味道清淡', url: '' },
          { platform: '大众点评', text: '食材新鲜干净，分量足，不过价格偏贵', url: '' },
        ],
        'demo:4': [
          { platform: '抖音', text: '踩雷了，太油太咸，菜也不新鲜，不会再来了', url: '' },
          { platform: '小红书', text: '一般般，排队太久，服务差', url: '' },
        ],
      },
    };
  }

  $('#btnDemo').addEventListener('click', () => {
    const has = state.manual.some(m => m.demo);
    if (has) {
      state.manual = state.manual.filter(m => !m.demo);
      state.reviews = Object.fromEntries(Object.entries(state.reviews).filter(([k]) => !k.startsWith('demo:')));
      store.set(KEY.manual, state.manual);
      store.set(KEY.reviews, state.reviews);
      $('#btnDemo').textContent = '载入示例';
      rerank();
      setStatus('已清除示例数据。');
      return;
    }
    const d = demoData();
    state.manual.push(...d.pois);
    Object.assign(state.reviews, d.reviews);
    store.set(KEY.manual, state.manual);
    store.set(KEY.reviews, state.reviews);
    // 第一次用示例时如果口味是空的，给一组默认口味，方便直接看出个性化排序
    if (!state.profile.likedCuisines.length && !state.profile.likedFlavors.length) {
      state.profile.likedCuisines = ['川菜', '火锅', '烧烤'];
      state.profile.likedFlavors = ['辣'];
      saveProfile();
      renderProfile();
    }
    $('#btnDemo').textContent = '清除示例';
    setCenter(DEMO_CENTER.lat, DEMO_CENTER.lon, 15);
    setStatus('已载入示例：4 家店 + 各平台评价。调整口味偏好，或贴入新的评价，看排名变化。');
  });

  /* =========================================================
     启动
     ========================================================= */
  $('#zin').addEventListener('click', () => map.zoomBy(1));
  $('#zout').addEventListener('click', () => map.zoomBy(-1));

  renderProfile();
  renderKeyState();
  renderSearchSettings();
  map.setView(state.center.lat, state.center.lon, 15);
  rerank();
  if (state.manual.some(m => m.demo)) $('#btnDemo').textContent = '清除示例';
  setStatus('默认中心：成都市中心。高德只负责搜出附近店名/位置；排序由你贴入的小红书/抖音/大众点评/美团内容 + 口味画像决定。可先“载入示例”看效果。');
})();
