/**
 * Vanilla DitherVeil + DitherBackground wrapper for KnightsWatch.
 * - Idle: Floyd–Steinberg black-and-white dither (white dots on black)
 * - Move/Hover: full-colour chrome knight burns through within revealRadius (220),
 *   fades back to B&W after linger (1s)
 * - Click: ripple reveal
 * - rim: 0 (no purple glow / ring / spotlight)
 * - Forwards window pointer events to the background container
 */
(function () {
  const DEFAULTS = {
    src: 'assets/knight-iridescent.png',
    fit: 'contain',
    pattern: 'floyd',
    pixelSize: 2,
    inkColor: '#000000',
    paperColor: '#ffffff',
    revealRadius: 220,
    softness: 0.6,
    linger: 1,
    rim: 0,
    removeCheckerboard: true
  };

  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const n = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    return [
      parseInt(n.slice(0, 2), 16),
      parseInt(n.slice(2, 4), 16),
      parseInt(n.slice(4, 6), 16)
    ];
  }

  // Built-in metallic/iridescent knight fallback so the page works without any PNG yet
  function fallbackKnightSVG() {
    return `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640">
        <defs>
          <linearGradient id="chromeBody" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#f8fbff"/>
            <stop offset="18%" stop-color="#bfc7d1"/>
            <stop offset="36%" stop-color="#4e5661"/>
            <stop offset="52%" stop-color="#e9eef5"/>
            <stop offset="68%" stop-color="#7e8792"/>
            <stop offset="84%" stop-color="#222830"/>
            <stop offset="100%" stop-color="#9aa6b8"/>
          </linearGradient>
          <linearGradient id="chromeMane" x1="0" y1="0" x2="1" y2="0.6">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="25%" stop-color="#aeb7c2"/>
            <stop offset="50%" stop-color="#2a3038"/>
            <stop offset="72%" stop-color="#dce4ee"/>
            <stop offset="100%" stop-color="#5a6470"/>
          </linearGradient>
          <linearGradient id="irid" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#a5e9ff"/>
            <stop offset="33%" stop-color="#ffffff"/>
            <stop offset="66%" stop-color="#b9a6ff"/>
            <stop offset="100%" stop-color="#8affc1"/>
          </linearGradient>
          <radialGradient id="baseSheen" cx="45%" cy="30%" r="65%">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="38%" stop-color="#9da6b2"/>
            <stop offset="75%" stop-color="#313841"/>
            <stop offset="100%" stop-color="#0b0e12"/>
          </radialGradient>
        </defs>
        <rect width="640" height="640" fill="#000"/>
        <ellipse cx="322" cy="578" rx="198" ry="42" fill="url(#baseSheen)"/>
        <rect x="150" y="520" width="340" height="58" rx="26" fill="url(#baseSheen)"/>
        <rect x="182" y="476" width="276" height="46" rx="18" fill="url(#chromeBody)"/>
        <rect x="210" y="438" width="220" height="42" rx="16" fill="url(#chromeBody)"/>
        <path d="M196 448 C165 390 164 328 192 278 C162 242 154 194 178 152 C202 108 252 78 310 72 C346 68 378 84 396 116 C420 158 428 214 404 266 C386 304 354 332 342 364 C332 392 336 418 348 446 Z" fill="url(#chromeBody)"/>
        <path d="M328 88 C388 80 452 118 482 184 C512 250 508 334 474 400 C454 438 430 456 402 460 C426 418 430 360 416 306 C402 250 378 188 328 88 Z" fill="url(#chromeMane)"/>
        <path d="M254 92 L302 26 L324 92 Z" fill="url(#irid)"/>
        <path d="M334 76 L366 36 L374 98 Z" fill="url(#chromeBody)"/>
        <ellipse cx="284" cy="176" rx="18" ry="11" fill="#080b0e"/>
        <circle cx="280" cy="173" r="4" fill="#ffffff"/>
        <ellipse cx="166" cy="230" rx="10" ry="14" fill="#080b0e"/>
        <path d="M222 442 C200 388 202 324 228 278 C248 242 282 224 318 228 C292 248 270 286 264 336 C258 384 266 420 276 444 Z" fill="url(#irid)" opacity="0.32"/>
        <path d="M330 92 C384 92 438 128 464 190 C484 240 484 308 458 368 C446 398 430 420 412 434 C424 392 424 340 410 286 C394 228 366 166 330 92 Z" fill="#ffffff" opacity="0.22"/>
      </svg>
    `;
  }

  // Flood-fill remove transparent or light low-saturation pixels connected to the borders.
  function cleanCheckerboard(imageData) {
    const { width: w, height: h, data } = imageData;
    const visited = new Uint8Array(w * h);
    const stack = [];

    const isBg = (idx) => {
      const p = idx * 4;
      const r = data[p], g = data[p + 1], b = data[p + 2], a = data[p + 3];
      if (a < 18) return true;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max - min;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // Checkerboard white / light grey with little colour
      return lum > 192 && sat < 22;
    };

    for (let x = 0; x < w; x++) stack.push(x, 0, x, h - 1);
    for (let y = 0; y < h; y++) stack.push(0, y, w - 1, y);

    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const idx = y * w + x;
      if (visited[idx]) continue;
      if (!isBg(idx)) continue;
      visited[idx] = 1;
      data[idx * 4 + 3] = 0;
      stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
    }
    return imageData;
  }

  function createDitherVeil(container, options) {
    const cfg = Object.assign({}, DEFAULTS, options || {});
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const mainCanvas = document.createElement('canvas');
    mainCanvas.className = 'dither-veil-canvas';
    container.appendChild(mainCanvas);
    const ctx = mainCanvas.getContext('2d');

    // Reusable offscreen canvases (no per-frame allocations)
    const colorCanvas = document.createElement('canvas');
    const colorCtx = colorCanvas.getContext('2d');
    const ditherCanvas = document.createElement('canvas');
    const ditherCtx = ditherCanvas.getContext('2d');
    const tempCanvas = document.createElement('canvas');
    const tempCtx = tempCanvas.getContext('2d');
    const maskCanvas = document.createElement('canvas');
    const maskCtx = maskCanvas.getContext('2d');

    let W = 1, H = 1;
    let loaded = false;
    let dirty = true;
    let rafId = 0;
    let dW = 1, dH = 1;
    let ditherBits = null;

    const state = { x: 0, y: 0, active: false, lastMove: 0, alpha: 0, ripples: [] };

    function resize() {
      const rect = container.getBoundingClientRect();
      W = Math.max(1, Math.round(rect.width));
      H = Math.max(1, Math.round(rect.height));
      mainCanvas.width = Math.round(W * dpr);
      mainCanvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      tempCanvas.width = W;
      tempCanvas.height = H;
      maskCanvas.width = W;
      maskCanvas.height = H;

      if (loaded) rebuildDither();
      dirty = true;
    }

    function buildFromImage(img) {
      resize();

      // Full-colour image at capped resolution
      const scale = cfg.fit === 'cover'
        ? Math.max(W / img.width, H / img.height)
        : Math.min(W / img.width, H / img.height);
      const drawW = Math.max(1, Math.round(img.width * scale));
      const drawH = Math.max(1, Math.round(img.height * scale));

      const maxDim = 820;
      const cap = Math.min(1, maxDim / Math.max(drawW, drawH));
      const cw = Math.max(1, Math.round(drawW * cap));
      const ch = Math.max(1, Math.round(drawH * cap));

      colorCanvas.width = cw;
      colorCanvas.height = ch;
      colorCtx.fillStyle = '#000000';
      colorCtx.fillRect(0, 0, cw, ch);
      colorCtx.drawImage(img, 0, 0, cw, ch);

      if (cfg.removeCheckerboard) {
        const imgData = colorCtx.getImageData(0, 0, cw, ch);
        cleanCheckerboard(imgData);
        // Composite the cleaned knight over pure black
        const cleaned = document.createElement('canvas');
        cleaned.width = cw;
        cleaned.height = ch;
        const cctx = cleaned.getContext('2d');
        cctx.putImageData(imgData, 0, 0);

        colorCtx.fillStyle = '#000000';
        colorCtx.fillRect(0, 0, cw, ch);
        colorCtx.drawImage(cleaned, 0, 0);
      }

      loaded = true;
      rebuildDither();
      dirty = true;
    }

    // Floyd–Steinberg runs here, once per size, never in the draw loop.
    function rebuildDither() {
      const px = Math.max(1, Math.round(cfg.pixelSize));
      dW = Math.max(1, Math.floor(W / px));
      dH = Math.max(1, Math.floor(H / px));
      ditherCanvas.width = dW;
      ditherCanvas.height = dH;

      ditherCtx.fillStyle = cfg.inkColor;
      ditherCtx.fillRect(0, 0, dW, dH);

      // Contain fit of colorCanvas inside dW x dH
      const scale = cfg.fit === 'cover'
        ? Math.max(dW / colorCanvas.width, dH / colorCanvas.height)
        : Math.min(dW / colorCanvas.width, dH / colorCanvas.height);
      const rw = Math.max(1, Math.round(colorCanvas.width * scale));
      const rh = Math.max(1, Math.round(colorCanvas.height * scale));
      const rx = Math.round((dW - rw) / 2);
      const ry = Math.round((dH - rh) / 2);

      ditherCtx.drawImage(colorCanvas, rx, ry, rw, rh);

      const imgData = ditherCtx.getImageData(0, 0, dW, dH);
      const data = imgData.data;
      const gray = new Float32Array(dW * dH);

      for (let i = 0; i < dW * dH; i++) {
        const p = i * 4;
        gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      }

      ditherBits = new Uint8Array(dW * dH);
      for (let y = 0; y < dH; y++) {
        for (let x = 0; x < dW; x++) {
          const idx = y * dW + x;
          const oldVal = gray[idx];
          const newVal = oldVal >= 128 ? 255 : 0;
          ditherBits[idx] = newVal ? 1 : 0;
          const err = oldVal - newVal;

          if (x + 1 < dW) gray[idx + 1] += err * 7 / 16;
          if (y + 1 < dH) {
            if (x > 0) gray[idx + dW - 1] += err * 3 / 16;
            gray[idx + dW] += err * 5 / 16;
            if (x + 1 < dW) gray[idx + dW + 1] += err * 1 / 16;
          }
        }
      }

      // Paint the dithered buffer using the exact ink/paper colours
      ditherCtx.fillStyle = cfg.inkColor;
      ditherCtx.fillRect(0, 0, dW, dH);
      ditherCtx.fillStyle = cfg.paperColor;
      for (let y = 0; y < dH; y++) {
        for (let x = 0; x < dW; x++) {
          if (ditherBits[y * dW + x]) ditherCtx.fillRect(x, y, 1, 1);
        }
      }
    }

    function drawColorToTemp() {
      tempCtx.globalCompositeOperation = 'source-over';
      tempCtx.clearRect(0, 0, W, H);
      const scale = cfg.fit === 'cover'
        ? Math.max(W / colorCanvas.width, H / colorCanvas.height)
        : Math.min(W / colorCanvas.width, H / colorCanvas.height);
      const dw = colorCanvas.width * scale;
      const dh = colorCanvas.height * scale;
      tempCtx.drawImage(colorCanvas, (W - dw) / 2, (H - dh) / 2, dw, dh);
      tempCtx.globalCompositeOperation = 'destination-in';
    }

    function paintIdle() {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(ditherCanvas, 0, 0, dW, dH, 0, 0, W, H);
      ctx.imageSmoothingEnabled = true;
    }

    function draw(now) {
      rafId = requestAnimationFrame(draw);
      if (!loaded) return;

      // Linger: full colour stays for `linger` seconds, then fades back to B&W.
      const lingerMs = cfg.linger * 1000;
      const idle = state.active ? (now - state.lastMove) : 999999;
      let targetAlpha = 0;
      if (state.active && idle <= lingerMs) targetAlpha = 1;
      else if (state.active && idle <= lingerMs + 450) targetAlpha = 1 - (idle - lingerMs) / 450;
      if (reduced) {
        state.alpha = 0;
        state.ripples.length = 0;
      } else {
        state.alpha += (Math.max(0, Math.min(1, targetAlpha)) - state.alpha) * 0.16;
        if (state.alpha < 0.004) state.alpha = 0;
      }

      const hasReveal = state.alpha > 0.01;
      const hasRipples = !reduced && state.ripples.length > 0;
      // Nothing moving and nothing changed: do not repaint.
      if (!hasReveal && !hasRipples && !dirty) return;
      dirty = false;

      paintIdle();

      if (hasReveal) {
        drawColorToTemp();
        const r = cfg.revealRadius;
        const inner = r * (1 - cfg.softness * 0.78);

        maskCtx.clearRect(0, 0, W, H);
        const grad = maskCtx.createRadialGradient(state.x, state.y, Math.max(0, inner), state.x, state.y, r);
        grad.addColorStop(0, `rgba(255,255,255,${state.alpha})`);
        grad.addColorStop(0.65, `rgba(255,255,255,${state.alpha * 0.72})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        maskCtx.fillStyle = grad;
        maskCtx.fillRect(0, 0, W, H);

        tempCtx.drawImage(maskCanvas, 0, 0);
        tempCtx.globalCompositeOperation = 'source-over';
        ctx.drawImage(tempCanvas, 0, 0);
      }

      // Click ripple reveal (no purple rim/glow)
      if (hasRipples) {
        for (let i = state.ripples.length - 1; i >= 0; i--) {
          const rip = state.ripples[i];
          const t = (now - rip.start) / rip.duration;
          if (t >= 1) { state.ripples.splice(i, 1); continue; }
          const eased = 1 - Math.pow(1 - t, 3);
          const radius = Math.max(1, rip.maxRadius * eased);
          const alpha = (1 - t) * 0.95;

          drawColorToTemp();
          maskCtx.clearRect(0, 0, W, H);
          const grad = maskCtx.createRadialGradient(rip.x, rip.y, radius * 0.45, rip.x, rip.y, radius);
          grad.addColorStop(0, 'rgba(255,255,255,0)');
          grad.addColorStop(0.7, `rgba(255,255,255,${alpha})`);
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          maskCtx.fillStyle = grad;
          maskCtx.fillRect(0, 0, W, H);

          tempCtx.drawImage(maskCanvas, 0, 0);
          tempCtx.globalCompositeOperation = 'source-over';
          ctx.drawImage(tempCanvas, 0, 0);
        }
      }
      // rim === 0 -> no ring / purple glow is drawn
    }

    function updatePos(clientX, clientY) {
      if (reduced) return;
      const rect = container.getBoundingClientRect();
      state.x = clientX - rect.left;
      state.y = clientY - rect.top;
      state.active = true;
      state.lastMove = performance.now();
    }

    const onMove = (e) => updatePos(e.clientX, e.clientY);
    const onDown = (e) => {
      if (reduced) return;
      updatePos(e.clientX, e.clientY);
      const rect = container.getBoundingClientRect();
      state.ripples.push({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        start: performance.now(),
        duration: 680,
        maxRadius: cfg.revealRadius * 1.35
      });
    };
    const onLeave = () => { state.active = false; };

    container.addEventListener('pointermove', onMove);
    container.addEventListener('pointerdown', onDown);
    container.addEventListener('pointerleave', onLeave);

    const onResize = () => { if (loaded) resize(); else dirty = true; };

    // Try the real image first; fall back to the built-in chrome knight SVG.
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { buildFromImage(img); };
    img.onerror = () => {
      const fb = new Image();
      fb.onload = () => { buildFromImage(fb); };
      fb.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(fallbackKnightSVG().trim());
    };
    img.src = cfg.src;

    resize();
    window.addEventListener('resize', onResize);
    rafId = requestAnimationFrame(draw);

    return {
      destroy() {
        cancelAnimationFrame(rafId);
        window.removeEventListener('resize', onResize);
        container.removeEventListener('pointermove', onMove);
        container.removeEventListener('pointerdown', onDown);
        container.removeEventListener('pointerleave', onLeave);
        container.innerHTML = '';
      }
    };
  }

  window.createDitherVeil = createDitherVeil;

  /**
   * DitherBackground wrapper:
   * - Starts DitherVeil in #dither-bg .dither-veil-container
   * - Forwards window pointermove/pointerdown and document pointerleave to the
   *   background, so the cards above never block the reveal
   * - Returns a cleanup function that removes every listener
   */
  window.initDitherBackground = function () {
    const bgRoot = document.getElementById('dither-bg');
    const container = bgRoot && bgRoot.querySelector('.dither-veil-container');
    if (!container) return function () {};

    const veil = createDitherVeil(container, {
      src: 'assets/knight-iridescent.png',
      fit: 'contain',
      pattern: 'floyd',
      pixelSize: 2,
      inkColor: '#000000',
      paperColor: '#ffffff',
      revealRadius: 220,
      softness: 0.6,
      linger: 1,
      rim: 0,
      removeCheckerboard: true
    });

    const send = (type, e) => {
      container.dispatchEvent(new PointerEvent(type, {
        clientX: e.clientX,
        clientY: e.clientY,
        pointerType: e.pointerType || 'mouse',
        button: e.button || 0
      }));
    };

    const onMove = (e) => send('pointermove', e);
    const onDown = (e) => send('pointerdown', e);
    const onLeave = () => container.dispatchEvent(new PointerEvent('pointerleave'));

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);

    // Fade the hint once the user interacts
    const hint = document.querySelector('.dither-hint');
    const fadeHint = () => { if (hint) hint.style.opacity = '0.28'; };
    if (hint) window.addEventListener('pointermove', fadeHint, { once: true, passive: true });

    return function cleanup() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', fadeHint);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      veil.destroy();
    };
  };
})();
