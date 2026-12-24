/* Both player canvases are driven by their existing playback / visibility RAF. */
(() => {
  const {sin, cos, PI, abs, max, min, floor, sqrt, exp} = Math;
  const tau = PI * 2;
  const cap = (v, lo = 0, hi = 1) => max(lo, min(hi, v));
  const fract = x => x - floor(x);
  const slew = (value, target, attack, release, rise, fall, dt) =>
    value + cap((target - value) * (target > value ? attack : release), -fall * dt, rise * dt);
  // Fixed themes keep their own colors; Dynamic consumes the selected artwork
  // palette via the same theme tokens as the UI. No music-driven hue cycling.
  const themeColors = new Set(['dynamic','plum-nocturne','copper-hour','forest-rain','abyssal-tide','ember-rose','soft-mocha','blue-hour','custom']);
  const silver = [174,174,174, 231,231,231, 255,255,255];
  const graphite = [76,76,76, 134,134,134, 31,31,31];
  const colorAt = (values, at = 0, alpha = 1) =>
    'rgba(' + Math.round(values[at]) + ',' + Math.round(values[at + 1]) + ',' + Math.round(values[at + 2]) + ',' + alpha + ')';
  function readRGB(style, key) {
    const values = style.getPropertyValue(key).match(/[\d.]+/g);
    if (!values || values.length < 3) return null;
    return values.slice(0, 3).map(v => cap(Number(v), 0, 255));
  }
  function fixedPalette(style, theme, pale) {
    if (!themeColors.has(theme)) return pale ? graphite : silver;
    const a = readRGB(style, '--accent-rgb'), b = readRGB(style, '--accent2-rgb') || a;
    if (!a || !b) return pale ? graphite : silver;
    const lift = (rgb, minimum) => {
      const luminance = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
      const f = max(.085, (minimum - luminance) / max(1, 255 - luminance));
      return rgb.map(v => v + (255 - v) * f);
    };
    // Change luminance, not hue. Near-white highlights are still tinted by the
    // exact selected theme; white backgrounds get a darker version of its accents.
    const mix = a.map((v, i) => (v + b[i]) * .5);
    return pale ? [...a.map(v => v * .55), ...b.map(v => v * .73), ...mix.map(v => v * .33)]
      : [...lift(a, 156), ...lift(b, 191), ...mix.map(v => v + (255 - v) * .70)];
  }
  // Ignore the analyzer's bottom byte floor; quiet real energy rises smoothly above it.
  const levels = Float32Array.from({length: 256}, (_, v) => cap((v - 6) / 249) ** .82);
  // Deterministic seeds are shared between the two independent surfaces.
  const seeds = Float32Array.from({length: 4096}, (_, i) => fract(sin(19.31 * (i + 1)) * 47219.71));
  const groups = [[20, 65, 4], [65, 165, 5], [165, 2000, 15], [2000, 20000, 16]];
  window.createInterplayVisualizer = canvas => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return {render() {}, reset() {}, ambient() {}, idle() {}, setPalette() {}};
    const mobile = document.documentElement.matches('.is-ios, .is-android');
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let w = 0, h = 0, cx, cy, unit, pixel, lite = mobile, pale = false;
    let mode = 'tide', quality = 1, expensive = 0, cheap = 0, bufferDirty = false;
    let focusX = .5, focusY = .5, pointerX = 0, pointerY = 0, targetX = 0, targetY = 0;
    let lastPointer = 0;
    let lastStalledPaint = -Infinity;
    let last = null, activity = 'idle', dt = 0, t = 0, spin = 0, flow = 0, travel = 0;
    let bass = 0, subEnergy = 0, kickEnergy = 0, middle = 0, treble = 0, pulse = 0, velocity = 0, flash = 0, impulse = 0;
    let baseline = 0, kickBaseline = 0, cooldown = 0, movement = 1, armed = true, sensitivity = 1;
    const bands = new Float32Array(40), targets = new Float32Array(40);
    const starts = new Uint16Array(40), ends = new Uint16Array(40);
    const ranges = new Uint16Array(8);
    let lastLength, lastRate, lastFFT;

    // Paint only soft point-spread functions when the palette changes.
    // Every visible scene geometry is rebuilt from independent particles.
    function sprite(size) {
      return Object.assign(document.createElement('canvas'), {width: size, height: size});
    }
    const glows = [sprite(64), sprite(64), sprite(64)];
    let current, paletteKey = '', dirty = false;
    let cool, warm, light, ink, doppler;
    function bake() {
      // Three contrast levels use only the selected static theme's hues.
      cool = colorAt(current, 0);
      warm = colorAt(current, 3);
      light = colorAt(current, 6);
      const round = !['supernova','tide','ribbon','neural','pulse-grid','rain'].includes(mode);
      const span = round ? unit * 1.18 : w * .5;
      ink = ctx.createLinearGradient(cx - span, cy - h * .08, cx + span, cy + h * .08);
      ink.addColorStop(0, cool);
      ink.addColorStop(.35, cool);
      ink.addColorStop(.5, light);
      ink.addColorStop(.65, warm);
      ink.addColorStop(1, warm);
      doppler = ctx.createLinearGradient(cx - unit, 0, cx + unit, 0);
      doppler.addColorStop(0, colorAt(current, 0, .78));
      doppler.addColorStop(.32, colorAt(current, 0, .93));
      doppler.addColorStop(.52, warm);
      doppler.addColorStop(.75, light);
      doppler.addColorStop(1, warm);
      glows.forEach((s, i) => {
        const g = s.getContext('2d'), wash = g.createRadialGradient(32, 32, 0, 32, 32, 32);
        g.clearRect(0, 0, 64, 64);
        wash.addColorStop(0, colorAt(current, i * 3));
        wash.addColorStop(.12, colorAt(current, i * 3, .88));
        wash.addColorStop(.32, colorAt(current, i * 3, .46));
        wash.addColorStop(.63, colorAt(current, i * 3, .095));
        wash.addColorStop(1, colorAt(current, i * 3, 0));
        g.fillStyle = wash;
        g.fillRect(0, 0, 64, 64);
      });
    }
    function palette(force = false) {
      if (!w || !h || document.hidden) { dirty = true; return; }
      const style = getComputedStyle(canvas);
      const nextX = Number(style.getPropertyValue('--viz-focus')) || .5;
      const nextY = Number(style.getPropertyValue('--viz-focus-y')) || .5;
      const theme = document.documentElement.dataset?.theme || 'midnight-glass';
      const bg = (theme === 'custom' || theme === 'dynamic') ? readRGB(style, '--bg2-rgb') : null;
      const lightBackground = bg && (bg[0] * .2126 + bg[1] * .7152 + bg[2] * .0722 > 165);
      // Both Wave and fullscreen follow the active theme's surface contrast.
      // Dynamic updates only when artwork/theme tokens actually change.
      const nextPale = theme === 'frosted-alabaster' || theme === 'light' || theme === 'soft-mocha' || !!lightBackground;
      const next = fixedPalette(style, theme, nextPale);
      const key = theme + '|' + nextPale + '|' + next.join(',');
      if (!force && current && !dirty && nextX === focusX && nextY === focusY && paletteKey === key) return;
      focusX = nextX; focusY = nextY; pale = nextPale; paletteKey = key;
      cx = w * focusX;
      cy = h * focusY;
      unit = min(w * .35, h * .38, min(cy, h - cy) * .85);
      pixel = cap(sqrt(w * h) / 600, .8, 1.75);
      // One rebake per changed theme palette; no per-frame hue modulation.
      current = next;
      bake();
      dirty = false;
      paint(true);
    }
    // Compatibility entry point: only the shared theme tokens can rebake the renderer.
    function setPalette() {}
    function sizeBuffer() {
      lite = mobile || document.documentElement.matches('.render-lite');
      const budget = (mobile ? 480000 : lite ? 600000 : 1600000) * quality * quality;
      const ratio = min(window.devicePixelRatio || 1, lite ? 1.35 : 2, sqrt(budget / (w * h)));
      const width = max(1, Math.round(w * ratio)), height = max(1, Math.round(h * ratio));
      if (width !== canvas.width) canvas.width = width;
      if (height !== canvas.height) canvas.height = height;
      ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
      bufferDirty = false;
    }
    new ResizeObserver(([entry]) => {
      w = Math.round(entry.contentRect.width);
      h = Math.round(entry.contentRect.height);
      if (w && h) {
        sizeBuffer();
        palette(true);
      }
    }).observe(canvas);
    document.addEventListener('interplay-palette', () => palette());
    document.addEventListener('visibilitychange', () => {
      last = null;
      if (dirty && !document.hidden) palette(true);
    });
    document.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch' || !w || !h || document.hidden || reduced?.matches) return;
      const now = performance.now();
      if (now - lastPointer < 45 || last === null || now - last > 200) return;
      lastPointer = now;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      targetX = cap((e.clientX - rect.left) / rect.width * 2 - 1, -1, 1);
      targetY = cap((e.clientY - rect.top) / rect.height * 2 - 1, -1, 1);
    }, {passive: true});
    document.addEventListener('pointerout', e => { if (!e.relatedTarget) targetX = targetY = 0; }, {passive: true});

    function point(x, y, r) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, tau);
    }
    function fill(alpha, color = ink) {
      ctx.globalAlpha = cap(alpha);
      ctx.fillStyle = color;
      ctx.fill();
    }
    function glow(x, y, radius, alpha, index = 0, height = radius) {
      if (alpha < .012 || radius < .5 || height < .5) return;
      ctx.globalAlpha = cap(alpha) * (pale ? .70 : 1);
      ctx.drawImage(glows[index], x - radius, y - height, radius * 2, height * 2);
    }
    // A soft, unfocused foreground and a sharp band in the middle distance.
    function dust() {
      const n = floor((lite ? 88 : 205) * quality);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const j = i * 4, z = seeds[j + 2], k = .74 / (1 - .63 * z);
        let x = w * fract(seeds[j] + t * .006 * k) + pointerX * k * 5;
        let y = h * fract(seeds[j + 1] - t * .009 * k) + pointerY * k * 4;
        const glint = (.52 + treble) * (.5 + .5 * cos(t * 2.6 + seeds[j + 3] * 40));
        if (z > .86 || z < .1) glow(x, y, pixel * k * (1.8 + glint * 2.5), .12 + .22 * glint, i % 3);
        else point(x, y, pixel * k * (.36 + .65 * glint));
      }
      fill(.38 + .29 * treble, light);
    }
    // Tiny particles below a pixel use cheap path rectangles. Larger ones stay round.
    function speck(x, y, r) {
      if (r <= pixel * .92) ctx.rect(x - r * .78, y - r * .78, 1.56 * r, 1.56 * r);
      else point(x, y, r);
    }
    function sampleBand(array, u) {
      const v = cap(u) * 39, i = min(38, floor(v));
      return array[i] + (array[i + 1] - array[i]) * (v - i);
    }
    // Preserve one dimension of fine structure under desktop adaptive quality;
    // the second dimension and backing buffer still scale down independently.
    const detail = () => lite ? quality : .40 + quality * .60;
    // Stored scene keys are compatibility IDs only; the geometry below is a new collection.
    function surf() {
      // Layered waves break into a fine crest of beads rather than bouncing as a whole.
      const rows = floor((lite ? 15 : 25) * quality);
      const columns = floor((lite ? 68 : 126) * detail());
      const width = min(w * .47, unit * 1.86), depth = unit * .84;
      const yaw = -.15 + .10 * sin(spin * .4) + pointerX * .09, ca = cos(yaw), sa = sin(yaw);
      const motion = travel * 1.22;
      glow(cx, cy, width, .15 + pulse * .08, 0, unit * .47);
      for (let row = 0; row <= rows; row++) {
        const v = row / rows, z = (v * 2 - 1) * depth;
        const amplitude = (.065 + .10 * v + .07 * subEnergy + .045 * kickEnergy) * unit;
        const offset = motion - v * 8.6;
        ctx.beginPath();
        for (let i = 0; i <= columns; i++) {
          const u = i / columns, f = u * 2 - 1, x = f * width;
          const note = sampleBand(bands, u), angle = offset + f * 2.5;
          const wave = sin(angle), crest = .5 + .5 * wave;
          const chop = sin(angle * 2 + middle + .45 * note);
          const surface = amplitude * (wave + .24 * chop) + unit * (.045 + .028 * middle) * note * cos(f * 12 - flow);
          const xx = x * ca - z * sa, zz = x * sa + z * ca, p = 1 / (1 - zz / (unit * 4.3));
          const sx = cx + xx * p, sy = cy + (.39 * zz - surface) * p;
          const grain = pixel * p * (.65 + v * .33 + note * .24 + treble * .19 + crest * .43);
          speck(sx, sy, grain);
          if (crest > .89 && i % 4 === 0) {
            const foam = crest * crest * (.7 + note * .4);
            speck(sx + .9 * grain * chop, sy - grain * (1.8 + foam + treble * .8), grain * .68);
          }
          if (crest > .96 && row % 5 === 0 && i % 17 === 0) glow(sx, sy, grain * 4.2, .30 + pulse * .16, 2);
        }
        fill(.35 + .53 * v, row % 4 === 0 ? light : ink);
      }
    }

    function lotus() {
      // Sculptural petal surfaces in three staggered tiers, seen from above.
      const bloom = unit * (.91 + subEnergy * .075 + pulse * .035);
      const turn = spin * .46 + pointerX * .15;
      const view = .57 + .08 * sin(spin * .5) + pointerY * .035;
      const cu = max(6, floor((lite ? 11 : 18) * detail()));
      const cv = max(4, floor((lite ? 5 : 8) * quality));
      glow(cx, cy, bloom * 1.34, .17 + pulse * .10);
      // Back petals and then front petals: front surfaces remain crisp and bright.
      for (let side = -1; side <= 1; side += 2) {
        for (let tier = 0; tier < 3; tier++) {
          const petalCount = 8 - tier * 2, length = bloom * (1.03 - tier * .21);
          const base = bloom * (.045 + tier * .015);
          for (let petal = 0; petal < petalCount; petal++) {
            const a = petal * tau / petalCount + turn + tier * .46;
            if ((sin(a) >= 0 ? 1 : -1) !== side) continue;
            const ca = cos(a), sa = sin(a);
            const note = sampleBand(bands, fract(petal / petalCount + tier * .13));
            ctx.beginPath();
            for (let i = 1; i <= cu; i++) {
              const u = i / cu;
              const petalSin = sin(PI * u);
              const petalWidth = length * (.30 - tier * .021) * petalSin ** .82;
              const petalBase = -length * sin(PI * u * .77) * (.21 + tier * .17 + bass * .045);
              const curl = (.038 + .069 * middle) * sin(flow * 1.05 + u * 4 + petal) + note * .055;
              const r = base + length * u * (1 + curl);
              for (let j = 0; j <= cv; j++) {
                const v = 2 * j / cv - 1, tangent = v * petalWidth;
                const x = ca * r - sa * tangent, z = sa * r + ca * tangent;
                const height = petalBase - length * (.085 + middle * .045) * (1 - v * v) * petalSin;
                const p = 1 / (1 - z / (unit * 4.5));
                const sx = cx + x * p, sy = cy + (height + z * view) * p;
                const edge = j === 0 || j === cv || i === cu;
                speck(sx, sy, pixel * p * (edge ? 1.60 + treble * .28 : .84 + note * .39 + .24 * (1 - abs(v))));
                if ((i === cu || (i === floor(cu * .63) && j === floor(cv * .5))) && j % 3 === 0) glow(sx, sy, pixel * 4.6, .34 + treble * .17, 2);
              }
            }
            fill(side > 0 ? .89 + tier * .045 : .48 + tier * .12, tier === 2 ? light : ink);
          }
        }
      }
      // Discrete stamens give the blossom a delicate, airy center.
      ctx.beginPath();
      const stamens = lite ? 33 : 68;
      for (let i = 0; i < stamens; i++) {
        const a = i * 2.399963 + turn, r = bloom * .16 * sqrt(seeds[i]);
        const x = r * cos(a), z = r * sin(a);
        speck(cx + x, cy - bloom * .12 + z * view, pixel * (1.08 + seeds[i] * .6 + treble * .21));
      }
      fill(.97, light);
    }

    // Per-frame column vectors reused by every depth/ring. Float64 preserves exact projected coordinates.
    const domeTrig = new Float64Array(73 * 4);
    function jellyfish() {
      const bellX = cx + unit * .13 * sin(spin * .65) + pointerX * unit * .09;
      const bellY = cy - unit * .27 + unit * (.073 * cos(flow * 1.28) - pulse * .035);
      const radius = unit * (.67 + subEnergy * .105 + pulse * .043);
      const stretch = .72 - kickEnergy * .085 - pulse * .052 + middle * .073;
      const tilt = sin(spin * .8) * .19 + pointerX * .13;
      const ct = cos(tilt), st = sin(tilt);
      const strands = lite ? 11 : 17, steps = floor((lite ? 34 : 58) * detail());
      glow(bellX, bellY - radius * .24, radius * 1.25, .20 + flash * .24);
      // Flowing tendrils begin inside the bell and float along curved, frequency-driven paths.
      for (let j = 0; j < strands; j++) {
        const k = 2 * j / (strands - 1) - 1;
        const note = sampleBand(bands, abs(k));
        const startX = k * radius * .82;
        const startY = radius * (.15 + .09 * cos(k * PI));
        const extent = unit * (.96 + .24 * seeds[j] + subEnergy * .095 + note * .13);
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const ripple = radius * (.11 + middle * .12 + note * .11) * sin(t * (1.7 + seeds[j] * .75) + j * .73 - u * 9.2) * u;
          const drift = sin(t * .84 + j * .38 - u * 3.4) * radius * (.15 + pulse * .065) * u;
          const x = startX + ripple + drift + k * u * radius * .12;
          const y = startY + u * extent;
          const sparkle = treble * pixel * .80 * sin(travel * 4.2 + i * .58 + j);
          const sx = bellX + x * ct - y * st + sparkle;
          const sy = bellY + x * st + y * ct;
          speck(sx, sy, pixel * (.76 + .94 * (1 - u) + note * .37 + .16 * treble * sin(travel * 4.2 + i * .58 + j) ** 2));
          if (i % 15 === 0 && j % 3 === 0) glow(sx, sy, pixel * (4 + treble * 3), .28 + pulse * .18, 2);
        }
        fill(.46 + .45 * (1 - abs(k)) + pulse * .08, j & 1 ? light : ink);
      }
      // Half-dome membrane, not a closed sphere; nearer folds are brighter.
      const rings = floor((lite ? 12 : 19) * quality), columns = floor((lite ? 43 : 73) * detail());
      for (let i = 0; i < columns; i++) {
        const b = i * tau / columns + spin * .22, k = i * 4;
        domeTrig[k] = sin(b); domeTrig[k + 1] = cos(b);
        domeTrig[k + 2] = cos(b * 9 + flow * 2.1); domeTrig[k + 3] = sin(9 * b + t * 1.3);
      }
      for (let side = -1; side <= 1; side += 2) {
        for (let j = 0; j <= rings; j++) {
          const a = j / rings * PI * .53, polar = sin(a), dome = -cos(a), polar4 = polar ** 4;
          ctx.beginPath();
          for (let i = 0; i < columns; i++) {
            const k = i * 4, z = polar * domeTrig[k];
            if ((z >= 0 ? 1 : -1) !== side) continue;
            const note = sampleBand(bands, fract(i / columns + j * .04));
            const r = radius * (1 + (.067 + kickEnergy * .024 + middle * .022) * domeTrig[k + 2] * polar + note * .071);
            const p = 1 / (1 - z * .34);
            const x = r * polar * domeTrig[k + 1] * p;
            const y = r * (dome * stretch + .08 * z + polar4 * .071 * domeTrig[k + 3]) * p;
            const sx = bellX + x * ct - y * st, sy = bellY + x * st + y * ct;
            const rim = j === rings;
            speck(sx, sy, pixel * p * (.70 + .47 * (side > 0) + (rim ? .57 : 0) + treble * .20 + note * .17));
            if (rim && i % 7 === 0) glow(sx, sy, pixel * (5 + treble * 3), .43 + pulse * .29, 2);
          }
          fill(side < 0 ? .38 : .72 + .24 * j / rings, j === rings ? light : ink);
        }
      }
    }

    function dandelion() {
      const radius = unit * (.72 + subEnergy * .065 + pulse * .045);
      const hub = unit * (.20 + bass * .070 + pulse * .050);
      const tilt = .25 + .13 * sin(spin * .65) + pointerY * .08;
      const ct = cos(tilt), st = sin(tilt);
      glow(cx, cy, hub * 1.28, .23 + pulse * .13, 2);
      // Gentle curving stalk, with a bright tip feeding the airy seed head.
      ctx.beginPath();
      const stalk = floor((lite ? 28 : 52) * detail());
      for (let i = 0; i <= stalk; i++) {
        const u = i / stalk, x = cx - unit * .21 * u * u + middle * unit * .055 * sin(u * 4 - t * .6) * u;
        const y = cy + unit * (1.13 * u);
        speck(x, y, pixel * (1.13 - u * .22));
        if (i % 4 === 0) speck(x + pixel * 1.25, y, pixel * .52);
      }
      fill(.61, cool);
      // The rays end in individual soft parachutes, not a closed sphere.
      const rays = floor((lite ? 58 : 119) * detail());
      for (let side = -1; side <= 1; side += 2) {
        ctx.beginPath();
        for (let j = 0; j < rays; j++) {
          const z = 1 - 2 * (j + .5) / rays, polar = sqrt(max(0, 1 - z * z));
          const a = j * 2.399963 + spin * .42;
          const vx = polar * cos(a), vy = polar * sin(a);
          const yy = vy * ct - z * st, zz = z * ct + vy * st;
          if ((zz >= 0 ? 1 : -1) !== side) continue;
          const note = sampleBand(bands, j / rays), r = radius * (.86 + .15 * seeds[j] + note * .071 + .025 * sin(flow + j * .43) * (1 + middle));
          const p = 1 / (1 - zz * .30);
          const dx = vx * r * p, dy = yy * r * p;
          const m = max(4, floor((lite ? 7 : 11) * quality));
          for (let k = 1; k <= m; k++) {
            const u = k / m;
            const bend = sin(u * PI) * middle * radius * .038;
            speck(cx + dx * u - yy * bend, cy + dy * u + vx * bend, pixel * p * (.70 + .37 * u + note * .15));
          }
          // Four hairs in a soft fan, each made of several tiny points.
          const tipX = cx + dx, tipY = cy + dy, a2 = Math.atan2(dy, dx);
          const fan = radius * (.066 + treble * .023 + note * .014);
          for (let f = -2; f <= 2; f++) {
            const angle = a2 + f * .48 + .11 * sin(t + j), ca = cos(angle), sa = sin(angle);
            for (let k = 1; k <= 3; k++) {
              const length = fan * k / 3;
              speck(tipX + ca * length, tipY + sa * length, pixel * (.90 + .26 * (1 - k / 3) + treble * .20));
            }
          }
          if (j % 7 === 0) glow(tipX, tipY, pixel * 4.0, .23 + treble * .18, 2);
        }
        fill(side > 0 ? .94 : .41, side > 0 ? light : cool);
      }
      // A few detached seeds float gently away and fade naturally at the end of their path.
      ctx.beginPath();
      for (let j = 0; j < (lite ? 13 : 24); j++) {
        const u = fract(seeds[j + 77] + travel * (.065 + seeds[j] * .035));
        const fade = min(1, u * 6, (1 - u) * 5);
        if (fade < .05) continue;
        const a = seeds[j + 150] * tau;
        const x = cx + cos(a) * radius * (.85 + u * .72) + unit * u * .48;
        const y = cy + sin(a) * radius * (.85 + u * .5) - unit * u * .26 + middle * unit * .024 * sin(t + j);
        const grain = pixel * sqrt(fade) * (1.0 + treble * .25);
        speck(x, y, grain * 1.22);
        for (let k = -2; k <= 2; k++) speck(x + k * grain * 1.6, y - grain * (2 + abs(k) * .55), grain * .66);
      }
      fill(.68, light);
    }

    // A real, fixed perfect maze (DFS). The traversal stores backtracking steps, so
    // racing points always travel along connected passages and never teleport.
    const mazeN = 9, mazeSize = mazeN * mazeN;
    const mazeWalls = new Uint8Array(mazeSize).fill(15), mazePath = new Uint16Array(mazeSize * 2);
    let mazePathLength = 1;
    (() => {
      const visited = new Uint8Array(mazeSize), stack = new Uint16Array(mazeSize);
      const dx = [0,1,0,-1], dz = [-1,0,1,0];
      let top = 0, tick = 0, currentCell = 0;
      visited[0] = 1;
      while (top >= 0) {
        const x = currentCell % mazeN, z = floor(currentCell / mazeN);
        const order = floor(seeds[tick++ % seeds.length] * 4);
        let direction = -1, nextCell = 0;
        for (let n = 0; n < 4; n++) {
          const d = (order + n) % 4, xx = x + dx[d], zz = z + dz[d];
          if (xx < 0 || xx >= mazeN || zz < 0 || zz >= mazeN) continue;
          const candidate = zz * mazeN + xx;
          if (!visited[candidate]) { direction = d; nextCell = candidate; break; }
        }
        if (direction < 0) {
          if (top === 0) break;
          currentCell = stack[--top];
        } else {
          mazeWalls[currentCell] &= ~(1 << direction);
          mazeWalls[nextCell] &= ~(1 << ((direction + 2) % 4));
          stack[++top] = nextCell;
          currentCell = nextCell;
          visited[currentCell] = 1;
        }
        mazePath[mazePathLength++] = currentCell;
      }
    })();
    function labyrinth() {
      const scale = unit * (.24 + subEnergy * .015);
      const angle = .62 + .20 * sin(spin * .48) + pointerX * .08;
      const ca = cos(angle), sa = sin(angle), pitch = .52 + .08 * middle + pointerY * .04;
      const layers = lite ? 2 : 3;
      let sx = 0, sy = 0, perspective = 1;
      function emit(x, z, y, size) {
        const xx = x * ca - z * sa, zz = x * sa + z * ca;
        perspective = 1 / (1 - zz / (unit * 5.2));
        sx = cx + xx * perspective;
        sy = cy + (zz * pitch - y) * perspective;
        speck(sx, sy, pixel * size * perspective);
      }
      // Raised walls in two/three neutral depth tiers. All visible geometry is dots.
      for (let layer = 0; layer < layers; layer++) {
        const elevation = unit * (.055 + layer * .085 + bass * .025 * layer);
        ctx.beginPath();
        for (let z = 0; z < mazeN; z++) {
          for (let x = 0; x < mazeN; x++) {
            const wall = mazeWalls[z * mazeN + x];
            const xx = (x - mazeN * .5) * scale, zz = (z - mazeN * .5) * scale;
            const beads = lite ? 4 : 5;
            const wallNote = sampleBand(bands, (z * mazeN + x) / mazeSize);
            const localSize = 1 + .18 * wallNote + .10 * (1 + sin(flow * 2 + x * .6 + z)) * treble;
            if (z === 0 && wall & 1) for (let q = 0; q <= beads; q++) emit(xx + scale * q / beads, zz, elevation, .72 * localSize);
            if (x === 0 && wall & 8) for (let q = 0; q <= beads; q++) emit(xx, zz + scale * q / beads, elevation, .72 * localSize);
            if (wall & 2) for (let q = 0; q <= beads; q++) emit(xx + scale, zz + scale * q / beads, elevation, (.88 + layer * .18) * localSize);
            if (wall & 4) for (let q = 0; q <= beads; q++) emit(xx + scale * q / beads, zz + scale, elevation, (.88 + layer * .18) * localSize);
          }
        }
        fill(.38 + layer / max(1, layers - 1) * .57, layer === layers - 1 ? light : cool);
      }
      // Several small packets move calmly through actual connected corridors.
      ctx.beginPath();
      const packets = lite ? 8 : 13;
      for (let i = 0; i < packets; i++) {
        const note = sampleBand(bands, i / packets);
        const pos = travel * 2.05 + i * mazePathLength / packets;
        for (let j = 0; j < 4; j++) {
          const q = pos - j * .19, a = floor(q), f = fract(q);
          const at = ((a % mazePathLength) + mazePathLength) % mazePathLength;
          const from = mazePath[at], to = mazePath[(at + 1) % mazePathLength];
          const x = (from % mazeN * (1 - f) + to % mazeN * f + .5 - mazeN * .5) * scale;
          const z = (floor(from / mazeN) * (1 - f) + floor(to / mazeN) * f + .5 - mazeN * .5) * scale;
          emit(x, z, unit * (.26 + .04 * note * sin(flow + i)), 1.68 - j * .22 + note * .25 + treble * .20);
          if (!j) glow(sx, sy, pixel * (4.8 + treble * 2), .44 + pulse * .18, 2);
        }
      }
      fill(.96, light);
    }

    function meteors() {
      // Multi-depth diagonal meteor rain. Each moving streak is a spaced particle trail.
      const count = floor((lite ? 49 : 100) * detail());
      const vx = w * -.70, vy = h * 1.05;
      for (let depth = 0; depth < 3; depth++) {
        ctx.beginPath();
        for (let i = depth; i < count; i += 3) {
          const a = seeds[i], b = seeds[i + 153], c = seeds[i + 306], d = seeds[i + 459];
          const level = sampleBand(bands, a);
          const speed = .19 + c * .41;
          const age = fract(d + travel * speed), z = .35 + depth * .25 + c * .10;
          const visible = min(1, age * 10, (1 - age) * 10);
          if (visible < .10) continue;
          const startX = w * (.21 + a * 1.05);
          const startY = h * (-.22 + b * .90);
          const drift = sin(age * 5 + spin + i) * unit * (.028 + middle * .062);
          const x = startX + vx * age * z + drift;
          const y = startY + vy * age * z;
          if (x < -w * .25 || x > w * 1.2 || y < -h * .25 || y > h * 1.30) continue;
          const trail = (.044 + c * .079 + level * .050 + pulse * .041 + kickEnergy * .022) * z;
          const n = max(5, floor((lite ? 11 : 18) * quality));
          const size = pixel * (1.22 + z * 1.20 + level * .62 + treble * .34) * sqrt(visible);
          for (let j = 0; j <= n; j++) {
            const q = j / n;
            if (age < trail * q) break;
            const tick = age - trail * q;
            const jitter = sin(j * .85 + travel * 4.1 + i) * treble * pixel * 1.0 * q;
            const px = startX + vx * tick * z + sin(tick * 5 + spin + i) * unit * (.028 + middle * .062) + jitter;
            const py = startY + vy * tick * z;
            speck(px, py, size * (.20 + .80 * (1 - q) ** 1.3));
            if (j === 0 && depth === 2) speck(px + size * .5, py - size * .7, size * .48);
          }
          if (i % 4 === 0) glow(x, y, size * (4.4 + treble * 2), .46 + flash * .28, 2);
        }
        fill(.40 + depth * .29, depth === 2 ? light : ink);
      }
    }

    function kaleidoscope() {
      // Eight rotated mirrors interleave two ornamental bead filigree layers.
      const spokes = 8, steps = floor((lite ? 24 : 42) * detail()), lanes = lite ? 5 : 8;
      const radius = unit * (1.02 + subEnergy * .045), turn = spin * .31, tilt = .75 + .10 * sin(spin * .43);
      glow(cx, cy, radius * 1.15, .16 + pulse * .09, 1);
      for (let ring = 0; ring < 3; ring++) {
        ctx.beginPath();
        for (let petal = 0; petal < spokes; petal++) {
          const angle = turn + petal * tau / spokes + ring * (.15 + .065 * sin(flow * .65));
          for (let i = 0; i <= steps; i++) {
            const u = i / steps, note = sampleBand(bands, u), r = radius * (.15 + .78 * u) * (1 - ring * .21);
            const petalWidth = (.28 + ring * .025) * sin(PI * u) * (.81 + note * .18);
            const shimmer = .5 + .5 * cos(u * 9 - flow * 1.10 + ring);
            for (let j = 0; j < lanes; j++) {
              const v = j / (lanes - 1) * 2 - 1;
              const a = angle + v * petalWidth + .04 * sin(flow + u * 4 + ring);
              const rr = r * (1 + (.024 + .055 * middle) * (shimmer * 2 - 1) * (1 - v * v));
              const x = rr * cos(a), y = rr * sin(a);
              const sx = cx + x, sy = cy + y * tilt;
              const edge = j === 0 || j === lanes - 1;
              const grain = pixel * (edge ? 1.26 + treble * .23 : .62 + note * .24 + .18 * shimmer);
              speck(sx, sy, grain);
              if (i === steps && j === 0) glow(sx, sy, grain * 4.5, .32 + pulse * .18, 2);
            }
          }
        }
        fill(.70 + ring * .10, ring === 2 ? light : ring === 1 ? warm : ink);
      }
    }

    function liquidMetal() {
      // Elliptical pools of mercury form an asymmetric, shifting reflective contour.
      // The dense inner folds create fluid highlights, not a rigid 3D shell or mesh.
      const rings = floor((lite ? 19 : 32) * quality), beads = floor((lite ? 80 : 155) * detail());
      const span = min(w * .47, unit * 1.49), height = unit * .70;
      const yaw = -.20 + .10 * sin(spin * .43), ct = cos(yaw), st = sin(yaw);
      glow(cx, cy, span, .18 + pulse * .09, 1, height);
      for (let row = 1; row <= rings; row++) {
        const u = row / rings, count = max(6, floor(beads * u));
        const offset = .07 * sin(flow + row * .25);
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const a = i * tau / count + offset, ca = cos(a), sa = sin(a);
          const note = sampleBand(bands, .5 + .5 * ca);
          const shape = 1 + .21 * sin(a * 2 + spin) + .13 * cos(a * 3 - flow)
            + .06 * middle * sin(a * 5 + t) + .055 * note;
          const ridge = sin(a * 3 + u * 13 - travel * 1.3);
          const radius = u * shape * (1 + subEnergy * .04 + (.09 + .035 * kickEnergy) * ridge * u);
          const x = span * radius * ca, y = height * radius * sa + height * .08 * sin(a * 4 + flow) * u;
          const sx = cx + x * ct - y * st, sy = cy + y * ct + x * st;
          const shine = .5 + .5 * cos(a * 4 - u * 9 + spin), grain = pixel * (.63 + .83 * shine + note * .25 + treble * .25);
          speck(sx, sy, grain);
          if (shine > .93 && row % 5 === 0 && i % 11 === 0) glow(sx, sy, grain * 4.7, .27 + pulse * .15, 2);
        }
        fill(.39 + u * .43, row % 4 === 1 ? light : ink);
      }
    }

    function sphere() {
      // Fibonacci shell, locally deformed by a bounded travelling three-frequency field.
      const count = floor((lite ? 1100 : 2400) * (.50 + quality * .50));
      const radius = unit * (.86 + subEnergy * .048), yaw = spin * .43, tilt = .37 + pointerY * .13;
      const ct = cos(tilt), st = sin(tilt);
      glow(cx, cy, radius * 1.15, .20 + pulse * .09, 1);
      for (let side = -1; side <= 1; side += 2) {
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const v = 1 - 2 * (i + .5) / count, p0 = sqrt(max(0, 1 - v * v));
          const a = i * 2.399963 + yaw, ca = cos(a), sa = sin(a), note = sampleBand(bands, i / count);
          const x0 = p0 * ca, z0 = p0 * sa, y0 = v;
          const yy = y0 * ct - z0 * st, zz = z0 * ct + y0 * st;
          if ((zz >= 0 ? 1 : -1) !== side) continue;
          const fold = sin(a * 3 + flow + v * 8) * cos(v * 7 - spin);
          const r = radius * (1 + (.025 + .066 * middle) * fold + note * .060 + .039 * kickEnergy * cos(v * 11 + t));
          const p = 1 / (1 - zz * .27), sx = cx + r * x0 * p, sy = cy + r * yy * p;
          const grain = pixel * p * (.69 + .29 * (zz + 1) + note * .24 + (.10 + treble * .23) * (1 + fold));
          speck(sx, sy, grain);
          if (side > 0 && i % 41 === 0) glow(sx, sy, grain * 4.1, .34 + pulse * .16, 2);
        }
        fill(side < 0 ? .27 : .93, side > 0 ? light : cool);
      }
    }

    function silk() {
      // Loose silk folds move independently across the screen, with delicate finished edges.
      const rows = floor((lite ? 12 : 20) * quality), columns = floor((lite ? 65 : 112) * detail());
      const span = min(w * .46, unit * 1.20), height = unit * 1.20;
      const yaw = -.56 + .09 * sin(spin * .42), ca = cos(yaw), sa = sin(yaw);
      glow(cx, cy, span, .18 + pulse * .08, 1, height * .92);
      for (let row = 0; row <= rows; row++) {
        const v = row / rows * 2 - 1;
        ctx.beginPath();
        for (let i = 0; i <= columns; i++) {
          const u = i / columns, f = 2 * u - 1, note = sampleBand(bands, u);
          const taper = .37 + .63 * sin(PI * u);
          const a = f * 3.3 - flow + v * 5.7, b = f * 2.5 + spin + v * 5.2;
          const fold = sin(a), z = height * (.28 * fold + .11 * cos(b) * (1 + note));
          const x = span * f + height * .12 * sin(v * PI + spin) * taper, y = height * .56 * v * taper + height * (.19 * sin(f * 3 + t) + (.13 + .065 * note) * fold * (1 + middle));
          const p = 1 / (1 - z / (unit * 4));
          const sx = cx + (x * ca - y * sa) * p, sy = cy + (x * sa + y * ca) * p;
          const edge = row === 0 || row === rows, sheen = .5 + .5 * cos(a + .8);
          const grain = pixel * p * (edge ? 1.26 + treble * .29 : .57 + .80 * sheen + note * .26);
          speck(sx, sy, grain);
          if ((edge || sheen > .96) && i % 13 === 0) glow(sx, sy, grain * 4.8, .32 + pulse * .13, 2);
        }
        fill(.50 + .28 * (v + 1) * .5, row === 0 || row === rows || row % 5 === 0 ? light : ink);
      }
    }

    function pulseGrid() {
      // A quiet perspective field with travelling concentric frequency ripples.
      // Height stays low; the full spectrum is visible as moving bead brightness/curvature.
      const rows = floor((lite ? 17 : 28) * quality), columns = floor((lite ? 62 : 112) * detail());
      const wspan = min(w * .48, unit * 1.74), depthSpan = unit * .82;
      const yaw = .10 + .13 * sin(spin * .40) + pointerX * .07;
      const ca = cos(yaw), sa = sin(yaw), pitch = .46 + middle * .075;
      glow(cx, cy, wspan * .94, .12 + pulse * .08, 0, unit * .33);
      for (let j = 0; j <= rows; j++) {
        const v = 2 * j / rows - 1, planeZ = v * depthSpan;
        ctx.beginPath();
        for (let i = 0; i <= columns; i++) {
          const u = 2 * i / columns - 1, planeX = u * wspan;
          const x = planeX * ca - planeZ * sa, z = planeX * sa + planeZ * ca;
          const r = sqrt((planeX / wspan) ** 2 + v * v);
          const note = sampleBand(bands, cap(abs(u) * .74 + abs(v) * .26));
          const ripple = cos(r * 14 - travel * 2.3);
          const wave = ripple * (.061 + subEnergy * .072 + note * .052);
          const secondary = sin(planeX / unit * 5 + v * 3 - flow * 1.8) * (.018 + middle * .040);
          const y = unit * (wave + secondary), p = 1 / (1 - z / (unit * 5.2));
          const crest = .5 + .5 * ripple;
          const grain = pixel * p * (.66 + .55 * crest + note * .28 + treble * .21);
          const sx = cx + x * p, sy = cy + (z * pitch - y) * p;
          speck(sx, sy, grain);
          if (crest > .91 && i % 13 === 0 && j % 3 === 0) glow(sx, sy, grain * 4.5, .17 + pulse * .17 + treble * .10, 2);
        }
        fill(.43 + (v + 1) * .25, j % 4 === 1 ? light : ink);
      }
    }

    function rain() {
      // Calm luminous rainfall in three depth layers. Unlike meteor showers,
      // droplets descend nearly vertically and dissolve in a shallow mist.
      const count = floor((lite ? 64 : 129) * detail());
      const drift = (pointerX * .045 + .026 * sin(spin * .73) + middle * .018) * w;
      for (let layer = 0; layer < 3; layer++) {
        ctx.beginPath();
        for (let i = layer; i < count; i += 3) {
          const p = .56 + layer * .23 + seeds[i + 250] * .12;
          const note = sampleBand(bands, i / count);
          const u = fract(seeds[i + 470] + travel * (.115 + .13 * seeds[i + 100]));
          const fade = min(1, u * 9, (1 - u) * 7);
          if (fade < .05) continue;
          const x = w * (.065 + seeds[i] * .89) + drift * u;
          const y = h * (-.06 + 1.12 * u);
          const height = unit * p * (.072 + seeds[i + 160] * .095 + bass * .035 + note * .036);
          const grain = pixel * p * (1.24 + note * .32 + treble * .28) * sqrt(fade);
          const trail = lite ? 5 : 8;
          for (let j = 0; j <= trail; j++) {
            const v = j / trail;
            speck(x - drift * .04 * v, y - height * v, grain * (.25 + (1 - v) * .75));
            if (j === 0 && layer === 2 && i % 3 === 0) speck(x + grain * .8, y - grain, grain * .46);
          }
          if (i % 7 === 0) glow(x, y, grain * (4.4 + treble * 1.8), .37 * fade + pulse * .10, 2);
        }
        fill(.39 + layer * .29, layer === 2 ? light : ink);
      }
      // Tiny mist motes scatter along the bottom, disappearing smoothly.
      ctx.beginPath();
      const sprays = floor((lite ? 34 : 76) * detail());
      for (let i = 0; i < sprays; i++) {
        const u = fract(seeds[i + 650] + travel * .17);
        const fade = min(1, u * 5, (1 - u) * 4);
        const x = w * (.06 + .88 * seeds[i + 340]) + sin(i) * unit * .11 * u;
        const y = h * .90 - sin(PI * u) * unit * (.07 + pulse * .035);
        speck(x, y, pixel * (.65 + treble * .26) * sqrt(fade));
      }
      fill(.39 + treble * .20, light);
    }

    const scenes = {tide: surf, horizon: lotus, orbit: jellyfish,
      'black-hole': dandelion, mosaic: labyrinth, supernova: meteors, constellation: kaleidoscope,
      neural: liquidMetal, nebula: sphere, ribbon: silk, 'pulse-grid': pulseGrid, rain};
    function paint(staticFrame = false) {
      if (!w || !h || document.hidden) return;
      const start = performance.now();
      // Apply performance-mode changes in both directions without waiting for a resize.
      if (lite !== (mobile || document.documentElement.matches('.render-lite'))) bufferDirty = true;
      if (bufferDirty) sizeBuffer();
      ctx.clearRect(0, 0, w, h);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.globalCompositeOperation = 'source-over';
      glow(cx, cy, w * .67, .10 + flash * .12, 0, h * .65);
      dust();
      scenes[mode]();
      ctx.globalAlpha = 1;
      if (staticFrame || activity === 'idle') return;
      // Canvas can queue rasterisation asynchronously. Late RAF delivery detects
      // a GPU/compositor bottleneck even when JavaScript stays under budget.
      const cost = performance.now() - start;
      if (cost > (lite ? 8 : 5) || dt > .021) {
        expensive = min(5, expensive + (dt > .030 ? 2 : 1));
        cheap = 0;
      } else {
        expensive = max(0, expensive - .4);
        cheap = cost < 3.5 && dt < .018 ? cheap + 1 : 0;
      }
      if (expensive >= 5 && quality > .56) {
        quality = max(.56, quality - .12);
        bufferDirty = true;
        expensive = 0;
      } else if (cheap >= 360 && quality < 1) {
        quality = min(1, quality + .08);
        bufferDirty = true;
        cheap = 0;
      }
    }

    // Logarithmic display bins and four measured bands in Hz, independent
    // of the Web Audio context's sample rate or analyser resolution.
    function binMap(n, rate, size) {
      if (n === lastLength && rate === lastRate && size === lastFFT) return;
      lastLength = n;
      lastRate = rate;
      lastFFT = size;
      const hz = rate / size;
      let offset = 0;
      for (let g = 0; g < groups.length; g++) {
        const [low, high, count] = groups[g];
        const from = min(n, max(1, Math.ceil(low / hz)));
        const to = min(n, Math.ceil(high / hz));
        ranges[g * 2] = from;
        ranges[g * 2 + 1] = max(from, to);
        for (let i = 0; i < count; i++, offset++) {
          const f0 = low * (high / low) ** (i / count);
          const f1 = low * (high / low) ** ((i + 1) / count);
          const start = max(from, min(to - 1, Math.ceil(f0 / hz)));
          starts[offset] = start;
          ends[offset] = min(to, max(start + 1, Math.ceil(f1 / hz)));
        }
      }
    }
    function sample(data, from, to) {
      if (to <= from) return 0;
      let peak = 0, sq = 0;
      for (let i = from; i < to; i++) {
        const value = levels[data[i]] || 0;
        peak = max(peak, value);
        sq += value * value;
      }
      return .45 * peak + .55 * sqrt(sq / (to - from));
    }
    // Convexity avoided: the soft knee is monotonic, continuous and zero at silence.
    function spectralKnee(value) { return .80 * value + .20 * sqrt(value); }
    function clearImpulses() {
      armed = true;
      bands.fill(0);
      bass = subEnergy = kickEnergy = middle = treble = pulse = velocity = flash = impulse = cooldown = baseline = kickBaseline = 0;
      sensitivity = 1;
    }
    function advance(ts, state) {
      if (last === null || ts - last > 450 || ts < last) {
        clearImpulses();
        last = ts - 16.67;
      }
      activity = state;
      // The app's explicit visualizer switch owns animation. Do not silently
      // slow an enabled visualizer just because Windows reduced-motion is set.
      // Pointer parallax and palette transition still respect that preference.
      movement = 1;
      dt = cap((ts - last) * .001, .001, .055);
      last = ts;
      pointerX += (targetX - pointerX) * (1 - exp(-dt * 8));
      pointerY += (targetY - pointerY) * (1 - exp(-dt * 8));
    }
    function drive(sub, kick, mid, high) {
      const attack = 1 - exp(-dt * 19), release = 1 - exp(-dt * 4.8);
      const low = .44 * sub + .56 * kick;
      // Explicit per-second slew limits keep both geometry and brightness smooth
      // even when a track jumps from silence to a fully saturated FFT frame.
      bass = slew(bass, low, attack, release, 2.7, 2.1, dt);
      subEnergy = slew(subEnergy, sub, attack, release, 2.5, 2.0, dt);
      kickEnergy = slew(kickEnergy, kick, 1 - exp(-dt * 25), 1 - exp(-dt * 6.3), 3.7, 2.5, dt);
      middle = slew(middle, mid, attack, release, 3.1, 2.2, dt);
      treble = slew(treble, high, attack, release, 3.6, 2.6, dt);
      baseline += (low - baseline) * (1 - exp(-dt * 3.7));
      kickBaseline += (kick - kickBaseline) * (1 - exp(-dt * 4.7));
      // A relative onset gate lets soft kicks fire but ignores stationary bass.
      const subTransient = cap((low - baseline - .025 - baseline * .10) * 3.1);
      const kickTransient = cap((kick - kickBaseline - .032 - kickBaseline * .12) * 3.25);
      const transient = max(subTransient, kickTransient);
      const hit = transient * .52;
      if (transient < .075) armed = true;
      cooldown -= dt;
      impulse *= exp(-dt * 5.3);
      if (armed && transient > .18 && cooldown <= 0) {
        armed = false;
        cooldown = .20;
        velocity = min(2, velocity + hit * 4.3);
        impulse = max(impulse, hit);
      }
      flash = slew(flash, impulse, 1 - exp(-dt * 18), 1 - exp(-dt * 5.8), 2.4, 1.8, dt);
      // Substeps keep the damped spring stable through drops in frame rate.
      for (let left = dt; left > 0; left -= .008) {
        const step = min(left, .008);
        velocity = cap(velocity + ((hit - pulse) * 150 - velocity * 26) * step, -1.65, 1.85);
        pulse = cap(pulse + velocity * step);
      }
      for (let i = 0; i < bands.length; i++) {
        bands[i] = slew(bands[i], targets[i], attack, release, 3.4, 2.5, dt);
      }
      const speed = movement * dt * (activity === 'idle' || activity === 'ambient-stalled' ? .26 : 1);
      t += speed * (.69 + .24 * subEnergy + .32 * middle);
      spin += speed * (.29 + .43 * middle + .09 * kickEnergy);
      flow += speed * (.68 + .36 * bass + .20 * pulse);
      // Keep meteor motion lively at baseline but avoid abrupt beat-driven bursts.
      travel += speed * (.83 + .48 * bass + .32 * kickEnergy + .52 * pulse + .14 * treble);
      // Native streams can remain "playing" while their media clock is frozen.
      // Continue applying release every frame, but paint idle-speed motion at 30Hz.
      // A resumed stream or performance-mode change is painted without delay.
      if (activity === 'ambient-stalled') {
        if (last - lastStalledPaint < 32 && !bufferDirty &&
            lite === (mobile || document.documentElement.matches('.render-lite'))) return;
        lastStalledPaint = last;
      } else lastStalledPaint = -Infinity;
      paint();
    }
    function idle(ts = performance.now()) {
      if (document.hidden) return;
      advance(ts, 'idle');
      targets.fill(0);
      drive(0, 0, 0, 0);
    }
    function render(ts, data, sampleRate = 48000, fftSize = data?.length * 2) {
      if (document.hidden || !data?.length) return;
      if (!Number.isFinite(sampleRate) || sampleRate <= 0) sampleRate = 48000;
      if (!Number.isFinite(fftSize) || fftSize <= 0) fftSize = data.length * 2;
      advance(ts, 'active');
      binMap(data.length, sampleRate, fftSize);
      const sub = sample(data, ranges[0], ranges[1]), kick = sample(data, ranges[2], ranges[3]);
      const mid = sample(data, ranges[4], ranges[5]), high = sample(data, ranges[6], ranges[7]);
      let energy = max(sub, kick, mid, high);
      for (let i = 0; i < bands.length; i++) {
        targets[i] = sample(data, starts[i], ends[i]);
        energy = max(energy, targets[i]);
      }
      // Bounded slow upward gain and fast downward recovery. A soft knee boosts
      // weak real bins, but an empty FFT remains exactly zero and loud music keeps
      // its dynamic range. No procedural energy is mixed into measured audio.
      const desired = energy > 0 ? cap(.82 / (.21 + energy), 1, 2.6) : 1;
      sensitivity += (desired - sensitivity) * (1 - exp(-dt * (desired < sensitivity ? 19 : 6.8)));
      const gain = min(sensitivity, max(1, .96 / max(.001, spectralKnee(energy))));
      for (let i = 0; i < targets.length; i++) targets[i] = cap(spectralKnee(targets[i]) * gain);
      drive(cap(spectralKnee(sub) * gain), cap(spectralKnee(kick) * gain),
        cap(spectralKnee(mid) * gain), cap(spectralKnee(high) * gain));
    }

    // Visual-only 4/4 accompaniment when CORS prevents spectrum analysis.
    // The media clock anchors accents and seeks. Buffering returns to idle.
    let clock = null, clockAt = 0;
    function ambient(seconds, ts = performance.now(), rate = 1, advancing = true) {
      if (document.hidden || !Number.isFinite(seconds)) return;
      if (!advancing) return idle(ts);
      if (activity !== 'ambient' && activity !== 'ambient-stalled') clock = null;
      advance(ts, 'ambient');
      if (clock !== seconds) {
        if (clock !== null && (seconds < clock || abs(seconds - clock) > .5)) clearImpulses();
        clock = seconds;
        clockAt = ts;
      } else if (ts - clockAt > max(650, 400 / max(.25, rate))) {
        // A stalled native stream may still report readyState >= 3. Never
        // keep replaying the same simulated kick while its media clock freezes.
        activity = 'ambient-stalled';
        targets.fill(0);
        drive(0, 0, 0, 0);
        return;
      }
      const position = max(0, clock + cap((ts - clockAt) * .001, 0, .12) * rate);
      const beat = position * (116 / 60);
      const bar = floor(beat / 4), phase = fract(beat);
      const accent = floor(beat) % 4;
      const strength = accent === 0 ? 1 : accent === 2 ? .89 : .62;
      const shuffle = bar % 4 === 3 ? exp(-fract(beat * 2) * 9) * .41 : 0;
      const kick = cap(strength * exp(-phase * 9.3) + shuffle);
      const sub = .12 + strength * .76 * exp(-phase * 4.3);
      const snare = accent % 2 ? exp(-phase * 12) : 0;
      const hats = exp(-fract(beat * 2) * 8) * (phase > .49 ? .81 : .38);
      const mid = .24 + .42 * snare + .11 * sin(beat * .94);
      const high = .1 + .68 * hats + .18 * snare;
      const harmonicPhase = beat * .68, harmonicOffset = sin(beat * .23);
      for (let i = 0; i < targets.length; i++) {
        const band = i < 4 ? sub : i < 9 ? kick : i < 24 ? mid : high;
        const harmonic = .5 + .5 * cos(i * .83 + harmonicPhase + harmonicOffset);
        targets[i] = cap(band * (.45 + harmonic * .55 + seeds[i + bar % 8] * .28));
      }
      drive(sub, kick, mid, high);
    }
    function reset(nextMode) {
      if (mode !== nextMode) {
        quality = 1;
        expensive = cheap = 0;
        bufferDirty = true;
      }
      mode = Object.hasOwn(scenes, nextMode) ? nextMode : 'tide';
      clock = last = null;
      lastStalledPaint = -Infinity;
      activity = 'idle';
      t = spin = flow = travel = targetX = targetY = pointerX = pointerY = 0;
      clearImpulses();
      palette(true);
    }
    return {reset, render, ambient, idle, setPalette};
  };
})();
