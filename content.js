// Google Photos Select All — v2
// Batch workflow untuk >5.000 file: scroll top->bottom SATU kali, select tanpa
// pernah men-click foto yang sudah terpilih (anti toggle-OFF), setiap batch
// penuh -> klik Download bawaan Google Photos -> tunggu -> clear selection ->
// ID batch ditandai selesai (localStorage, bisa resume) -> lanjut scroll.
(function () {
  'use strict';

  if (window.__gpSelectAllV2Loaded) return;
  window.__gpSelectAllV2Loaded = true;

  var VERSION = '2.3.0';
  var LS_DONE = 'gp-selectall-v2-done';
  var LS_PREFS = 'gp-selectall-v2-prefs';
  var MAX_ATTEMPTS = 3;

  var state = {
    running: false,
    cancelled: false,
    paused: false,
    pauseReason: '', // 'user' | 'manual-download' | 'clear-selection'
    statusText: 'Siap. Klik Mulai.',
    batchIds: new Set(),   // terpilih di Google Photos untuk batch yang sedang berjalan
    doneIds: new Set(),    // sudah terdownload (persist)
    seenIds: new Set(),    // pernah terlihat pada run ini
    failedIds: new Set(),  // gagal select pada run ini
    attempts: new Map(),   // id -> jumlah percobaan gagal
    domPhotoCount: 0,
    panelEl: null,
    settings: {
      batchSize: 500,
      downloadWaitSec: 20,
      autoDownload: true,
      skipDone: true
    }
  };

  // ---------- persistence ----------
  function loadDone() {
    try {
      var raw = localStorage.getItem(LS_DONE);
      if (!raw) return;
      var arr = JSON.parse(raw);
      if (Array.isArray(arr)) arr.forEach(function (id) { if (typeof id === 'string') state.doneIds.add(id); });
    } catch (e) { /* localStorage penuh/korup: abaikan */ }
  }
  function saveDone() {
    try { localStorage.setItem(LS_DONE, JSON.stringify(Array.from(state.doneIds))); } catch (e) { }
  }
  function loadPrefs() {
    try {
      var raw = localStorage.getItem(LS_PREFS);
      if (!raw) return;
      var p = JSON.parse(raw);
      if (p) {
        state.settings.batchSize = clampNum(p.batchSize, 10, 2000, 500);
        state.settings.downloadWaitSec = clampNum(p.downloadWaitSec, 0, 180, 20);
        state.settings.autoDownload = p.autoDownload !== false;
        state.settings.skipDone = p.skipDone !== false;
      }
    } catch (e) { }
  }
  function savePrefs() {
    try { localStorage.setItem(LS_PREFS, JSON.stringify(state.settings)); } catch (e) { }
  }
  function clampNum(v, min, max, dflt) {
    var n = parseInt(v, 10);
    if (isNaN(n)) return dflt;
    return Math.min(max, Math.max(min, n));
  }

  // ---------- util ----------
  function log(msg) { console.log('[GP-SelectAll]', msg); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function $(id) { return document.getElementById(id); }
  function isDone(id) { return state.settings.skipDone && state.doneIds.has(id); }
  function attributeLabel(el) {
    if (!el || !el.getAttribute) return '';
    var t = '';
    ['aria-label', 'data-tooltip', 'title'].forEach(function (a) {
      var v = el.getAttribute(a); if (v) t += ' ' + v;
    });
    if (el.textContent) t += ' ' + el.textContent;
    var svgTitle = el.querySelector ? el.querySelector('svg title') : null;
    if (svgTitle && svgTitle.textContent) t += ' ' + svgTitle.textContent;
    return t.trim();
  }
  function isVisibleEl(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var s = window.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden';
  }
  function inPanel(el) { return !!(state.panelEl && el && state.panelEl.contains(el)); }

  // ---------- scroller ----------
  // Semua kandidat scrollable BERLOMBA skor — termasuk scrollingElement.
  // Di Google Photos asli, scroller utama bisa jadi elemen dokumen/window,
  // dan div sidebar kecil yang overflow ikut terdeteksi; tanpa lomba skor
  // seperti ini (v2.0) sidebar menang dan loop berhenti di tengah jalan.
  var cachedScroller = null;
  function scrollCandidates() {
    var els = [];
    var seenEl = new Set();
    var ancestorEls = new Set();
    function addEl(el, fromAncestor) {
      if (!el || seenEl.has(el)) return;
      seenEl.add(el); els.push(el);
      if (fromAncestor) ancestorEls.add(el);
    }
    document.querySelectorAll('div, main, section').forEach(function (d) { addEl(d, false); });
    addEl(document.scrollingElement, false);
    addEl(document.documentElement, false);
    addEl(document.body, false);
    // Ancestor item foto: scroller grid utama di Google Photos asli bisa
    // berupa elemen kustom (c-wiz) yang tidak tertangkap selector div/main/
    // section di atas (bug v2.1: hanya sidebar yang jadi kandidat, grid
    // tidak ikut ter-scroll). Semua ancestor beberapa item pertama ikut
    // berlomba — yang asli pasti memuat puluhan link foto.
    var seeds = [];
    var seedLinks = document.querySelectorAll('a[href*="/photo/"]');
    for (var si = 0; si < seedLinks.length && seeds.length < 5; si++) seeds.push(seedLinks[si]);
    if (!seeds.length) {
      var seedImgs = document.querySelectorAll('[data-latest-bg], img[src*="googleusercontent"]');
      for (var sj = 0; sj < seedImgs.length && seeds.length < 5; sj++) seeds.push(seedImgs[sj]);
    }
    seeds.forEach(function (seed) {
      var cur = seed.parentElement;
      for (var depth = 0; depth < 25 && cur && cur !== document.body; depth++) {
        addEl(cur, true);
        cur = cur.parentElement;
      }
    });

    var candidates = [];
    for (var i = 0; i < els.length; i++) {
      var d = els[i];
      if (inPanel(d)) continue;
      var isDocEl = (d === document.scrollingElement || d === document.documentElement || d === document.body);
      var minOverflow = isDocEl ? 20 : 100;
      if (!(d.scrollHeight > d.clientHeight + minOverflow) || d.clientHeight < 120) continue;
      if (!isDocEl) {
        var s = window.getComputedStyle(d);
        if (s.overflowY !== 'auto' && s.overflowY !== 'scroll') {
          // Kandidat dari ancestor item foto boleh overflow apa pun selain
          // visible: scrollTop tetap bisa digeser programatis.
          if (!(ancestorEls.has(d) && s.overflowY !== 'visible')) continue;
        }
      }
      var photoLinks = d.querySelectorAll ? d.querySelectorAll('a[href*="/photo/"]').length : 0;
      var thumbs = d.querySelectorAll ? d.querySelectorAll('img[src*="googleusercontent"], [data-latest-bg]').length : 0;
      var score = photoLinks * 1000 + thumbs * 100 + d.clientHeight;
      // Panel kecil (sidebar) tidak mungkin scroller grid utama — tapi
      // hanya bila tidak berisi link foto sama sekali.
      if (d.clientHeight < window.innerHeight * 0.4 && photoLinks === 0) score -= 50000;
      candidates.push({ el: d, score: score, photoLinks: photoLinks, thumbs: thumbs, isDocEl: isDocEl });
    }
    candidates.sort(function (a, b) { return b.score - a.score; });
    return candidates;
  }
  // Scroller "terpercaya" = benar-benar memuat foto, bukan sidebar yang
  // kebetulan berisi 1 avatar. Cache 2 detik agar tidak query tiap item.
  var trustCache = { el: null, val: false, at: 0 };
  function scrollerHasPhotos(el) {
    if (!el || !el.querySelectorAll) return false;
    if (el.querySelectorAll('a[href*="/photo/"]').length > 0) return true;
    return el.querySelectorAll('img[src*="googleusercontent"], [data-latest-bg]').length > 4;
  }
  function scrollerTrusted(el) {
    var now = Date.now();
    if (trustCache.el === el && now - trustCache.at < 2000) return trustCache.val;
    var val = scrollerHasPhotos(el);
    trustCache = { el: el, val: val, at: now };
    return val;
  }
  function getScroller() {
    if (cachedScroller && cachedScroller.isConnected &&
        cachedScroller.scrollHeight > cachedScroller.clientHeight + 50 &&
        scrollerHasPhotos(cachedScroller)) {
      return cachedScroller;
    }
    var candidates = scrollCandidates();
    cachedScroller = candidates.length ? candidates[0].el : (document.scrollingElement || document.documentElement);
    return cachedScroller;
  }
  function scrollerViewport(scroller) {
    // Scroller tidak terpercaya (mis. sidebar salah tangkap): pakai viewport
    // window — item yang rect-nya di dalam jendela memang sedang terlihat.
    if (!scroller || scroller === document.documentElement || scroller === document.scrollingElement || !scrollerTrusted(scroller)) {
      return { top: 0, bottom: window.innerHeight };
    }
    var r = scroller.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  }
  function isInScrollerViewport(el, scroller, margin) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var vp = scrollerViewport(scroller);
    var m = margin || 0;
    return r.bottom > vp.top - m && r.top < vp.bottom + m;
  }

  // ---------- identitas foto ----------
  function idFromUrl(url) {
    if (!url) return null;
    var clean = String(url).split('=')[0].split('?')[0];
    var parts = clean.split('/').filter(Boolean);
    if (parts.length) {
      var last = parts[parts.length - 1];
      if (last.length >= 8) return last;
    }
    return clean.length >= 8 ? clean : null;
  }
  var domIdCounter = 0;
  var domIdMap = new WeakMap();
  function fallbackDomId(el) {
    if (!domIdMap.has(el)) domIdMap.set(el, 'dom-' + (++domIdCounter));
    return domIdMap.get(el);
  }
  function getPhotoId(itemEl) {
    if (!itemEl) return null;
    var v;
    // 1) data-id di item / descendant
    v = itemEl.getAttribute && itemEl.getAttribute('data-id');
    if (v) return v;
    var withDataId = itemEl.querySelector ? itemEl.querySelector('[data-id]') : null;
    if (withDataId) return withDataId.getAttribute('data-id');
    // 2) link /photo/<id>
    var anchor = (itemEl.tagName === 'A' && itemEl.getAttribute('href')) ? itemEl
      : (itemEl.querySelector ? itemEl.querySelector('a[href*="/photo/"]') : null);
    if (anchor) {
      var m = anchor.getAttribute('href').match(/\/photo\/([^/?#]+)/);
      if (m) return decodeURIComponent(m[1]);
    }
    // 3) img googleusercontent
    var img = (itemEl.tagName === 'IMG') ? itemEl
      : (itemEl.querySelector ? itemEl.querySelector('img[src*="googleusercontent"]') : null);
    if (img) { var id3 = idFromUrl(img.getAttribute('src')); if (id3) return id3; }
    // 4) data-latest-bg
    var bg = (itemEl.hasAttribute && itemEl.hasAttribute('data-latest-bg')) ? itemEl
      : (itemEl.querySelector ? itemEl.querySelector('[data-latest-bg]') : null);
    if (bg) { var id4 = idFromUrl(bg.getAttribute('data-latest-bg')); if (id4) return id4; }
    // 5) inline background-image
    var styled = itemEl.querySelector ? itemEl.querySelector('[style*="background-image"]') : null;
    if (styled) {
      var mm = (styled.getAttribute('style') || '').match(/url\(["']?(.*?)["']?\)/);
      if (mm) { var id5 = idFromUrl(mm[1]); if (id5) return id5; }
    }
    return fallbackDomId(itemEl);
  }

  // ---------- menemukan item foto ----------
  function countThumbsInside(el) {
    var n = el.querySelectorAll('img[src*="googleusercontent"], [data-latest-bg]').length;
    if (el.matches && el.matches('img[src*="googleusercontent"], [data-latest-bg]')) n += 1;
    return n;
  }
  // Item foto ASLI Google Photos selalu punya anchor /photo/<id> di dalam/
  // dirinya atau di atasnya, atau tepat 1 checkbox + 1 thumb. Elemen lain
  // (tab partner berisi avatar akun, img kecil di sidebar, ...) yang kebetulan
  // cocok selector img googleusercontent ditolak di sini — di v2.0 item
  // partner palsu ini yang menjadi penyebab 1 file "Gagal" permanen.
  function qualifiesPhotoRoot(root) {
    if (!root) return false;
    if (root.matches && root.matches('a[href*="/photo/"]')) return true;
    if (root.querySelector && root.querySelector('a[href*="/photo/"]')) return true;
    if (root.closest && root.closest('a[href*="/photo/"]')) return true;
    if (root.querySelectorAll &&
        root.querySelectorAll('[role="checkbox"]').length === 1 &&
        countThumbsInside(root) === 1) return true;
    return false;
  }
  function rootForThumb(thumb) {
    var fallbackByPriority = {};
    var cur = thumb;
    for (var depth = 0; depth < 9 && cur && cur !== document.body; depth++) {
      if (cur.querySelectorAll) {
        var cbs = cur.querySelectorAll('[role="checkbox"]');
        // Ancestor terendah yang memuat tepat 1 checkbox + tepat 1 thumb = item foto ini.
        if (cbs.length === 1 && countThumbsInside(cur) === 1) return cur;
        if (!fallbackByPriority.listitem && cur.matches && cur.matches('[role="listitem"], [role="gridcell"]')) fallbackByPriority.listitem = cur;
        if (!fallbackByPriority.anchor && cur.matches && cur.matches('a[href*="/photo/"]')) fallbackByPriority.anchor = cur;
        if (!fallbackByPriority.dataId && cur.getAttribute && cur.getAttribute('data-id')) fallbackByPriority.dataId = cur;
        if (!fallbackByPriority.jsaction && cur.getAttribute && cur.getAttribute('jsaction')) fallbackByPriority.jsaction = cur;
      }
      cur = cur.parentElement;
    }
    var candidate = fallbackByPriority.listitem || fallbackByPriority.anchor || fallbackByPriority.dataId ||
           fallbackByPriority.jsaction || thumb.parentElement || thumb;
    return qualifiesPhotoRoot(candidate) ? candidate : null;
  }
  function getPhotoItems() {
    var thumbs = document.querySelectorAll('img[src*="googleusercontent"], [data-latest-bg], a[href*="/photo/"]');
    var items = [];
    var seenRoots = new Set();
    var seenIds = new Set();
    for (var i = 0; i < thumbs.length; i++) {
      var root = rootForThumb(thumbs[i]);
      if (!root || seenRoots.has(root)) continue;
      seenRoots.add(root);
      var id = getPhotoId(root);
      if (!id) continue;
      // ID asli (bukan dom-xxxx fallback) harus unik: dua root berbeda dengan ID sama = kandidat ganda.
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      items.push({ el: root, id: id });
    }
    return items;
  }
  function refreshItem(it) {
    var found = null;
    var items = getPhotoItems();
    for (var i = 0; i < items.length; i++) if (items[i].id === it.id) { found = items[i]; break; }
    if (found) it.el = found.el;
    return it;
  }

  // ---------- status terpilih ----------
  function findCheckbox(itemEl) {
    if (!itemEl || !itemEl.querySelector) return null;
    return itemEl.querySelector('[role="checkbox"]') ||
           itemEl.querySelector('[aria-checked]') ||
           itemEl.querySelector('[aria-label*="Select" i], [aria-label*="Pilih" i]') ||
           itemEl.querySelector('input[type="checkbox"]');
  }
  function isSelectedEl(itemEl) {
    if (!itemEl) return false;
    if (itemEl.getAttribute && itemEl.getAttribute('aria-selected') === 'true') return true;
    var cb = findCheckbox(itemEl);
    if (cb) {
      if (cb.getAttribute && cb.getAttribute('aria-checked') === 'true') return true;
      if (cb.checked === true) return true;
    }
    if (itemEl.querySelector && itemEl.querySelector('[aria-checked="true"]')) return true;
    return false;
  }
  // Checkbox foto berada di dalam kontainer yang memuat tepat 1 thumbnail.
  // Checkbox tanggal/header Google Photos juga bisa aria-checked=true —
  // itu bukan foto terpilih dan tidak boleh ikut terhitung (membuat
  // "Terpilih(DOM)" lebih besar dari jumlah foto di batch).
  function isPhotoCheckbox(cb) {
    var cur = cb ? cb.parentElement : null;
    for (var depth = 0; depth < 10 && cur && cur !== document.body; depth++) {
      if (cur.querySelectorAll &&
          cur.querySelectorAll('[role="checkbox"]').length === 1 &&
          countThumbsInside(cur) === 1) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }
  function countSelectedDom() {
    var all = document.querySelectorAll('[role="checkbox"][aria-checked="true"]');
    var n = 0;
    for (var i = 0; i < all.length; i++) {
      if (!inPanel(all[i]) && isPhotoCheckbox(all[i])) n++;
    }
    return n;
  }

  // ---------- klik (aman anti toggle) ----------
  function fireMouse(el, type, x, y) {
    try {
      el.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, view: window,
        clientX: x, clientY: y, button: 0, buttons: type.indexOf('down') > -1 ? 1 : 0
      }));
    } catch (e) { }
  }
  function firePointer(el, type, x, y) {
    try {
      el.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, view: window,
        clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0
      }));
    } catch (e) { }
  }
  function centerOf(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: r };
  }
  function hoverItem(el, thumbHintEl) {
    var target = el;
    var c = centerOf(el);
    [target, thumbHintEl].forEach(function (t) {
      if (!t || !t.dispatchEvent) return;
      fireMouse(t, 'mouseover', c.x, c.y);
      fireMouse(t, 'mouseenter', c.x, c.y);
      fireMouse(t, 'mousemove', c.x, c.y);
    });
  }
  async function pollSelected(it, expect, timeoutMs) {
    var start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!it.el.isConnected) refreshItem(it);
      if (isSelectedEl(it.el) === expect) return true;
      await sleep(60);
    }
    if (!it.el.isConnected) refreshItem(it);
    return isSelectedEl(it.el) === expect;
  }
  async function clickCheckboxSequence(cb) {
    var c = centerOf(cb);
    firePointer(cb, 'pointerdown', c.x, c.y);
    fireMouse(cb, 'mousedown', c.x, c.y);
    firePointer(cb, 'pointerup', c.x, c.y);
    fireMouse(cb, 'mouseup', c.x, c.y);
    fireMouse(cb, 'click', c.x, c.y);
  }

  // Mengembalikan true HANYA jika foto terverifikasi terpilih setelah klik.
  // Tidak pernah mengklik foto yang sudah terpilih (penyebab toggle-OFF di v1).
  async function ensureSelected(it) {
    if (state.batchIds.has(it.id)) return true;
    if (!it.el.isConnected) refreshItem(it);
    if (isSelectedEl(it.el)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }

    hoverItem(it.el, it.el.querySelector ? it.el.querySelector('img, [data-latest-bg]') : null);
    await sleep(110);
    if (!it.el.isConnected) refreshItem(it);
    if (isSelectedEl(it.el)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }

    var cb = findCheckbox(it.el);

    // Cara 1: klik langsung checkbox
    if (cb) {
      try { cb.click(); } catch (e) { }
      if (await pollSelected(it, true, 350)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }
    }

    // Cara 2: rangkaian pointer/mouse di tengah checkbox
    if (!it.el.isConnected) refreshItem(it);
    cb = findCheckbox(it.el);
    if (cb && !isSelectedEl(it.el)) {
      await clickCheckboxSequence(cb);
      if (await pollSelected(it, true, 350)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }
    }

    // Cara 3: klik koordinat TEPAT di checkbox hasil elementFromPoint.
    // Jika yang kena bukan checkbox (mis. thumbnail), JANGAN klik — itu membuka viewer.
    if (!it.el.isConnected) refreshItem(it);
    cb = findCheckbox(it.el);
    if (cb && !isSelectedEl(it.el)) {
      var c = centerOf(cb);
      var target = document.elementFromPoint(c.x, c.y);
      if (target && (target === cb || cb.contains(target) || target.closest('[role="checkbox"]') === cb)) {
        fireMouse(target, 'click', c.x, c.y);
        if (await pollSelected(it, true, 350)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }
      }
    }

    // Cara 4: keyboard pada checkbox (role=checkbox biasanya focusable).
    // Enter dan Space DUA-DUANYA toggle: kirim Enter dulu, verifikasi;
    // Space hanya bila Enter tidak berefek (kirim keduanya = netral lagi).
    if (!it.el.isConnected) refreshItem(it);
    cb = findCheckbox(it.el);
    if (cb && !isSelectedEl(it.el) && cb.focus) {
      try { cb.focus(); } catch (e) { }
      function fireKey(key) {
        var opts = { key: key, code: key === 'Enter' ? 'Enter' : 'Space', bubbles: true, cancelable: true, view: window };
        cb.dispatchEvent(new KeyboardEvent('keydown', opts));
        cb.dispatchEvent(new KeyboardEvent('keyup', opts));
      }
      fireKey('Enter');
      if (await pollSelected(it, true, 250)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }
      if (!it.el.isConnected) refreshItem(it);
      cb = findCheckbox(it.el);
      if (cb && !isSelectedEl(it.el)) {
        try { cb.focus(); } catch (e) { }
        fireKey(' ');
        if (await pollSelected(it, true, 250)) { state.batchIds.add(it.id); state.failedIds.delete(it.id); return true; }
      }
    }

    var attempts = (state.attempts.get(it.id) || 0) + 1;
    state.attempts.set(it.id, attempts);
    state.failedIds.add(it.id);
    return false;
  }

  // ---------- toolbar Google Photos asli ----------
  function visibleButtons() {
    var btns = document.querySelectorAll('button, [role="button"]');
    var out = [];
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (inPanel(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
      if (!isVisibleEl(b)) continue;
      out.push(b);
    }
    return out;
  }
  async function clickNativeDownload() {
    // Jalur 1: tombol Download langsung terlihat di header/toolbar.
    // top>=0: DOM virtual akun asli berisi tombol tak terlihat di luar
    // layar (top negatif) — jangan sampai itu yang diklik duluan.
    var candidates = visibleButtons().filter(function (b) {
      var r = b.getBoundingClientRect();
      return r.top >= 0 && r.top < 400 && /(download|unduh)/i.test(attributeLabel(b));
    });
    if (candidates.length) {
      candidates.sort(function (a, b) {
        return a.getBoundingClientRect().top - b.getBoundingClientRect().top;
      });
      var btn = candidates[0];
      log('Klik Download bawaan Google: "' + attributeLabel(btn) + '"');
      try { btn.click(); } catch (e) { fireMouse(btn, 'click', centerOf(btn).x, centerOf(btn).y); }
      await sleep(600);
      return true;
    }

    // Jalur 2 (akun asli): tidak ada tombol Download di header seleksi —
    // Download ada di dalam menu "More options" (⋮) di ujung kanan toolbar.
    var moreBtns = visibleButtons().filter(function (b) {
      var t = b.getBoundingClientRect().top;
      return t >= 0 && t < 160 && /(more|lainnya|options)/i.test(attributeLabel(b));
    });
    moreBtns.sort(function (a, b) {
      // Paling kanan = More options toolbar seleksi.
      return b.getBoundingClientRect().left - a.getBoundingClientRect().left;
    });
    if (moreBtns.length) {
      var moreBtn = moreBtns[0];
      log('Download tidak di header. Klik menu More options: "' + attributeLabel(moreBtn) + '"');
      try { moreBtn.click(); } catch (e) { fireMouse(moreBtn, 'click', centerOf(moreBtn).x, centerOf(moreBtn).y); }
      // Menu Closure di akun asli membuka tidak sinkron (animasi + render
      // async) — cari item Download dengan polling, klik ulang More bila
      // menu belum muncul. Sekali cari setelah 900ms (v2.2) bisa meleset.
      var menuCandidates = [];
      for (var attempt = 0; attempt < 7 && !menuCandidates.length; attempt++) {
        await sleep(500);
        var menuEls = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], button, [role="button"]');
        var anyVisibleMenuItem = false;
        for (var i = 0; i < menuEls.length; i++) {
          var m = menuEls[i];
          if (inPanel(m) || m.disabled) continue;
          if (!isVisibleEl(m)) continue;
          var mr = m.getBoundingClientRect();
          if (mr.top < 0) continue; // elemen virtual di luar layar
          if ((m.getAttribute('role') || '').indexOf('menu') > -1) anyVisibleMenuItem = true;
          if (!/(download|unduh)/i.test(attributeLabel(m))) continue;
          menuCandidates.push(m);
        }
        // Klik ulang More HANYA bila menu memang belum muncul sama sekali:
        // klik kedua saat menu sudah terbuka bisa menutupnya (toggle).
        if (!menuCandidates.length && !anyVisibleMenuItem && attempt === 2 && moreBtn.isConnected && isVisibleEl(moreBtn)) {
          try { moreBtn.click(); } catch (e) { }
        }
      }
      if (menuCandidates.length) {
        menuCandidates.sort(function (a, b) {
          var ar = (a.getAttribute('role') || '').indexOf('menu') > -1 ? 0 : 1;
          var br = (b.getAttribute('role') || '').indexOf('menu') > -1 ? 0 : 1;
          if (ar !== br) return ar - br;
          return a.getBoundingClientRect().top - b.getBoundingClientRect().top;
        });
        var menuBtn = menuCandidates[0];
        log('Klik Download dari menu More options: "' + attributeLabel(menuBtn) + '"');
        try { menuBtn.click(); } catch (e) { fireMouse(menuBtn, 'click', centerOf(menuBtn).x, centerOf(menuBtn).y); }
        await sleep(600);
        return true;
      }
      log('Menu More options terbuka, tapi item Download tidak ditemukan');
      // Tutup menu lagi agar halaman bersih untuk pause manual.
      try {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, view: window }));
      } catch (e) { }
      await sleep(300);
      return false;
    }

    log('Tombol Download Google tidak ditemukan (langsung maupun di menu More)');
    return false;
  }
  // Toolbar seleksi Google Photos hanya ada saat ada foto terpilih secara
  // internal. Di list virtual (akun asli) foto terpilih yang sudah ter-scroll
  // keluar DOM dibuang dari DOM tapi seleksinya tetap hidup di model Google —
  // jadi "0 terpilih di DOM" saja BUKAN bukti seleksi bersih. Hilangnya
  // toolbar seleksi (tombol exit/back di bar atas) bukti yang jauh lebih kuat.
  function hasSelectionToolbar() {
    var btns = visibleButtons();
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var rt = b.getBoundingClientRect();
      if (rt.top < 0 || rt.top >= 160) continue;
      // 'clear' = tombol "Clear selection" asli (bukti debug akun asli) —
      // tanpa kata ini deteksi toolbar seleksi tidak pernah berbunyi.
      if (/(^|\b)(exit|close|back|deselect|clear)(\b|$)|tutup|batal|kembali|keluar/i.test(attributeLabel(b))) return true;
    }
    return false;
  }
  function selectionClean() {
    return countSelectedDom() === 0 && !hasSelectionToolbar();
  }
  // Dialog konfirmasi download Google Photos ("Download N photos?" dsb.)
  // harus diklik tombol Download/Unduh-nya; tanpa itu ZIP tidak dibuat dan
  // batch terbuang sia-sia. Hanya tombol DI DALAM dialog yang diklik.
  function findDownloadConfirmButton() {
    var dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    for (var i = 0; i < dialogs.length; i++) {
      if (!isVisibleEl(dialogs[i])) continue;
      var btns = dialogs[i].querySelectorAll('button, [role="button"]');
      for (var j = 0; j < btns.length; j++) {
        if (inPanel(btns[j]) || btns[j].disabled) continue;
        if (!isVisibleEl(btns[j])) continue;
        if (/(download|unduh)/i.test(attributeLabel(btns[j]))) return btns[j];
      }
    }
    return null;
  }
  // Progress dialog/toast download Google masih berjalan (ZIP disiapkan)?
  function downloadBusy() {
    if (findDownloadConfirmButton()) return true;
    var els = document.querySelectorAll('[role="progressbar"], [role="alert"], [role="status"]');
    for (var i = 0; i < els.length; i++) {
      if (!isVisibleEl(els[i])) continue;
      if (/(download|unduh|prepar|menyiap|membuat|creating)/i.test(attributeLabel(els[i]))) return true;
    }
    return false;
  }
  async function clearSelection() {
    // 1) Tombol keluar mode seleksi di header (X / Back / Close ...)
    var exitBtns = visibleButtons().filter(function (b) {
      var r = b.getBoundingClientRect();
      return r.top >= 0 && r.top < 200 && /(^|\b)(exit|close|back|clear)(\b|$)|tutup|batal|kembali|keluar/i.test(attributeLabel(b));
    });
    exitBtns.sort(function (a, b) {
      var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return (ra.top - rb.top) || (ra.left - rb.left);
    });
    if (exitBtns.length) {
      try { exitBtns[0].click(); } catch (e) { }
      await sleep(700);
      if (selectionClean()) return true;
    }
    // 2) Escape
    try {
      var target = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : document.body;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, view: window }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, view: window }));
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, view: window }));
    } catch (e) { }
    await sleep(700);
    if (selectionClean()) return true;
    // 3) Toggle OFF satu-satu HANYA item yang terverifikasi terpilih di DOM.
    //    PERINGATAN: ini hanya membersihkan yang masih di DOM. Seleksi
    //    off-DOM (list virtual) hanya bisa dibersihkan tombol exit di atas —
    //    karena itu verifikasi akhir memakai selectionClean(), bukan DOM saja.
    var items = getPhotoItems();
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!isSelectedEl(it.el)) continue;
      var cb = findCheckbox(it.el);
      if (!cb) continue;
      try { cb.click(); } catch (e) { await clickCheckboxSequence(cb); }
      await pollSelected(it, false, 300);
    }
    await sleep(400);
    return selectionClean();
  }

  // ---------- panel ----------
  function updateStatus(msg) {
    state.statusText = msg || '';
    log(msg);
    var el = $('gp-status');
    if (el) el.textContent = state.statusText;
  }
  function updatePanel(full) {
    if (full) {
      try { state.domPhotoCount = getPhotoItems().length; } catch (e) { }
    }
    var stats = $('gp-stats');
    if (stats) {
      stats.textContent = 'Batch ' + state.batchIds.size + '/' + state.settings.batchSize +
        ' • Selesai ' + state.doneIds.size +
        ' • Gagal ' + state.failedIds.size +
        ' • Di DOM ' + state.domPhotoCount +
        ' • Terpilih(DOM) ' + countSelectedDom();
    }
    var fill = $('gp-progress-fill');
    if (fill) {
      var pct = state.settings.batchSize > 0 ? Math.min(100, (state.batchIds.size / state.settings.batchSize) * 100) : 0;
      fill.style.width = pct + '%';
    }
    var pauseBtn = $('gp-pause-btn');
    if (pauseBtn) {
      pauseBtn.textContent = state.paused
        ? (state.pauseReason === 'manual-download' ? '▶ Sudah Download, Lanjut' : '▶ Resume')
        : '⏸ Pause';
      pauseBtn.style.display = state.running ? 'block' : 'none';
    }
    var stopBtn = $('gp-stop-btn');
    if (stopBtn) stopBtn.style.display = state.running ? 'block' : 'none';
    var startBtn = $('gp-start-btn');
    if (startBtn) startBtn.disabled = state.running;
  }
  function readSettingsFromPanel() {
    var b = $('gp-batch-size'), w = $('gp-wait-sec');
    var ad = $('gp-auto-download'), sd = $('gp-skip-done');
    if (b) state.settings.batchSize = clampNum(b.value, 10, 2000, 500);
    if (w) state.settings.downloadWaitSec = clampNum(w.value, 0, 180, 20);
    if (ad) state.settings.autoDownload = !!ad.checked;
    if (sd) state.settings.skipDone = !!sd.checked;
    savePrefs();
    return state.settings;
  }
  function applySettingsToPanel() {
    var b = $('gp-batch-size'), w = $('gp-wait-sec');
    var ad = $('gp-auto-download'), sd = $('gp-skip-done');
    if (b) b.value = state.settings.batchSize;
    if (w) w.value = state.settings.downloadWaitSec;
    if (ad) ad.checked = state.settings.autoDownload;
    if (sd) sd.checked = state.settings.skipDone;
  }
  function createPanel() {
    if (document.getElementById('gp-select-all-container')) { state.panelEl = $('gp-select-all-container'); return; }
    var container = document.createElement('div');
    container.id = 'gp-select-all-container';
    container.innerHTML =
      '<div class="gp-panel-head"><span>📷 GP Select All v' + VERSION + '</span>' +
      '<button type="button" id="gp-collapse-btn" title="Ciutkan">–</button></div>' +
      '<div id="gp-panel-body">' +
      '<div id="gp-status" class="gp-status">' + state.statusText + '</div>' +
      '<div class="gp-progress"><div id="gp-progress-fill"></div></div>' +
      '<div id="gp-stats" class="gp-stats"></div>' +
      '<div class="gp-row"><label>Ukuran batch</label><input type="number" id="gp-batch-size" min="10" max="2000" step="10"></div>' +
      '<div class="gp-row"><label>Jeda tunggu download (detik)</label><input type="number" id="gp-wait-sec" min="0" max="180" step="5"></div>' +
      '<label class="gp-check"><input type="checkbox" id="gp-auto-download"> Auto-klik Download bawaan Google</label>' +
      '<label class="gp-check"><input type="checkbox" id="gp-skip-done"> Lewati file yang sudah terdownload (riwayat)</label>' +
      '<button type="button" id="gp-start-btn" class="gp-btn gp-btn-start">▶ Mulai Batch Download — SEMUA File</button>' +
      '<button type="button" id="gp-pause-btn" class="gp-btn gp-btn-secondary" style="display:none">⏸ Pause</button>' +
      '<button type="button" id="gp-stop-btn" class="gp-btn gp-btn-danger" style="display:none">⬛ STOP</button>' +
      '<div class="gp-grid2">' +
      '<button type="button" id="gp-select-visible-btn" class="gp-btn gp-btn-secondary">✓ Visible</button>' +
      '<button type="button" id="gp-clear-btn" class="gp-btn gp-btn-secondary">✗ Clear</button>' +
      '</div>' +
      '<div class="gp-grid2">' +
      '<button type="button" id="gp-debug-btn" class="gp-btn gp-btn-secondary">🔍 Debug</button>' +
      '<button type="button" id="gp-reset-btn" class="gp-btn gp-btn-secondary">🗑 Reset Riwayat</button>' +
      '</div>' +
      '<div class="gp-hint">Tab harus tetap aktif &amp; tidak ditutup. Zoom 50% disarankan agar lebih banyak foto ter-render. Batch besar + video: turunkan batch ke 100–250 bila ZIP gagal dibuat Google.</div>' +
      '</div>';
    document.body.appendChild(container);
    state.panelEl = container;
    applySettingsToPanel();

    $('gp-start-btn').onclick = function () { runBatch(); };
    $('gp-pause-btn').onclick = function () { togglePause(); };
    $('gp-stop-btn').onclick = function () { stopRun(); };
    $('gp-select-visible-btn').onclick = function () { selectVisible(); };
    $('gp-clear-btn').onclick = function () { manualClear(); };
    $('gp-debug-btn').onclick = function () { debugStructure(); };
    $('gp-reset-btn').onclick = function () {
      var ok = true;
      try { ok = window.confirm('Reset riwayat ' + state.doneIds.size + ' file selesai? Mulai berikutnya akan mengulang dari file pertama.'); } catch (e) { }
      if (!ok) return;
      state.doneIds.clear(); saveDone();
      updateStatus('Riwayat direset. Siap mengulang dari awal.');
      updatePanel(true);
    };
    $('gp-collapse-btn').onclick = function () {
      var body = $('gp-panel-body');
      var hidden = body.style.display === 'none';
      body.style.display = hidden ? 'block' : 'none';
      this.textContent = hidden ? '–' : '+';
    };
    ['gp-batch-size', 'gp-wait-sec', 'gp-auto-download', 'gp-skip-done'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('change', function () { readSettingsFromPanel(); updatePanel(false); });
    });
    updatePanel(true);
    log('Panel v' + VERSION + ' dibuat. Riwayat selesai: ' + state.doneIds.size + ' file.');
  }

  // ---------- pause / stop ----------
  function togglePause() {
    if (!state.running) return;
    if (state.paused) {
      state.paused = false;
      updateStatus('Melanjutkan...');
    } else {
      state.paused = true;
      state.pauseReason = 'user';
      updateStatus('Pause. Klik Resume untuk lanjut.');
    }
    updatePanel(false);
  }
  function stopRun() {
    state.cancelled = true;
    state.paused = false;
    updateStatus('STOP diminta. Seleksi saat ini TIDAK dibersihkan otomatis — cek dulu sebelum Mulai lagi.');
    updatePanel(false);
  }
  async function waitWhilePaused() {
    while (state.paused && !state.cancelled) {
      await sleep(200);
    }
  }

  // ---------- flush 1 batch ----------
  async function flushBatch(reason) {
    var ids = Array.from(state.batchIds);
    if (!ids.length) return true;
    log('Flush batch (' + reason + ') berisi ' + ids.length + ' file');
    readSettingsFromPanel();

    if (state.settings.autoDownload) {
      updateStatus('Batch ' + ids.length + ' terpilih. Klik Download bawaan Google...');
      updatePanel(false);
      var clicked = await clickNativeDownload();
      if (!clicked) {
        state.paused = true; state.pauseReason = 'manual-download';
        updateStatus('TOMBOL DOWNLOAD GOOGLE TIDAK DITEMUKAN. Klik Download di Google Photos secara manual, lalu tekan tombol "Sudah Download, Lanjut".');
        updatePanel(false);
        await waitWhilePaused();
        if (state.cancelled) return false;
      } else {
        // Tunggu ZIP batch: jeda di panel = waktu minimum. Selama dialog
        // konfirmasi / progress download Google masih terbuka, TUNGGU terus
        // (maks. +180 dtk) dan klik tombol konfirmasi bila muncul — clear
        // seleksi di tengah jalan bisa membatalkan ZIP yang belum jadi.
        var waitMs = state.settings.downloadWaitSec * 1000;
        var start = Date.now();
        var hardDeadline = start + waitMs + 180000;
        var lastConfirmAt = 0;
        while (true) {
          if (state.cancelled) {
            updateStatus('STOP saat menunggu ZIP batch. Batch BELUM ditandai selesai — periksa folder Downloads untuk memastikan ZIP batch ini benar-benar terunduh, lalu Mulai lagi / Clear manual.');
            return false;
          }
          var now = Date.now();
          var confirmBtn = findDownloadConfirmButton();
          // Klik konfirmasi; bila dialog tidak hilang (klik tidak terdaftar),
          // coba lagi tiap 3 dtk — jangan spam klik tiap polling.
          if (confirmBtn && now - lastConfirmAt >= 3000) {
            lastConfirmAt = now;
            log('Klik konfirmasi Download di dialog Google: "' + attributeLabel(confirmBtn) + '"');
            try { confirmBtn.click(); } catch (e) { }
            await sleep(600);
            continue;
          }
          var busy = downloadBusy();
          if (now >= start + waitMs && !busy) break;
          if (now >= hardDeadline) {
            log('Dialog/progress download masih ada setelah batas tunggu — lanjut dengan hati-hati.');
            break;
          }
          if (busy) {
            updateStatus('Google sedang menyiapkan/mengunduh ZIP batch (dialog/progress terbuka). Menunggu sampai selesai (jangan klik apa pun di halaman)...');
          } else {
            var remain = Math.ceil((start + waitMs - now) / 1000);
            updateStatus('Download batch dimulai. Menunggu ' + remain + ' dtk sebelum clear & lanjut (jangan klik apa pun di halaman)...');
          }
          await sleep(500);
        }
      }
    } else {
      state.paused = true; state.pauseReason = 'manual-download';
      updateStatus('Batch ' + ids.length + ' siap (' + reason + '). Klik Download di Google Photos secara manual, lalu tekan "Sudah Download, Lanjut".');
      updatePanel(false);
      await waitWhilePaused();
      if (state.cancelled) return false;
    }

    // Tandai selesai SEBELUM clear: walau clear gagal, file ini tidak di-select ulang.
    ids.forEach(function (id) { state.doneIds.add(id); });
    saveDone();

    var cleared = await clearSelection();
    while (!cleared && !state.cancelled) {
      state.paused = true; state.pauseReason = 'clear-selection';
      updateStatus('Batch sudah terdownload & ditandai selesai, tapi seleksi Google Photos belum bersih. Klik tombol X/back di Google Photos ATAU tombol Clear di panel ini, lalu tekan Resume.');
      updatePanel(false);
      await waitWhilePaused();
      if (state.cancelled) return false;
      cleared = selectionClean() || await clearSelection();
    }
    if (state.cancelled) return false;

    state.batchIds.clear();
    updateStatus('Batch selesai. Total selesai: ' + state.doneIds.size + ' file. Lanjut batch berikutnya...');
    updatePanel(true);
    return true;
  }

  // ---------- mesin utama ----------
  async function runBatch() {
    if (state.running) return;
    readSettingsFromPanel();
    // Internal batch dibangun ulang dari seleksi Google Photos yang benar-benar ada,
    // supaya seleksi basi dari run sebelumnya tidak mengacaukan hitungan.
    state.batchIds.clear();
    state.seenIds.clear();
    state.failedIds.clear();
    state.attempts.clear();
    state.running = true;
    state.cancelled = false;
    state.paused = false;
    state.pauseReason = '';
    updatePanel(true);

    var scroller = getScroller();
    log('Scroller: ' + (scroller ? scroller.tagName + '.' + (scroller.className || '') : 'null'));
    try {
      updateStatus('Mulai dari atas library... Turunkan zoom ke 50% bila perlu. JANGAN tutup tab ini.');
      if (scroller) scroller.scrollTop = 0;
      try { window.scrollTo(0, 0); } catch (e) { }
      await sleep(800);

      var stall = 0;
      var lastSeenSize = 0;
      var lastDomCount = 0;
      var rescueAttempts = 0;

      while (!state.cancelled) {
        await waitWhilePaused();
        if (state.cancelled) break;
        scroller = getScroller() || scroller;
        var items = getPhotoItems();
        state.domPhotoCount = items.length;
        var domGrewThisCycle = items.length > lastDomCount;
        lastDomCount = items.length;
        var newInCycle = 0;
        var flushedThisCycle = false;

        for (var i = 0; i < items.length; i++) {
          if (state.cancelled) break;
          await waitWhilePaused();
          if (state.cancelled) break;
          var it = items[i];
          // Margin 50% viewport: item overscan virtualizer yang baru saja di
          // bawah lipatan ikut diproses sekarang — klik checkbox sintetis
          // tetap sah, dan item tidak sempat terbuang DOM sebelum diproses.
          if (!isInScrollerViewport(it.el, scroller, scroller ? scroller.clientHeight * 0.5 : 0)) continue;
          if (state.batchIds.size >= state.settings.batchSize) break;

          if (isDone(it.id)) continue;
          if (state.batchIds.has(it.id)) continue;
          if (!state.seenIds.has(it.id)) { state.seenIds.add(it.id); newInCycle++; }

          if (isSelectedEl(it.el)) {
            state.batchIds.add(it.id);
          } else if ((state.attempts.get(it.id) || 0) >= MAX_ATTEMPTS) {
            continue;
          } else {
            await ensureSelected(it);
          }
          updatePanel(false);

          if (state.batchIds.size >= state.settings.batchSize) {
            var ok = await flushBatch('batch-penuh');
            flushedThisCycle = true;
            if (!ok && state.cancelled) break;
            // Jangan scroll dulu: siklus berikutnya memindai viewport yang sama,
            // melewati yang sudah selesai, dan mengerjakan sisa item di viewport ini.
            break;
          }
        } // for items

        if (state.cancelled) break;
        updatePanel(true);
        updateStatus('Batch ' + state.batchIds.size + '/' + state.settings.batchSize +
          ' • Selesai ' + state.doneIds.size + ' • Terlihat di DOM ' + items.length +
          ' • Terlewat/gagal ' + state.failedIds.size);

        if (flushedThisCycle) { await sleep(400); continue; }

        // Scroll selangkah
        var prevTop = scroller.scrollTop;
        var prevWinY = window.scrollY || 0;
        var step = Math.max(280, Math.floor(scroller.clientHeight * 0.75));
        scroller.scrollTop += step;
        await sleep(650);
        // Scroller utama tidak bergerak sama sekali (salah tangkap): coba
        // scrollingElement, lalu window.scrollTo sebagai fallback.
        if (Math.abs(scroller.scrollTop - prevTop) < 1 && Math.abs((window.scrollY || 0) - prevWinY) < 1) {
          var seAlt = document.scrollingElement || document.documentElement;
          if (seAlt && seAlt !== scroller) { try { seAlt.scrollTop += step; } catch (e) { } }
          await sleep(200);
          if (Math.abs((window.scrollY || 0) - prevWinY) < 1) {
            try { window.scrollTo(0, prevWinY + step); } catch (e) { }
          }
          await sleep(300);
        }

        var atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 40;
        var grew = state.seenIds.size > lastSeenSize;
        if (atBottom) {
          scroller.scrollTop = scroller.scrollHeight;
          await sleep(1500);
          if (newInCycle === 0 && !grew && !domGrewThisCycle) stall++; else stall = 0;
          lastSeenSize = state.seenIds.size;
          if (stall >= 4) {
            // Penyelamatan: banyak item ada di DOM tapi belum pernah ter-seen —
            // hampir pasti scroller yang dipakai salah (mis. sidebar di v2.0).
            // Deteksi ulang scroller & paksa scroll ke dasar, jangan selesai dulu.
            var accounted = state.seenIds.size + state.doneIds.size;
            if (accounted < items.length * 0.9 && rescueAttempts < 2) {
              rescueAttempts++;
              updateStatus('Banyak foto di DOM belum terproses — scroller mungkin salah tangkap. Mencoba ulang deteksi scroller (upaya ' + rescueAttempts + '/2)...');
              cachedScroller = null;
              scroller = getScroller();
              if (scroller) { scroller.scrollTop = scroller.scrollHeight; }
              var docEl = document.scrollingElement;
              if (docEl && docEl !== scroller) { try { docEl.scrollTop = docEl.scrollHeight; } catch (e) { } }
              stall = 0;
              await sleep(1500);
              continue;
            }
            if (state.batchIds.size > 0) {
              updateStatus('Di dasar infinite-scroll. Flush sisa batch (' + state.batchIds.size + ' file)...');
              var okFinal = await flushBatch('batch-terakhir');
              if (!okFinal && state.cancelled) break;
              // Beri kesempatan item baru termuat, lalu pastikan sekali lagi di dasar.
              stall = 0;
              rescueAttempts = 0;
              await sleep(900);
              continue;
            }
            break;
          }
        } else {
          stall = 0;
          lastSeenSize = state.seenIds.size;
          if (Math.abs(scroller.scrollTop - prevTop) < 5 && Math.abs((window.scrollY || 0) - prevWinY) < 5) {
            // Scroller tidak bergerak: coba scrollingElement bawaan + window.
            var fallback = document.scrollingElement || document.documentElement;
            if (fallback && fallback !== scroller) { cachedScroller = fallback; scroller = fallback; }
            try { window.scrollTo(0, (window.scrollY || 0) + step); } catch (e) { }
            stall++;
            if (stall >= 6) { updateStatus('Scroll macet — scroller tidak ditemukan dengan benar. Klik Debug lalu kirim hasilnya.'); break; }
          }
        }
      }
    } catch (err) {
      console.error('[GP-SelectAll] error', err);
      updateStatus('Error: ' + (err && err.message ? err.message : err) + ' — klik Debug & kirim console (F12).');
    } finally {
      var wasCancelled = state.cancelled;
      state.running = false;
      state.paused = false;
      state.pauseReason = '';
      updatePanel(true);
      if (!wasCancelled) {
        if (state.failedIds.size > 0) {
          updateStatus('SELESAI di dasar. Selesai terdownload: ' + state.doneIds.size + '. GAGAL select: ' + state.failedIds.size + ' file — scroll ke atas viewport-nya, zoom 50%, lalu Mulai lagi (file gagal akan dicoba ulang, yang selesai dilewati).');
        } else {
          updateStatus('✅ SELESAI. Semua file ter-select & terdownload per batch. Total selesai: ' + state.doneIds.size + ' file.');
        }
      }
      log('Run berakhir. done=' + state.doneIds.size + ' failed=' + state.failedIds.size);
    }
  }

  async function selectVisible() {
    if (state.running) return;
    readSettingsFromPanel();
    var scroller = getScroller();
    var items = getPhotoItems();
    var proses = 0, berhasil = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!isInScrollerViewport(it.el, scroller, scroller ? scroller.clientHeight * 0.5 : 0)) continue;
      if (isDone(it.id)) continue;
      proses++;
      if (state.batchIds.has(it.id) || isSelectedEl(it.el)) { state.batchIds.add(it.id); berhasil++; continue; }
      if (await ensureSelected(it)) berhasil++;
      updatePanel(false);
      await sleep(30);
    }
    updateStatus('Visible: ' + berhasil + '/' + proses + ' terpilih. Total terpilih(DOM): ' + countSelectedDom());
    updatePanel(true);
  }

  async function manualClear() {
    if (state.running) { updateStatus('Hentikan run dulu (STOP) sebelum Clear manual.'); return; }
    updateStatus('Membersihkan seleksi...');
    var ok = await clearSelection();
    if (ok) state.batchIds.clear();
    updateStatus(ok ? 'Seleksi dibersihkan.' : 'Clear BELUM bersih — coba klik tombol X/back di header Google Photos.');
    updatePanel(true);
  }

  // ---------- debug ----------
  function debugStructure() {
    var scroller = getScroller();
    var items = getPhotoItems();
    function rectOf(el) {
      if (!el || !el.getBoundingClientRect) return null;
      var r = el.getBoundingClientRect();
      return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
    }
    function describeItem(it) {
      if (!it) return null;
      var cb = findCheckbox(it.el);
      return {
        id: it.id,
        tag: it.el.tagName,
        cls: String(it.el.className || '').slice(0, 120),
        role: it.el.getAttribute('role'),
        selected: isSelectedEl(it.el),
        rect: rectOf(it.el),
        checkbox: cb ? {
          tag: cb.tagName,
          cls: String(cb.className || '').slice(0, 120),
          role: cb.getAttribute('role'),
          ariaChecked: cb.getAttribute('aria-checked'),
          ariaLabel: cb.getAttribute('aria-label'),
          html: (cb.outerHTML || '').slice(0, 600),
          rect: rectOf(cb)
        } : null,
        html: (it.el.outerHTML || '').slice(0, 5000)
      };
    }
    var firstSelected = null, firstUnselected = null;
    for (var si = 0; si < items.length; si++) {
      if (!firstSelected && isSelectedEl(items[si].el)) firstSelected = items[si];
      if (!firstUnselected && !isSelectedEl(items[si].el)) firstUnselected = items[si];
      if (firstSelected && firstUnselected) break;
    }
    var sample = [describeItem(firstSelected), describeItem(firstUnselected)].filter(Boolean);
    // Detail checkbox terpilih mentah: membantu membedakan checkbox foto vs
    // checkbox header/tanggal yang ikut aria-checked=true.
    var selectedCheckboxDetails = [];
    var rawSelected = document.querySelectorAll('[role="checkbox"][aria-checked="true"]');
    for (var ci = 0; ci < rawSelected.length && selectedCheckboxDetails.length < 15; ci++) {
      var ccb = rawSelected[ci];
      if (inPanel(ccb)) continue;
      var ancestors = [];
      var cur = ccb.parentElement;
      for (var anc = 0; anc < 5 && cur; anc++) { ancestors.push(String(cur.className || '').slice(0, 60)); cur = cur.parentElement; }
      var photoHref = null;
      var walk = ccb;
      for (var w = 0; w < 10 && walk && !photoHref; w++) {
        var aLink = walk.querySelector ? walk.querySelector('a[href*="/photo/"]') : null;
        if (aLink) photoHref = aLink.getAttribute('href');
        walk = walk.parentElement;
      }
      selectedCheckboxDetails.push({
        ariaLabel: ccb.getAttribute('aria-label'),
        isPhotoCheckbox: isPhotoCheckbox(ccb),
        rect: rectOf(ccb),
        ancestorsCls: ancestors,
        closestPhotoHref: photoHref
      });
    }
    var headerButtons = visibleButtons().filter(function (b) {
      return b.getBoundingClientRect().top < 140;
    }).map(function (b) {
      var r = b.getBoundingClientRect();
      return { label: attributeLabel(b).slice(0, 80), top: Math.round(r.top), left: Math.round(r.left), tag: b.tagName, role: b.getAttribute('role') };
    });
    var menuItemsInDom = [];
    var menuEls2 = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
    for (var mi = 0; mi < menuEls2.length && menuItemsInDom.length < 30; mi++) {
      menuItemsInDom.push({ label: attributeLabel(menuEls2[mi]).slice(0, 80), visible: isVisibleEl(menuEls2[mi]) });
    }
    var openButtonsSample = visibleButtons().filter(function (b) {
      return /^open\b/i.test(attributeLabel(b));
    }).slice(0, 3).map(function (b) {
      var link = null;
      var walk2 = b;
      for (var w2 = 0; w2 < 10 && walk2 && !link; w2++) {
        if (walk2.matches && walk2.matches('a[href*="/photo/"]')) link = walk2;
        else if (walk2.querySelector) {
          var foundLink = walk2.querySelector('a[href*="/photo/"]');
          if (foundLink && walk2.querySelectorAll('[role="checkbox"]').length <= 1) link = foundLink;
        }
        walk2 = walk2.parentElement;
      }
      return {
        label: attributeLabel(b).slice(0, 80),
        html: (b.outerHTML || '').slice(0, 500),
        closestPhotoAnchorHref: link ? link.getAttribute('href') : null,
        rect: rectOf(b)
      };
    });
    var scrollCandidatesDetail = scrollCandidates().slice(0, 12).map(function (c) {
      var r = c.el.getBoundingClientRect ? c.el.getBoundingClientRect() : { top: 0, left: 0, width: 0, height: 0 };
      return {
        tag: c.el.tagName,
        cls: String(c.el.className || '').slice(0, 80),
        isScrollingElement: c.el === document.scrollingElement,
        rectTop: Math.round(r.top), rectLeft: Math.round(r.left),
        rectWidth: Math.round(r.width), rectHeight: Math.round(r.height),
        scrollHeight: c.el.scrollHeight,
        clientHeight: c.el.clientHeight,
        scrollTop: c.el.scrollTop,
        photoLinks: c.photoLinks,
        thumbs: c.thumbs,
        score: c.score
      };
    });
    var firstItemAncestors = [];
    if (items.length) {
      var ancCur = items[0].el;
      for (var aDepth = 0; aDepth < 15 && ancCur; aDepth++) {
        var aStyle = null;
        try { aStyle = window.getComputedStyle(ancCur); } catch (e) { }
        firstItemAncestors.push({
          tag: ancCur.tagName,
          cls: String(ancCur.className || '').slice(0, 80),
          scrollHeight: ancCur.scrollHeight,
          clientHeight: ancCur.clientHeight,
          scrollTop: ancCur.scrollTop,
          overflowY: aStyle ? aStyle.overflowY : null,
          rect: rectOf(ancCur)
        });
        ancCur = ancCur.parentElement;
      }
    }
    var info = {
      version: VERSION,
      url: location.href,
      windowMetrics: {
        scrollY: window.scrollY,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        docScrollHeight: document.documentElement ? document.documentElement.scrollHeight : null,
        docClientHeight: document.documentElement ? document.documentElement.clientHeight : null,
        bodyScrollHeight: document.body ? document.body.scrollHeight : null,
        scrollingElementTag: document.scrollingElement ? document.scrollingElement.tagName : null
      },
      firstItemAncestors: firstItemAncestors,
      counts: {
        imgGoogleusercontent: document.querySelectorAll('img[src*="googleusercontent"]').length,
        dataLatestBg: document.querySelectorAll('[data-latest-bg]').length,
        photoLinks: document.querySelectorAll('a[href*="/photo/"]').length,
        checkboxes: document.querySelectorAll('[role="checkbox"]').length,
        selectedCheckboxes: countSelectedDom(),
        rawSelectedCheckboxes: rawSelected.length,
        photoItemsFound: items.length,
        selectionToolbarPresent: hasSelectionToolbar(),
        downloadBusy: downloadBusy(),
        downloadConfirmPresent: !!findDownloadConfirmButton()
      },
      scroller: scroller ? { tag: scroller.tagName, cls: String(scroller.className).slice(0, 120), scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight } : null,
      scrollCandidates: scrollCandidatesDetail,
      sampleItems: sample,
      selectedCheckboxDetails: selectedCheckboxDetails,
      headerButtons: headerButtons,
      menuItemsInDom: menuItemsInDom,
      openButtonsSample: openButtonsSample,
      state: snapshot()
    };
    console.log('[GP-SelectAll] DEBUG\n' + JSON.stringify(info, null, 2));
    try {
      var blob = new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'gp-selectall-debug.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    } catch (e) { }
    updateStatus('Debug tersimpan ke gp-selectall-debug.json + console (F12). Kirim file itu bila minta bantuan.');
  }

  function snapshot() {
    return {
      version: VERSION,
      running: state.running,
      paused: state.paused,
      pauseReason: state.pauseReason,
      status: state.statusText,
      batchCount: state.batchIds.size,
      batchSize: state.settings.batchSize,
      doneCount: state.doneIds.size,
      failedCount: state.failedIds.size,
      seenCount: state.seenIds.size,
      domPhotoCount: state.domPhotoCount,
      domSelectedCount: countSelectedDom(),
      settings: {
        batchSize: state.settings.batchSize,
        downloadWaitSec: state.settings.downloadWaitSec,
        autoDownload: state.settings.autoDownload,
        skipDone: state.settings.skipDone
      }
    };
  }

  // ---------- pesan dari popup ----------
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || !msg.type) return;
      try {
        if (msg.type === 'GP_START') {
          if (msg.settings) {
            if (msg.settings.batchSize != null) state.settings.batchSize = clampNum(msg.settings.batchSize, 10, 2000, 500);
            if (msg.settings.downloadWaitSec != null) state.settings.downloadWaitSec = clampNum(msg.settings.downloadWaitSec, 0, 180, 20);
            if (msg.settings.autoDownload != null) state.settings.autoDownload = !!msg.settings.autoDownload;
            if (msg.settings.skipDone != null) state.settings.skipDone = !!msg.settings.skipDone;
            applySettingsToPanel(); savePrefs();
          }
          runBatch();
        } else if (msg.type === 'GP_STOP') {
          stopRun();
        } else if (msg.type === 'GP_PAUSE_TOGGLE') {
          togglePause();
        } else if (msg.type === 'GP_SELECT_VISIBLE') {
          selectVisible();
        } else if (msg.type === 'GP_CLEAR') {
          manualClear();
        } else if (msg.type === 'GP_GET_STATUS') {
          sendResponse({ ok: true, status: snapshot() });
          return;
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message || err) });
        return;
      }
      sendResponse({ ok: true, status: snapshot() });
    });
  }

  // ---------- init ----------
  loadDone();
  loadPrefs();
  function init() {
    if (!document.body) { setTimeout(init, 300); return; }
    createPanel();
    if (state.doneIds.size > 0) {
      updateStatus('Riwayat selesai: ' + state.doneIds.size + ' file akan dilewati. Klik 🗑 Reset Riwayat bila ingin mengulang dari awal.');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  // Google Photos adalah SPA: pastikan panel tetap ada setelah navigasi internal.
  setInterval(function () {
    if (document.body && !document.getElementById('gp-select-all-container')) createPanel();
    else if (!state.running) updatePanel(false);
  }, 2500);

  // Hook untuk tes otomatis (tests/fixture.html) — tidak dipakai UI normal.
  window.__gpSelectAllV2Hook = {
    version: VERSION,
    getPhotoItems: getPhotoItems,
    getPhotoId: getPhotoId,
    ensureSelected: ensureSelected,
    runBatch: runBatch,
    flushBatch: flushBatch,
    snapshot: snapshot,
    configure: function (s) {
      if (!s) return;
      if (s.batchSize != null) state.settings.batchSize = s.batchSize;
      if (s.downloadWaitSec != null) state.settings.downloadWaitSec = s.downloadWaitSec;
      if (s.autoDownload != null) state.settings.autoDownload = s.autoDownload;
      if (s.skipDone != null) state.settings.skipDone = s.skipDone;
      applySettingsToPanel();
    },
    state: state
  };
  log('Extension v' + VERSION + ' loaded');
})();
