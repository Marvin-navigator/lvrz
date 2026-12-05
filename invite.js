/* ==========================================================================
 * 旅人志 · 邀请好友（v52）
 * --------------------------------------------------------------------------
 * 三件事：
 *   1. 生成竖版邀请海报（1080×1920，微信好友 / 朋友圈通用）
 *   2. 海报里画一个带邀请码的专属二维码（离线可用，本地编码器 qr.js）
 *   3. 保存到相册 / 复制推广链接 / 调起系统分享
 *
 * 二维码为什么「长期有效」：
 *   二维码里装的只是一个普通网址 join.html?ref=XXXXXX，没有任何签名、时间戳
 *   或会话令牌。只要站点域名还在，这个码就一直能扫开。邀请码按账号生成一次
 *   后写进 localStorage（lvrz.invite.<uid>），永远不变。
 *
 * 依赖（均为可选，缺失时降级）：
 *   window.qrcode      —— qr.js 提供的编码器；缺失则海报退化成「文字兜底卡片」
 *   window.SB_ACC      —— 当前账号；未登录时用设备级邀请码
 *   window.showToast   —— 页面内的轻提示
 *   window.AndroidBridge —— 壳能力：saveBase64 / shareBase64 / copyText
 * ========================================================================== */
(function () {
  'use strict';

  /* ---------------- 常量 ---------------- */

  var IS_APP = location.hostname === 'appassets.androidplatform.net';
  var FALLBACK_SITE = window.LVRZ_SITE || '';
  var ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 去掉 0/O/1/I，避免看错
  var CODE_RE = /^[2-9A-HJ-NP-Z]{6}$/;
  var POSTER_W = 1080;
  var POSTER_H = 1920;

  // 字体：优先系统中文黑体 / 宋体，Android 与 iOS 都能落到合适字形
  var F_SANS = '"PingFang SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei",sans-serif';
  var F_SERIF = '"Songti SC","Noto Serif CJK SC","Source Han Serif SC","SimSun",serif';

  var C = {
    paper: '#F8F5F0',
    ink: '#1F1E1B',
    muted: '#8A867C',
    faint: '#B4B2A9',
    sage: '#5C7D5C',
    sageTint: '#EAF0E4',
    card: '#F1EDE4',
    line: '#E4DFD3'
  };

  var SLOGAN = '记录旅程的见闻，收藏沿途的心动。';
  var POINTS = [
    { t: '随手记下眼前', d: '一张照片，配一段当时的话' },
    { t: '足迹自动点亮', d: '走过的城市，在地图上连成路' },
    { t: '随时翻回那一天', d: '按行程回看，也能存成长图' }
  ];
  var PROMO = '路是自己走的，故事是自己记的。把旅途的风景、心情与足迹收进同一本手账，想回看时，那一年的风和路都还在。';
  var CREDIT = '此软件由 Marvin 先生设计开发，欢迎各旅行者记录收藏';

  /* ---------------- 小工具 ---------------- */

  function siteBase() {
    // 1) site.js 里的配置最权威：它知道站点挂在哪个子路径（例如 /lvrz/）
    var cfg = '';
    try { cfg = String(window.LVRZ_SITE || '').trim().replace(/\/+$/, ''); } catch (e) { cfg = ''; }
    if (cfg) return cfg;
    try {
      if (typeof SB_SITE === 'string' && SB_SITE) return SB_SITE.replace(/\/$/, '');
    } catch (e) { /* SB_SITE 不存在时走兜底 */ }
    // 2) 退回当前地址：注意 origin 不含子路径，必须拼上目录
    //    （放在 /lvrz/ 这类子路径下时，只用 origin 会拼出 ....host/join.html → 404）
    if (!IS_APP) {
      var o = location.origin || '';
      if (/^https?:\/\//.test(o)) {
        var dir = String(location.pathname || '/').replace(/[^/]*$/, '');
        return (o + dir).replace(/\/+$/, '');
      }
    }
    return FALLBACK_SITE;
  }

  function currentUid() {
    try {
      if (typeof SB_ACC !== 'undefined' && SB_ACC && SB_ACC.id) return SB_ACC.id;
    } catch (e) { /* ignore */ }
    return 'guest';
  }

  function currentName() {
    try {
      if (typeof SB_ACC !== 'undefined' && SB_ACC && SB_ACC.name) return SB_ACC.name;
    } catch (e) { /* ignore */ }
    return '';
  }

  function randCode() {
    var buf = new Uint8Array(6);
    var ok = false;
    try { crypto.getRandomValues(buf); ok = true; } catch (e) { ok = false; }
    if (!ok) for (var i = 0; i < 6; i++) buf[i] = Math.floor(Math.random() * 256);
    var s = '';
    for (var j = 0; j < 6; j++) s += ALPHABET[buf[j] % 32];
    return s;
  }

  /** 邀请码按账号生成一次后固定，永不过期 */
  function inviteCode() {
    var key = 'lvrz.invite.' + currentUid();
    var c = null;
    try { c = localStorage.getItem(key); } catch (e) { c = null; }
    if (!c || !CODE_RE.test(c)) {
      c = randCode();
      try { localStorage.setItem(key, c); } catch (e) { /* 隐私模式下只本次有效 */ }
    }
    return c;
  }

  // 分享地址：应用内设置 > site.js 配置 > 站点自带的 join.html
  function sharedUrl() {
    var u = '';
    try {
      if (typeof store !== 'undefined' && store && store.share) u = String(store.share.url || '').trim();
    } catch (e) { u = ''; }
    if (!u) { try { u = String(window.LVRZ_SHARE_URL || '').trim(); } catch (e) { u = ''; } }
    return u;
  }

  function inviteLink(code) {
    var c = code || inviteCode();
    var custom = sharedUrl();
    if (custom) {
      // 只有指向 html 落地页才追加 ref；网盘 / 商店这类外链原样用，免得把参数拼坏
      if (!/\.html(\?|#|$)/i.test(custom)) return custom;
      var sep = custom.indexOf('?') >= 0 ? '&' : '?';
      return custom + sep + 'ref=' + encodeURIComponent(c);
    }
    return siteBase() + '/join.html?ref=' + c;
  }

  function promoText(code) {
    var name = currentName();
    var head = name ? name + ' 邀请你一起用「旅人志」' : '邀请你一起用「旅人志」';
    return head + ' —— 记录旅程的见闻，收藏沿途的心动。\n' + inviteLink(code) + '\n邀请码：' + (code || inviteCode());
  }

  function toast(msg) {
    if (typeof showToast === 'function') { try { showToast(msg); return; } catch (e) { /* ignore */ } }
    console.log('[invite]', msg);
  }

  function bridge() {
    return window.AndroidBridge || null;
  }

  function loadImg(src) {
    return new Promise(function (resolve) {
      if (!src) return resolve(null);
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = src;
    });
  }

  /* ---------------- 画布基础 ---------------- */

  function font(ctx, family, size, weight) {
    ctx.font = (weight || 400) + ' ' + size + 'px ' + family;
  }

  function rr(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function wrap(ctx, text, maxW) {
    var lines = [];
    var line = '';
    for (var i = 0; i < text.length; i++) {
      var test = line + text[i];
      if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = text[i]; }
      else line = test;
    }
    if (line) lines.push(line);
    return lines;
  }

  /** 逐模块填方块画二维码：整数像素，缩到任何尺寸都不糊 */
  function drawQr(ctx, text, x, y, size) {
    if (typeof qrcode !== 'function') throw new Error('QR_LIB_MISSING');
    var q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    var n = q.getModuleCount();
    var quiet = 4;                       // 静默区，扫码必需
    var total = n + quiet * 2;
    var scale = Math.max(2, Math.floor(size / total));
    var real = total * scale;
    var ox = x + Math.floor((size - real) / 2);
    var oy = y + Math.floor((size - real) / 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(ox, oy, real, real);
    ctx.fillStyle = C.ink;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (q.isDark(r, c)) {
          ctx.fillRect(ox + (c + quiet) * scale, oy + (r + quiet) * scale, scale, scale);
        }
      }
    }
    return { x: ox, y: oy, size: real };
  }

  /* ---------------- 海报 ---------------- */

  async function buildPoster(info) {
    var code = info.code;
    var canvas = document.createElement('canvas');
    canvas.width = POSTER_W;
    canvas.height = POSTER_H;
    var ctx = canvas.getContext('2d');
    var W = POSTER_W;
    var mid = W / 2;

    // 纸底
    ctx.fillStyle = C.paper;
    ctx.fillRect(0, 0, W, POSTER_H);

    // 顶部一枚小小的引导标
    font(ctx, F_SANS, 24, 400);
    ctx.fillStyle = C.faint;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('旅 行 手 账 · 邀 请', mid, 108);

    // 应用图标
    var icon = await loadImg('icon-192.png');
    var iSize = 168;
    var ix = mid - iSize / 2;
    var iy = 156;
    ctx.save();
    rr(ctx, ix, iy, iSize, iSize, 38);
    ctx.clip();
    if (icon) {
      ctx.drawImage(icon, ix, iy, iSize, iSize);
    } else {
      ctx.fillStyle = C.sage;
      ctx.fillRect(ix, iy, iSize, iSize);
      font(ctx, F_SERIF, 82, 400);
      ctx.fillStyle = '#FAF7F0';
      ctx.fillText('旅', mid, iy + iSize / 2 + 30);
    }
    ctx.restore();

    // 名称
    font(ctx, F_SERIF, 82, 700);
    ctx.fillStyle = C.ink;
    ctx.fillText('旅人志', mid, 434);

    // slogan
    font(ctx, F_SANS, 30, 400);
    ctx.fillStyle = '#5F5C54';
    ctx.fillText(SLOGAN, mid, 488);

    // 一条短横线做分隔（比「线 + 两侧圆点」更克制）
    ctx.fillStyle = C.line;
    ctx.fillRect(mid - 32, 528, 64, 2);

    // 三条卖点
    ctx.textAlign = 'left';
    var boxL = 140;
    var y0 = 606;
    for (var i = 0; i < POINTS.length; i++) {
      var y = y0 + i * 118;
      ctx.fillStyle = C.sage;
      ctx.beginPath(); ctx.arc(boxL + 7, y - 11, 7, 0, Math.PI * 2); ctx.fill();
      font(ctx, F_SANS, 34, 700);
      ctx.fillStyle = C.ink;
      ctx.fillText(POINTS[i].t, boxL + 38, y);
      font(ctx, F_SANS, 27, 400);
      ctx.fillStyle = C.muted;
      ctx.fillText(POINTS[i].d, boxL + 38, y + 44);
    }

    // 推广文案（浅色卡片）
    var qx = 120;
    var qy = 936;
    var qw = W - 240;
    ctx.fillStyle = C.card;
    rr(ctx, qx, qy, qw, 168, 26);
    ctx.fill();
    font(ctx, F_SANS, 27, 400);
    ctx.fillStyle = '#4A4A44';
    var qLines = wrap(ctx, PROMO, qw - 88);
    var qStart = qy + 60;
    for (var k = 0; k < qLines.length && k < 3; k++) {
      ctx.fillText(qLines[k], qx + 44, qStart + k * 44);
    }

    // 二维码卡片
    var cw = 660;
    var cx = mid - cw / 2;
    var cy = 1150;
    var chh = 665;
    ctx.save();
    ctx.shadowColor = 'rgba(31,30,27,.07)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = '#FFFFFF';
    rr(ctx, cx, cy, cw, chh, 34);
    ctx.fill();
    ctx.restore();

    var qrSize = 430;
    var qr = drawQr(ctx, info.link, mid - qrSize / 2, cy + 52, qrSize);

    ctx.textAlign = 'center';
    font(ctx, F_SANS, 29, 700);
    ctx.fillStyle = C.ink;
    ctx.fillText('扫码打开旅人志，一起记录', mid, qr.y + qr.size + 66);

    font(ctx, F_SANS, 25, 400);
    ctx.fillStyle = C.sage;
    ctx.fillText('邀请码  ' + code, mid, qr.y + qr.size + 106);

    font(ctx, F_SANS, 21, 400);
    ctx.fillStyle = C.faint;
    ctx.fillText('二维码长期有效 · 用相机或微信扫一扫均可', mid, qr.y + qr.size + 140);

    // 署名
    font(ctx, F_SANS, 23, 400);
    ctx.fillStyle = C.faint;
    ctx.fillText(CREDIT, mid, 1862);

    ctx.textAlign = 'left';
    return canvas;
  }

  /** 海报降级：二维码库缺失 / 画布失败时，给一张只有文字信息的兜底卡 */
  function buildFallbackCard(info) {
    var canvas = document.createElement('canvas');
    canvas.width = POSTER_W;
    canvas.height = 1200;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = C.paper;
    ctx.fillRect(0, 0, POSTER_W, 1200);
    ctx.textAlign = 'center';
    font(ctx, F_SERIF, 76, 700);
    ctx.fillStyle = C.ink;
    ctx.fillText('旅人志', POSTER_W / 2, 300);
    font(ctx, F_SANS, 30, 400);
    ctx.fillStyle = '#5F5C54';
    ctx.fillText(SLOGAN, POSTER_W / 2, 366);
    font(ctx, F_SANS, 30, 700);
    ctx.fillStyle = C.sage;
    ctx.fillText('邀请码  ' + info.code, POSTER_W / 2, 560);
    font(ctx, F_SANS, 24, 400);
    ctx.fillStyle = C.muted;
    ctx.fillText('请在浏览器打开下面的地址，同样可以进入', POSTER_W / 2, 650);
    font(ctx, F_SANS, 22, 400);
    ctx.fillStyle = '#4A4A44';
    var lines = wrap(ctx, info.link, 860);
    for (var i = 0; i < lines.length; i++) ctx.fillText(lines[i], POSTER_W / 2, 706 + i * 38);
    font(ctx, F_SANS, 23, 400);
    ctx.fillStyle = C.faint;
    ctx.fillText(CREDIT, POSTER_W / 2, 1120);
    ctx.textAlign = 'left';
    return canvas;
  }

  /* ---------------- 状态 ---------------- */

  var S = { canvas: null, code: '', link: '', busy: false, failed: false };

  function els() {
    return {
      modal: document.getElementById('inviteModal'),
      box: document.getElementById('invitePosterBox'),
      code: document.getElementById('inviteCodeText'),
      link: document.getElementById('inviteLinkText'),
      tip: document.getElementById('inviteTip'),
      retry: document.getElementById('inviteRetryBtn')
    };
  }

  function setTip(msg, isError) {
    var e = els();
    if (!e.tip) return;
    e.tip.textContent = msg || '';
    e.tip.style.color = isError ? '#B0683F' : '#8A867C';
  }

  async function render() {
    var e = els();
    if (!e.box) return;
    if (S.busy) return;
    S.busy = true;
    S.failed = false;
    if (e.retry) e.retry.classList.add('hidden');
    setTip('正在生成海报…');
    e.box.innerHTML = '<div class="w-full aspect-[9/16] rounded-card bg-white border border-line flex items-center justify-center"><span class="text-[11px] text-muted">生成中…</span></div>';
    try {
      S.code = inviteCode();
      S.link = inviteLink(S.code);
      S.canvas = await buildPoster({ code: S.code, link: S.link, name: currentName() });
      paintPreview();
      setTip('长按上方图片可发给朋友；图片已含你的专属邀请码。');
    } catch (err) {
      S.failed = true;
      try {
        S.code = S.code || inviteCode();
        S.link = S.link || inviteLink(S.code);
        S.canvas = buildFallbackCard({ code: S.code, link: S.link });
        paintPreview();
        setTip('二维码没能生成（' + String(err && err.message || err) + '）。上方仍可直接复制链接分享，或点「重试」。', true);
      } catch (err2) {
        S.canvas = null;
        e.box.innerHTML = '';
        setTip('海报生成失败。请检查网络后点「重试」，或直接复制下面的推广链接。', true);
      }
      if (e.retry) e.retry.classList.remove('hidden');
    } finally {
      S.busy = false;
      if (e.code) e.code.textContent = S.code || '—';
      if (e.link) e.link.textContent = S.link || '';
    }
  }

  function paintPreview() {
    var e = els();
    if (!e.box || !S.canvas) return;
    e.box.innerHTML = '';
    var c = S.canvas;
    c.style.display = 'block';
    c.style.margin = '0 auto';
    c.style.width = 'auto';
    c.style.maxWidth = '100%';
    c.style.maxHeight = '44vh';
    c.style.borderRadius = '12px';
    c.style.boxShadow = '0 8px 24px rgba(31,30,27,.10)';
    e.box.appendChild(c);
  }

  /* ---------------- 动作 ---------------- */

  async function ensureCanvas() {
    if (S.canvas) return S.canvas;
    // 没有弹窗容器时（例如单独调用做测试）直接出图，不碰 DOM
    if (!document.getElementById('invitePosterBox')) {
      S.code = S.code || inviteCode();
      S.link = S.link || inviteLink(S.code);
      S.canvas = await buildPoster({ code: S.code, link: S.link, name: currentName() });
      return S.canvas;
    }
    await render();
    return S.canvas;
  }

  function b64Of(canvas) {
    return canvas.toDataURL('image/png').split(',')[1] || '';
  }

  async function saveToAlbum() {
    var canvas = await ensureCanvas();
    if (!canvas) { toast('海报还没生成好，先点「重试」'); return; }
    var b = bridge();
    if (b && typeof b.saveBase64 === 'function') {
      try { b.saveBase64(b64Of(canvas), 'image/png'); setTip('已保存到相册（相册 → 图片）。'); return; }
      catch (e) { /* 继续走 Web 通道 */ }
    }
    try {
      var blob = await new Promise(function (res) { canvas.toBlob(res, 'image/png'); });
      if (blob && typeof downloadBlob === 'function') {
        downloadBlob(blob, '旅人志邀请海报_' + S.code + '.png');
        setTip('已开始下载图片，保存后即可发朋友圈。');
        return;
      }
      if (blob && window.showSaveFilePicker) {
        var h = await window.showSaveFilePicker({
          suggestedName: '旅人志邀请海报_' + S.code + '.png',
          types: [{ description: 'PNG 图片', accept: { 'image/png': ['.png'] } }]
        });
        var w = await h.createWritable();
        await w.write(blob); await w.close();
        setTip('已保存到你选择的位置。');
        return;
      }
      // 最后兜底：新窗口打开图片，长按保存
      window.open(canvas.toDataURL('image/png'), '_blank');
      setTip('已在新窗口打开图片，长按即可保存。');
    } catch (e) {
      toast('保存失败，换「复制推广链接」也能分享');
    }
  }

  async function copyLink() {
    var text = promoText(S.code || inviteCode());
    var b = bridge();
    if (b && typeof b.copyText === 'function') {
      try { b.copyText(text); toast('推广链接已复制'); return; }
      catch (e) { /* 继续 */ }
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast('推广链接已复制');
        return;
      }
    } catch (e) { /* 继续 */ }
    // 兜底：把链接选中，让用户长按复制
    var e2 = els();
    if (e2.link) {
      var r = document.createRange();
      r.selectNodeContents(e2.link);
      var sel = window.getSelection();
      sel.removeAllRanges(); sel.addRange(r);
      toast('已选中链接，长按复制');
    }
  }

  async function shareImage(channel) {
    var canvas = await ensureCanvas();
    if (!canvas) { toast('海报还没生成好，先点「重试」'); return; }

    // 朋友圈：微信不允许第三方直接发朋友圈，只能存图后手动发
    if (channel === 'moments') {
      await saveToAlbum();
      setTip('已存到相册 → 打开微信「朋友圈」→ 从相册选这张海报。');
      toast('已存相册，去朋友圈发这张图');
      return;
    }

    var b = bridge();
    if (b && typeof b.shareBase64 === 'function') {
      try {
        b.shareBase64(b64Of(canvas), 'image/png', '旅人志 · 邀请', promoText(S.code));
        setTip(channel === 'qq' ? '在弹出的面板里选 QQ。' : '在弹出的面板里选微信好友。');
        return;
      } catch (e) { /* 继续 */ }
    }
    try {
      var blob = await new Promise(function (res) { canvas.toBlob(res, 'image/png'); });
      if (blob && navigator.canShare && typeof File !== 'undefined') {
        var file = new File([blob], '旅人志邀请海报.png', { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: '旅人志 · 邀请', text: promoText(S.code) });
          return;
        }
      }
    } catch (e) { /* 用户取消 */ }
    await saveToAlbum();
    toast('这台设备不支持直接分享，已为你保存图片');
  }

  /* ---------------- 弹窗 ---------------- */

  /* ---------- 分享地址：填写 + 可用性提示 ---------- */

  function shareStatusEl() { return document.getElementById('shareUrlStatus'); }

  function paintShareStatus(text, tone) {
    var el = shareStatusEl();
    if (!el) return;
    el.textContent = text;
    el.style.color = tone === 'bad' ? '#B0683F' : (tone === 'ok' ? '#5C7D5C' : '#9A8266');
  }

  function probeShareUrl(url) {
    // 只探自己站内的地址：第三方（网盘等）跨域读不到状态，硬探反而误报
    var same = false;
    try {
      var u = new URL(url, location.href);
      same = (u.host === location.host) && /^https?:$/.test(u.protocol);
    } catch (e) { same = false; }
    if (!same) { paintShareStatus('已设置（站外地址，应用内无法验证，请自己点开确认）', 'ok'); return; }
    paintShareStatus('正在检查这个地址…', '');
    fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store', method: 'GET' })
      .then(function (r) { return r.text().then(function (txt) { return { ok: r.ok, txt: txt }; }); })
      .then(function (res) {
        if (res.ok && !/链接不完整/.test(res.txt)) paintShareStatus('✓ 地址可以正常打开', 'ok');
        else paintShareStatus('✗ 这个地址打不开（平台返回了错误页），请换一个', 'bad');
      })
      .catch(function () { paintShareStatus('✗ 连不上这个地址，请检查网络或换一个', 'bad'); });
  }

  function syncShareBox() {
    var input = document.getElementById('shareUrlInput');
    var cur = sharedUrl();
    if (input) input.value = cur;
    if (!cur) {
      // 没填自定义地址时，二维码指向本站；把真实站点亮出来，并顺手体检一次
      var fb = siteBase().replace(/\/+$/, '');
      paintShareStatus('未填自定义地址：二维码指向本站 ' + fb.replace(/^https?:\/\//, '') + '/join.html', '');
      if (fb) probeShareUrl(fb + '/join.html');
      return;
    }
    probeShareUrl(cur);
  }

  function saveShareUrl() {
    var input = document.getElementById('shareUrlInput');
    if (!input) return;
    var v = String(input.value || '').trim();
    if (v && !/^https?:\/\//i.test(v)) { paintShareStatus('要填完整地址，以 http:// 或 https:// 开头', 'bad'); return; }
    try {
      if (typeof store !== 'undefined' && store) {
        if (!store.share) store.share = { url: '' };
        store.share.url = v;
        if (typeof saveStore === 'function') saveStore();
      }
    } catch (e) { /* ignore */ }
    toast(v ? '已保存，二维码已更新' : '已清空分享地址');
    S.canvas = null;          // 地址变了，海报要重画
    syncShareBox();
    render();
  }

  function openInvite() {
    var e = els();
    if (!e.modal) return;
    e.modal.classList.remove('hidden');
    e.modal.classList.add('flex');
    syncShareBox();
    // 换过账号就作废旧海报：邀请码是按账号生成的
    var c = inviteCode();
    if (S.code && S.code !== c) { S.canvas = null; }
    if (!S.canvas) render();
    else {
      if (e.code) e.code.textContent = S.code;
      if (e.link) e.link.textContent = S.link;
    }
  }

  function closeInvite() {
    var e = els();
    if (!e.modal) return;
    e.modal.classList.add('hidden');
    e.modal.classList.remove('flex');
  }

  /* ---------------- 事件（独立委托，不动主脚本那串选择器） ---------------- */

  document.addEventListener('click', function (ev) {
    var t = ev.target && ev.target.closest
      ? ev.target.closest('[data-open-invite],[data-close-invite],[data-invite-save],[data-invite-copy],[data-invite-share],[data-invite-wechat],[data-invite-moments],[data-invite-qq],[data-invite-retry],[data-share-url-save]')
      : null;
    if (!t) return;
    if (t.hasAttribute('data-open-invite')) { ev.preventDefault(); openInvite(); return; }
    if (t.hasAttribute('data-close-invite')) { ev.preventDefault(); closeInvite(); return; }
    if (t.hasAttribute('data-share-url-save')) { ev.preventDefault(); saveShareUrl(); return; }
    if (t.hasAttribute('data-invite-retry')) { ev.preventDefault(); S.canvas = null; render(); return; }
    if (t.hasAttribute('data-invite-save')) { ev.preventDefault(); saveToAlbum(); return; }
    if (t.hasAttribute('data-invite-copy')) { ev.preventDefault(); copyLink(); return; }
    if (t.hasAttribute('data-invite-share')) { ev.preventDefault(); shareImage('all'); return; }
    if (t.hasAttribute('data-invite-wechat')) { ev.preventDefault(); shareImage('wechat'); return; }
    if (t.hasAttribute('data-invite-moments')) { ev.preventDefault(); shareImage('moments'); return; }
    if (t.hasAttribute('data-invite-qq')) { ev.preventDefault(); shareImage('qq'); return; }
  }, false);

  /* ---------------- 对外接口 ---------------- */

  window.sbOpenInvite = openInvite;
  window.sbCloseInvite = closeInvite;
  window.sbInviteCode = inviteCode;
  window.sbInviteLink = function () { return inviteLink(inviteCode()); };
  window.sbInvitePoster = async function () { return ensureCanvas(); };
  window.sbInviteRender = render;
  window.SB_INVITE = S;
})();
