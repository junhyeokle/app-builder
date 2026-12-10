/* Scene engine: builds the dusk bay as inline SVG. No images, no requests.
   Layers (back to front): sky, stars, moon, bloom, sun, clouds, far city,
   near city (+windows, neon), water, reflections, haze, palms. Colours come
   from CSS variables so the 노을/밤 toggle only swaps variables. */
(function () {
  var NS = 'http://www.w3.org/2000/svg';
  var W = 1600, H = 900, HZ = 640; // horizon
  function rng(seed) { var s = seed % 2147483647; if (s <= 0) s += 2147483646; return function () { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }
  function f(n) { return Math.round(n * 10) / 10; }

  /* ---------- palms: tapered trunk + feathered fronds ---------- */
  function palm(x, baseY, h, lean, sc, seed) {
    var r = rng(seed), out = '';
    var tx = x + lean, ty = baseY - h, cx = x + lean * 0.1 + 10 * sc, cy = baseY - h * 0.5;
    var L = [], R = [];
    for (var i = 0; i <= 24; i++) {
      var t = i / 24, mt = 1 - t;
      var px = mt * mt * x + 2 * mt * t * cx + t * t * tx, py = mt * mt * baseY + 2 * mt * t * cy + t * t * ty;
      var dx = 2 * mt * (cx - x) + 2 * t * (tx - cx), dy = 2 * mt * (cy - baseY) + 2 * t * (ty - cy);
      var len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      var w = (13 - 7.5 * t) * sc + (i % 3 === 0 ? 1.4 * sc : 0); // ring bumps
      L.push(f(px + nx * w) + ' ' + f(py + ny * w)); R.unshift(f(px - nx * w) + ' ' + f(py - ny * w));
    }
    out += '<path d="M' + L.join(' L') + ' L' + R.join(' L') + 'Z"/>';
    // crown boss
    out += '<ellipse cx="' + f(tx) + '" cy="' + f(ty + 4 * sc) + '" rx="' + f(12 * sc) + '" ry="' + f(9 * sc) + '"/>';
    var n = 11, lines = '', spines = '';
    for (var k = 0; k < n; k++) {
      var a = (-178 + k * (176 / (n - 1)) + (r() - 0.5) * 16) * Math.PI / 180;
      var Lf = (120 + r() * 80) * sc;
      var ux = Math.cos(a), uy = Math.sin(a);
      var droop = Lf * (0.55 + r() * 0.25) * (1 - Math.abs(uy) * 0.35);
      var ex = tx + ux * Lf, ey = ty + uy * Lf * 0.55 + droop;
      var qx = tx + ux * Lf * 0.55, qy = ty + uy * Lf * 0.7 - Lf * 0.12;
      spines += 'M' + f(tx) + ' ' + f(ty) + ' Q' + f(qx) + ' ' + f(qy) + ' ' + f(ex) + ' ' + f(ey);
      for (var j = 2; j <= 26; j++) {
        var t2 = j / 26, m2 = 1 - t2;
        var sx = m2 * m2 * tx + 2 * m2 * t2 * qx + t2 * t2 * ex, sy = m2 * m2 * ty + 2 * m2 * t2 * qy + t2 * t2 * ey;
        var ddx = 2 * m2 * (qx - tx) + 2 * t2 * (ex - qx), ddy = 2 * m2 * (qy - ty) + 2 * t2 * (ey - qy);
        var dl = Math.hypot(ddx, ddy) || 1; ddx /= dl; ddy /= dl;
        var ll = (30 - 18 * t2) * sc * (0.8 + r() * 0.4);
        // leaflets hang: rotate spine dir by +-55deg, then pull down
        for (var sgn = -1; sgn <= 1; sgn += 2) {
          var ang = sgn * 0.95;
          var lx = ddx * Math.cos(ang) - ddy * Math.sin(ang), ly = ddx * Math.sin(ang) + ddy * Math.cos(ang);
          ly += 0.9; var lm = Math.hypot(lx, ly); lx /= lm; ly /= lm;
          lines += 'M' + f(sx) + ' ' + f(sy) + 'l' + f(lx * ll) + ' ' + f(ly * ll);
        }
      }
    }
    out += '<path d="' + spines + '" fill="none" stroke-width="' + f(3.2 * sc) + '" stroke-linecap="round"/>';
    out += '<path d="' + lines + '" fill="none" stroke-width="' + f(2.1 * sc) + '" stroke-linecap="round"/>';
    return out;
  }

  /* ---------- city ---------- */
  function city(seed, opts) {
    var r = rng(seed), b = '', wins = [], neon = '', x = opts.x0;
    while (x < opts.x1) {
      var w = opts.wMin + r() * (opts.wMax - opts.wMin);
      var bell = Math.exp(-Math.pow((x - opts.peak) / opts.spread, 2));
      var h = opts.hMin + (opts.hMax - opts.hMin) * (0.35 + 0.65 * bell) * (0.45 + r() * 0.55);
      var top = HZ - h;
      b += '<rect x="' + f(x) + '" y="' + f(top) + '" width="' + f(w + 0.6) + '" height="' + f(h + 2) + '"/>';
      if (opts.deco && r() < 0.55) { // stepped art-deco crown
        var s1 = w * 0.7, s2 = w * 0.4, sh = 8 + r() * 12;
        b += '<rect x="' + f(x + (w - s1) / 2) + '" y="' + f(top - sh) + '" width="' + f(s1) + '" height="' + f(sh + 1) + '"/>';
        b += '<rect x="' + f(x + (w - s2) / 2) + '" y="' + f(top - sh * 1.9) + '" width="' + f(s2) + '" height="' + f(sh + 1) + '"/>';
        if (r() < 0.5) b += '<rect x="' + f(x + w / 2 - 1.2) + '" y="' + f(top - sh * 1.9 - 28) + '" width="2.4" height="30"/>';
      }
      if (opts.windows) {
        for (var wy = top + 8; wy < HZ - 6; wy += 9) {
          for (var wx = x + 4; wx < x + w - 5; wx += 7) {
            if (r() < 0.62) wins.push([f(wx), f(wy), r()]);
          }
        }
      }
      if (opts.neon && h > opts.hMin + 40 && r() < 0.35) {
        var nw = Math.min(w - 8, 46), ny = top + 14 + r() * 30, cls = r() < 0.5 ? 'na' : 'nb';
        neon += '<rect class="' + cls + '" x="' + f(x + (w - nw) / 2) + '" y="' + f(ny) + '" width="' + f(nw) + '" height="9" rx="4.5"/>';
        if (r() < 0.6) neon += '<rect class="' + (cls === 'na' ? 'nb' : 'na') + '" x="' + f(x + w - 7) + '" y="' + f(ny + 18) + '" width="5" height="' + f(30 + r() * 30) + '" rx="2.5"/>';
      }
      x += w + (r() < 0.2 ? r() * 14 : 0);
    }
    wins.sort(function (a, c) { return a[2] - c[2]; });
    return { b: b, wins: wins, neon: neon };
  }

  function build(el, o) {
    o = o || {};
    // fit the composition to the visible slice of the 1600x900 canvas
    var aw = el.clientWidth || innerWidth, ah = el.clientHeight || innerHeight;
    var visW = Math.min(W, H * aw / ah), vx0 = (W - visW) / 2, vx1 = vx0 + visW;
    var narrow = visW < 900;
    var sunX = o.sunX || Math.round(vx0 + visW * (narrow ? 0.62 : 0.68));
    var pl = narrow ? [vx0 - 40, vx0 + 30, vx1 + 40, vx1 - 10] : [vx0 + 70, vx0 + 205, vx1 - 75, vx1 - 190];
    var ps = narrow ? 0.62 : 1;
    var far = city(7, { x0: -20, x1: 1240, wMin: 18, wMax: 46, hMin: 26, hMax: 120, peak: 520, spread: 420, deco: false });
    var near = city(31, { x0: 140, x1: 980, wMin: 26, wMax: 64, hMin: 40, hMax: 230, peak: 520, spread: 230, deco: true, windows: true, neon: true });
    var winSvg = near.wins.map(function (w, i) { return '<rect data-i="' + i + '" x="' + w[0] + '" y="' + w[1] + '" width="3.4" height="4.4"/>'; }).join('');
    var rs = rng(99), stars = '';
    for (var i = 0; i < 110; i++) stars += '<circle cx="' + f(rs() * W) + '" cy="' + f(rs() * 420) + '" r="' + f(0.5 + rs() * 1.3) + '" style="animation-delay:' + f(rs() * 5) + 's"/>';
    var rr = rng(5), refl = '';
    for (var k = 0; k < 34; k++) {
      var yy = HZ + 6 + Math.pow(k / 34, 1.35) * 250, ww = (150 - k * 2.6) * (0.55 + rr() * 0.7);
      refl += '<rect x="' + f(-ww / 2 + (rr() - 0.5) * 24) + '" y="' + f(yy) + '" width="' + f(ww) + '" height="' + f(1.6 + k * 0.1) + '" rx="1" style="animation-delay:-' + f(rr() * 4) + 's"/>';
    }
    var rn = rng(17), nrefl = '';
    for (var q = 0; q < 26; q++) { var nx = 220 + rn() * 740; nrefl += '<rect class="' + (rn() < 0.5 ? 'na' : 'nb') + '" x="' + f(nx) + '" y="' + f(HZ + 6 + rn() * 120) + '" width="' + f(6 + rn() * 26) + '" height="2" rx="1" style="animation-delay:-' + f(rn() * 4) + 's"/>'; }
    var clouds = '';
    [[300, 250, 420, 9], [760, 205, 520, 7], [1280, 300, 380, 10], [520, 360, 600, 6], [1060, 420, 460, 5], [180, 470, 300, 4]].forEach(function (c, i) {
      clouds += '<ellipse cx="' + c[0] + '" cy="' + c[1] + '" rx="' + c[2] + '" ry="' + c[3] + '" style="opacity:' + (0.55 - i * 0.05) + '"/>';
      clouds += '<ellipse class="under" cx="' + (c[0] + 30) + '" cy="' + (c[1] + c[3] * 0.9) + '" rx="' + (c[2] * 0.7) + '" ry="' + Math.max(2, c[3] * 0.35) + '"/>';
    });

    el.innerHTML =
      '<svg class="sky-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">' +
      '<defs>' +
      '<linearGradient id="gSky" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" style="stop-color:var(--sky0)"/><stop offset=".3" style="stop-color:var(--sky1)"/><stop offset=".52" style="stop-color:var(--sky2)"/><stop offset=".64" style="stop-color:var(--sky3)"/><stop offset=".711" style="stop-color:var(--sky4)"/><stop offset="1" style="stop-color:var(--sky4)"/></linearGradient>' +
      '<linearGradient id="gWater" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--water0)"/><stop offset=".25" style="stop-color:var(--water1)"/><stop offset="1" style="stop-color:var(--water2)"/></linearGradient>' +
      '<radialGradient id="gSun"><stop offset="0" style="stop-color:var(--sun-core)"/><stop offset=".55" style="stop-color:var(--sun-mid)"/><stop offset="1" style="stop-color:var(--sun-edge)"/></radialGradient>' +
      '<radialGradient id="gBloom"><stop offset="0" style="stop-color:var(--glow);stop-opacity:.85"/><stop offset=".35" style="stop-color:var(--glow);stop-opacity:.35"/><stop offset="1" style="stop-color:var(--glow);stop-opacity:0"/></radialGradient>' +
      '<linearGradient id="gCityFar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--city-far)"/><stop offset="1" style="stop-color:var(--city-far2)"/></linearGradient>' +
      '<filter id="fBlur" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="10"/></filter>' +
      '<filter id="fSoft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3"/></filter>' +
      '<filter id="fGlow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
      '<clipPath id="cAbove"><rect x="0" y="0" width="' + W + '" height="' + HZ + '"/></clipPath>' +
      '<clipPath id="cBelow"><rect x="0" y="' + HZ + '" width="' + W + '" height="' + (H - HZ) + '"/></clipPath>' +
      '</defs>' +
      '<rect width="' + W + '" height="' + H + '" fill="url(#gSky)"/>' +
      '<g class="l-stars">' + stars + '</g>' +
      '<circle class="l-moon" cx="' + Math.round(vx0 + visW * (narrow ? 0.3 : 0.62)) + '" cy="' + (narrow ? 230 : 310) + '" r="24"/>' +
      '<g class="px" data-d="6"><circle class="l-bloom" cx="' + sunX + '" cy="560" r="560" fill="url(#gBloom)"/>' +
      '<g clip-path="url(#cAbove)"><circle class="l-sun" cx="' + sunX + '" cy="540" r="96" fill="url(#gSun)"/></g></g>' +
      '<g class="px l-clouds" data-d="10" filter="url(#fBlur)">' + clouds + '</g>' +
      '<g class="px" data-d="14"><g class="l-cityfar" fill="url(#gCityFar)">' + far.b + '</g></g>' +
      '<g class="px" data-d="22"><g class="l-city" id="cityNear">' + near.b + '</g><g class="l-win">' + winSvg + '</g><g class="l-neon" filter="url(#fGlow)">' + near.neon + '</g></g>' +
      '<rect class="l-water" x="0" y="' + HZ + '" width="' + W + '" height="' + (H - HZ) + '" fill="url(#gWater)"/>' +
      '<g class="px" data-d="22" clip-path="url(#cBelow)"><g class="l-cityrefl" transform="translate(0 ' + (2 * HZ) + ') scale(1 -1)" filter="url(#fSoft)"><use href="#cityNear"/></g></g>' +
      '<g class="l-refl" transform="translate(' + sunX + ' 0)">' + refl + '</g>' +
      '<g class="l-nrefl" filter="url(#fSoft)">' + nrefl + '</g>' +
      '<rect class="l-horizon" x="0" y="' + (HZ - 1) + '" width="' + W + '" height="2"/>' +
      '<g class="l-haze" filter="url(#fBlur)"><ellipse cx="560" cy="' + (HZ - 8) + '" rx="760" ry="26"/><ellipse cx="' + sunX + '" cy="' + (HZ + 10) + '" rx="520" ry="18"/></g>' +
      '<g class="px l-palm" data-d="40">' +
      palm(pl[0], 940, 560 * ps, 120 * ps, 1.05 * ps, 3) + palm(pl[1], 960, 430 * ps, 60 * ps, 0.82 * ps, 11) +
      palm(pl[2], 950, 600 * ps, -150 * ps, 1.12 * ps, 23) + palm(pl[3], 980, 380 * ps, -40 * ps, 0.7 * ps, 41) +
      '</g>' +
      '</svg>' +
      '<div class="sky-grain"></div><div class="sky-vignette"></div>';

    var svg = el.querySelector('svg');
    var winEls = Array.prototype.slice.call(el.querySelectorAll('.l-win rect'));
    var sun = el.querySelector('.l-sun'), bloom = el.querySelector('.l-bloom'), refG = el.querySelector('.l-refl');
    var api = {
      el: el,
      /* p in 0..1: dusk falls as the build progresses. sun sinks, windows light. */
      setProgress: function (p, base) {
        p = Math.max(0, Math.min(1, p));
        base = base == null ? 0.18 : base;
        sun.setAttribute('cy', f(470 + p * 250));
        bloom.setAttribute('cy', f(520 + p * 120));
        refG.style.opacity = String(1 - p * 0.75);
        var lit = Math.round(winEls.length * (base + (1 - base) * p * 0.85));
        for (var i = 0; i < winEls.length; i++) winEls[i].classList.toggle('on', i < lit);
      }
    };
    api.setProgress(o.progress == null ? 0.25 : o.progress, o.base);

    // parallax on pointer + scroll, skipped when reduced motion
    var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    var layers = Array.prototype.slice.call(svg.querySelectorAll('.px'));
    var mx = 0, my = 0, sy = 0, raf = 0;
    function apply() {
      raf = 0;
      layers.forEach(function (g) { var d = +g.getAttribute('data-d'); g.style.transform = 'translate(' + f(mx * d) + 'px,' + f(my * d * 0.4 + sy * d * 1.1) + 'px)'; });
    }
    function queue() { if (!raf) raf = requestAnimationFrame(apply); }
    if (!mq.matches && !o.still) {
      window.addEventListener('pointermove', function (e) { mx = (e.clientX / innerWidth - 0.5) * -1; my = (e.clientY / innerHeight - 0.5) * -1; queue(); }, { passive: true });
      if (o.scroll) window.addEventListener('scroll', function () { sy = Math.min(scrollY / innerHeight, 1); queue(); }, { passive: true });
    }
    if (!el.__rs) {
      el.__rs = true; var band = narrow, t = 0;
      addEventListener('resize', function () { clearTimeout(t); t = setTimeout(function () {
        var w2 = Math.min(W, H * el.clientWidth / el.clientHeight) < 900;
        if (w2 !== band) { band = w2; var p = api.__p; var na = build(el, o); if (p != null) na.setProgress(p, o.base); if (o.onRebuild) o.onRebuild(na); }
      }, 200); });
    }
    var sp = api.setProgress; api.setProgress = function (p, b) { api.__p = p; sp(p, b); };
    return api;
  }

  /* 노을 / 밤 toggle, remembered per viewer */
  function initSkyToggle() {
    var root = document.documentElement, saved = null;
    try { saved = localStorage.getItem('ab-sky'); } catch (e) {}
    var q = /[?&]sky=(night|sunset)/.exec(location.search);
    if (q) saved = q[1];
    if (saved === 'night' || saved === 'sunset') root.setAttribute('data-sky', saved);
    function sync() {
      var cur = root.getAttribute('data-sky') || 'sunset';
      document.querySelectorAll('[data-sky-set]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-sky-set') === cur)); });
    }
    document.querySelectorAll('[data-sky-set]').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-sky-set'); root.setAttribute('data-sky', v);
        try { localStorage.setItem('ab-sky', v); } catch (e) {}
        sync();
      });
    });
    sync();
  }

  window.Scene = { build: build, initSkyToggle: initSkyToggle };
})();
