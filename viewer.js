/* ==========================================================================
 * 旅人志 · 统一图片查看器（v54）
 * --------------------------------------------------------------------------
 * 一个组件替换全站所有看图入口，行为完全一致：
 *   · 双指捏合缩放 / 双指拖动（触力）
 *   · 双击（或桌面双击）放大到 2.5×，再双击还原
 *   · 放大后单指/鼠标拖拽查看细节，拖到边再继续拖 → 翻到上一张/下一张
 *   · 未放大时左右滑动翻页（带阻尼回弹）
 *   · 桌面：滚轮在光标位置缩放、← → 翻页、Esc 关闭
 *   · 保留原有左右箭头与关闭按钮（由主脚本委托调用这里）
 *
 * 手势边界（为什么不和页面滚动打架）：
 *   #lightbox 覆盖全屏且 touch-action:none，触摸滚动不会链到 #screenWrap；
 *   同时监听 touchmove 做 preventDefault 兜底。缩放/拖动只在「查看器打开」时
 *   接管，关闭后不留任何全局事件状态。
 *
 * 只回收自己创建的 blob URL：页面里的缩略图用的是另一批 URL，
 * 关灯箱时绝不能一起 revoke（v53 之前就是这么把详情页图片弄白屏的）。
 * ========================================================================== */
(function () {
  'use strict';

  var MAX_SCALE = 5;
  var DOUBLE_TAP_SCALE = 2.5;

  var st = {
    items: [],      // [{ url }]
    i: 0,
    scale: 1,
    tx: 0,
    ty: 0,
    open: false,
    busy: false,
    owned: []       // 本组件创建的 blob URL，关闭时回收
  };

  var stage = null;   // #lightboxContent
  var img = null;     // 当前图片
  var counter = null;
  var box = null;     // #lightbox

  var ptrs = new Map();
  var mode = '';      // 'swipe' | 'pan' | 'pinch' | ''
  var start = { x: 0, y: 0, tx: 0, ty: 0, dist: 0, scale: 1, t: 0, edge: 0 };
  var lastTap = { t: 0, x: 0, y: 0 };

  function $id(id) { return document.getElementById(id); }

  /* ---------------- DOM ---------------- */

  function ensureDom() {
    if (stage && img) return true;
    box = $id('lightbox');
    stage = $id('lightboxContent');
    if (!box || !stage) return false;

    // 保留 #lightbox 里原有的按钮，只替换内容区
    stage.innerHTML = '<img id="lvbImg" class="lightbox-img" alt="" draggable="false">'
      + '<div id="lvbCounter" class="absolute bottom-6 left-0 right-0 text-center text-white text-[12px]" style="pointer-events:none;"></div>';
    img = $id('lvbImg');
    counter = $id('lvbCounter');

    // 结构：img 由 flex 居中，变换以自身中心为原点
    img.style.transformOrigin = 'center center';
    img.style.willChange = 'transform';
    img.style.touchAction = 'none';
    img.style.webkitUserSelect = 'none';
    img.style.userSelect = 'none';

    box.style.touchAction = 'none';
    box.style.overscrollBehavior = 'contain';

    bind();
    return true;
  }

  function stagePoint(clientX, clientY) {
    var r = stage.getBoundingClientRect();
    return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) };
  }

  function bounds() {
    if (!img || !stage) return { mx: 0, my: 0 };
    var sw = stage.clientWidth, sh = stage.clientHeight;
    var iw = img.offsetWidth, ih = img.offsetHeight;
    return {
      mx: Math.max(0, (iw * st.scale - sw) / 2),
      my: Math.max(0, (ih * st.scale - sh) / 2)
    };
  }

  function clampT() {
    var b = bounds();
    st.tx = Math.max(-b.mx, Math.min(b.mx, st.tx));
    st.ty = Math.max(-b.my, Math.min(b.my, st.ty));
    // 像素取整，缩放后文字/边缘不发虚
    st.tx = Math.round(st.tx * 100) / 100;
    st.ty = Math.round(st.ty * 100) / 100;
  }

  function apply(animate) {
    if (!img) return;
    img.style.transition = animate ? 'transform .22s cubic-bezier(.22,.61,.36,1)' : 'none';
    img.style.transform = 'translate3d(' + st.tx + 'px,' + st.ty + 'px,0) scale(' + st.scale + ')';
  }

  function current() { return st.items[st.i] || null; }

  function updateChrome() {
    if (counter) {
      counter.textContent = st.items.length > 1 ? (st.i + 1) + ' / ' + st.items.length : '';
    }
    if (box) {
      var one = st.items.length <= 1;
      var prev = box.querySelector('[data-lightbox="prev"]');
      var next = box.querySelector('[data-lightbox="next"]');
      if (prev) prev.style.display = one ? 'none' : '';
      if (next) next.style.display = one ? 'none' : '';
    }
  }

  function setSrc() {
    var it = current();
    if (!it) return;
    img.style.transition = 'none';
    img.style.transform = 'translate3d(0,0,0) scale(1)';
    st.scale = 1; st.tx = 0; st.ty = 0;
    img.src = it.url;
    updateChrome();
  }

  /* ---------------- 指针手势 ---------------- */

  function onDown(e) {
    if (!st.open) return;
    // 箭头/关闭按钮自己处理
    if (e.target && e.target.closest && e.target.closest('[data-lightbox]')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (st.busy) return;

    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* 老内核忽略 */ }

    if (ptrs.size === 1) {
      start.x = e.clientX; start.y = e.clientY;
      start.tx = st.tx; start.ty = st.ty;
      start.t = Date.now(); start.edge = 0;
      mode = st.scale > 1.01 ? 'pan' : 'swipe';
      img.style.transition = 'none';
    } else if (ptrs.size === 2) {
      var p = Array.from(ptrs.values());
      start.dist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
      start.scale = st.scale;
      start.tx = st.tx; start.ty = st.ty;
      mode = 'pinch';
      img.style.transition = 'none';
    }
  }

  function onMove(e) {
    if (!st.open || !ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (mode === 'pinch' && ptrs.size >= 2) {
      var p = Array.from(ptrs.values());
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
      var ns = Math.max(1, Math.min(MAX_SCALE, start.scale * (d / start.dist)));
      var m = stagePoint((p[0].x + p[1].x) / 2, (p[0].y + p[1].y) / 2);
      var k = ns / start.scale;
      st.scale = ns;
      // 让捏合中点下的那块画面保持不动
      st.tx = m.x - k * (m.x - start.tx);
      st.ty = m.y - k * (m.y - start.ty);
      clampT();
      apply(false);
      return;
    }

    var dx = e.clientX - start.x;
    var dy = e.clientY - start.y;

    if (mode === 'pan') {
      var b = bounds();
      var nx = start.tx + dx;
      // 记录「拖到边还想继续」的溢出量，抬手时据此翻页
      if (Math.abs(dx) >= Math.abs(dy)) {
        start.edge = nx > b.mx ? nx - b.mx : (nx < -b.mx ? nx + b.mx : 0);
      }
      st.tx = nx; st.ty = start.ty + dy;
      clampT();
      apply(false);
      return;
    }

    if (mode === 'swipe') {
      // 未放大：只有横向优先接管，纵向交给页面（但查看器里页面本来就不动）
      if (Math.abs(dx) <= Math.abs(dy)) return;
      var w = stage.clientWidth;
      st.tx = Math.min(Math.abs(dx) * 0.55, w * 0.32) * (dx < 0 ? -1 : 1);
      st.ty = 0;
      apply(false);
    }
  }

  function onUp(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    var was = mode;

    if (was === 'pinch') {
      if (st.scale < 1.02) { st.scale = 1; st.tx = 0; st.ty = 0; }
      else clampT();
      apply(true);
      if (ptrs.size === 1) {
        var rest = Array.from(ptrs.values())[0];
        start.x = rest.x; start.y = rest.y;
        start.tx = st.tx; start.ty = st.ty; start.t = Date.now(); start.edge = 0;
        mode = 'pan';
      } else { mode = ''; }
      return;
    }

    if (was === 'pan') {
      if (start.edge && Math.abs(start.edge) > 78 && st.items.length > 1) {
        goTo(st.i + (start.edge < 0 ? 1 : -1), start.edge < 0 ? 1 : -1);
        mode = '';
        return;
      }
      clampT();
      apply(true);
      mode = '';
      maybeTap(e);
      return;
    }

    if (was === 'swipe') {
      var dx = e.clientX - start.x;
      var dy = e.clientY - start.y;
      var dt = Math.max(1, Date.now() - start.t);
      var v = Math.abs(dx) / dt;                      // px / ms
      var th = Math.min(70, stage.clientWidth * 0.16);
      if (Math.abs(dx) > Math.abs(dy) * 1.2 && (Math.abs(dx) > th || v > 0.45)) {
        goTo(st.i + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
      } else {
        st.tx = 0; st.ty = 0;
        apply(true);
        maybeTap(e);
      }
      mode = '';
    }
  }

  function onCancel(e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    mode = '';
    if (st.scale < 1.02) { st.scale = 1; }
    st.tx = 0; st.ty = 0;
    clampT();
    apply(true);
  }

  function maybeTap(e) {
    var dx = Math.abs(e.clientX - start.x);
    var dy = Math.abs(e.clientY - start.y);
    if (dx > 12 || dy > 12) { lastTap.t = 0; return; }
    var now = Date.now();
    if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
      lastTap.t = 0;
      toggleZoom(e.clientX, e.clientY);
    } else {
      lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  }

  function toggleZoom(cx, cy) {
    if (st.scale > 1.05) {
      st.scale = 1; st.tx = 0; st.ty = 0;
      apply(true);
      return;
    }
    var m = stagePoint(cx, cy);
    var ns = DOUBLE_TAP_SCALE;
    var k = ns / st.scale;
    st.scale = ns;
    st.tx = m.x - k * (m.x - st.tx);
    st.ty = m.y - k * (m.y - st.ty);
    clampT();
    apply(true);
  }

  function onWheel(e) {
    if (!st.open) return;
    e.preventDefault();
    var m = stagePoint(e.clientX, e.clientY);
    var factor = Math.exp(-e.deltaY * 0.0016);
    var ns = Math.max(1, Math.min(MAX_SCALE, st.scale * factor));
    var k = ns / st.scale;
    st.scale = ns;
    st.tx = m.x - k * (m.x - st.tx);
    st.ty = m.y - k * (m.y - st.ty);
    if (st.scale <= 1.001) { st.scale = 1; st.tx = 0; st.ty = 0; }
    clampT();
    apply(false);
  }

  /* ---------------- 翻页 ---------------- */

  function goTo(n, dir) {
    if (st.busy) return;
    if (n < 0 || n >= st.items.length) {
      st.tx = 0; st.ty = 0;
      apply(true);
      return;
    }
    var w = stage.clientWidth;
    st.busy = true;
    st.scale = 1; st.ty = 0;
    st.tx = dir > 0 ? -w * 0.9 : w * 0.9;
    apply(true);

    setTimeout(function () {
      st.i = n;
      setSrc();                                    // 复位 transform + 换图
      st.tx = dir > 0 ? w * 0.9 : -w * 0.9;
      apply(false);
      requestAnimationFrame(function () {
        st.tx = 0; st.ty = 0;
        apply(true);
      });
      st.busy = false;
    }, 170);
  }

  function next() { if (st.open && st.i < st.items.length - 1) goTo(st.i + 1, 1); }
  function prev() { if (st.open && st.i > 0) goTo(st.i - 1, -1); }

  /* ---------------- 绑定 ---------------- */

  function bind() {
    stage.addEventListener('pointerdown', onDown, { passive: true });
    stage.addEventListener('pointermove', onMove, { passive: true });
    stage.addEventListener('pointerup', onUp, { passive: true });
    stage.addEventListener('pointercancel', onCancel, { passive: true });
    box.addEventListener('wheel', onWheel, { passive: false });
    // 兜底：即使某些内核没按 touch-action 处理，也不让触摸滑动冒到页面
    box.addEventListener('touchmove', function (e) {
      if (!st.open) return;
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    // 桌面键盘
    document.addEventListener('keydown', function (e) {
      if (!st.open) return;
      if (e.key === 'Escape') { close(); }
      else if (e.key === 'ArrowLeft') { prev(); }
      else if (e.key === 'ArrowRight') { next(); }
    });
    // 桌面双击（pointerup 的 maybeTap 已覆盖，这里补 dblclick 兜底）
    stage.addEventListener('dblclick', function (e) {
      if (!st.open) return;
      if (e.target && e.target.closest && e.target.closest('[data-lightbox]')) return;
      e.preventDefault();
      toggleZoom(e.clientX, e.clientY);
    });
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  function openItems(items, index) {
    if (!ensureDom()) return false;
    if (!items || !items.length) return false;
    st.items = items;
    st.i = Math.min(Math.max(0, index || 0), items.length - 1);
    st.open = true;
    st.busy = false;
    ptrs.clear();
    mode = '';
    lastTap = { t: 0, x: 0, y: 0 };
    box.classList.remove('hidden');
    box.classList.add('flex');
    setSrc();
    return true;
  }

  function close() {
    var wasOpen = st.open;
    st.open = false;
    st.busy = false;
    ptrs.clear();
    mode = '';
    if (box) { box.classList.add('hidden'); box.classList.remove('flex'); }
    if (img) {
      img.removeAttribute('src');
      img.style.transition = 'none';
      img.style.transform = 'translate3d(0,0,0) scale(1)';
    }
    st.items = []; st.i = 0; st.scale = 1; st.tx = 0; st.ty = 0;
    // 只回收自己创建的：
    // 页面缩略图用的 blob URL 属于页面，revoke 掉会让详情页图片变白
    st.owned.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (err) { /* ignore */ } });
    st.owned = [];
    return wasOpen;
  }

  async function openKeys(keys, index) {
    var list = (keys || []).filter(Boolean);
    if (!list.length) return false;
    var items = [];
    for (var i = 0; i < list.length; i++) {
      var u = null;
      try { u = await getImageUrl(list[i]); } catch (err) { u = null; }
      if (u) { items.push({ url: u }); st.owned.push(u); }
    }
    if (!items.length) return false;
    return openItems(items, index || 0);
  }

  async function openEntry(entryId, index) {
    var e = (store.entries || []).find(function (x) { return String(x.id) === String(entryId); });
    if (!e || !e.images || !e.images.length) return false;
    return openKeys(e.images, index || 0);
  }

  /* ---------------- 对外 ---------------- */

  window.ImageViewer = {
    open: openItems,
    openUrls: function (urls, index) {
      var list = (urls || []).filter(Boolean);
      return openItems(list.map(function (u) { return { url: u }; }), index || 0);
    },
    openKeys: openKeys,
    openEntry: openEntry,
    next: next,
    prev: prev,
    close: close,
    refresh: function () { updateChrome(); },
    isOpen: function () { return st.open; },
    // 供自动化测试读取内部状态
    getState: function () {
      return { open: st.open, i: st.i, n: st.items.length, scale: st.scale, tx: st.tx, ty: st.ty };
    }
  };

  /* 全站看图入口统一在这一个委托里（不改主脚本那串超长选择器） */
  document.addEventListener('click', function (ev) {
    var t = ev.target && ev.target.closest
      ? ev.target.closest('[data-zhi-img],[data-entry-img]')
      : null;
    if (!t) return;
    ev.preventDefault();
    var entryId = t.getAttribute('data-zhi-img') || t.getAttribute('data-entry-img');
    var idx = parseInt(t.getAttribute('data-img-index') || '0', 10) || 0;
    if (entryId) openEntry(entryId, idx);
  }, false);
})();
