import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/player-visuals.js', import.meta.url), 'utf8');
const modeNames = {tide: 'Прибой', horizon: 'Лотос', orbit: 'Медуза', 'black-hole': 'Одуванчик', mosaic: 'Лабиринт', supernova: 'Метеоры', constellation: 'Калейдоскоп', neural: 'Жидкий металл', nebula: 'Сфера', ribbon: 'Шёлк', 'pulse-grid': 'Импульс', rain: 'Дождь'};
const coloredThemes = new Set(['dynamic','plum-nocturne','copper-hour','forest-rain','abyssal-tide','ember-rose','soft-mocha','blue-hour','custom']);
const scenes = Object.keys(modeNames);

function surface({width = 1280, height = 720, lite = false, reduced = false, wave = false, pale = false, theme = pale ? 'frosted-alabaster' : 'midnight-glass', accent = '255 24 182', accent2 = '25 215 160', bg = '18 18 18'} = {}) {
  const events = {};
  let resize;
  const stats = {clears: 0, paths: 0, points: 0, draws: 0, colors: [], sum: 0, framePaths: 0, sceneDigest: 0, lines: 0, strokes: 0, ellipses: 0};
  const geometry = (...values) => {
    for (const n of values) {
      if (!Number.isFinite(n)) assert.fail('Non-finite canvas coordinate');
      stats.sum += n;
      // Omit shared backdrop and dust (the first path) from the scene fingerprint.
      if (stats.framePaths > 1) stats.sceneDigest = (Math.imul(stats.sceneDigest, 16777619) ^ Math.round(n * 1024)) >>> 0;
    }
  };
  const assertGray = color => {
    if (typeof color !== 'string') return;
    const values = color[0] === '#' ? color.slice(1).match(/.{2}/g)?.map(v => parseInt(v, 16)) : color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    assert.ok(values?.length >= 3 && values.every(v => Number.isFinite(v) && v >= 0 && v <= 255), `invalid renderer color: ${color}`);
    if (!coloredThemes.has(document.documentElement.dataset.theme)) {
      assert.ok(values[0] === values[1] && values[1] === values[2], `chromatic renderer color in neutral theme: ${color}`);
    }
  };
  const gradient = () => ({addColorStop(position, color) {
    assert.ok(position >= 0 && position <= 1 && !color.includes('NaN'));
    assertGray(color);
    stats.colors.push(color);
  }});
  const ctx = {
    createLinearGradient: gradient, createRadialGradient: gradient,
    setTransform: geometry, rect: geometry, fillRect: geometry,
    ellipse(...args) { stats.ellipses++; geometry(...args); },
    moveTo: geometry, lineTo(...args) { stats.lines++; geometry(...args); },
    fill() {}, stroke() { stats.strokes++; }, closePath() {},
    beginPath() { stats.paths++; stats.framePaths++; },
    arc(x, y, radius) {
      if (radius < 0) assert.fail('Negative radius');
      stats.points++;
      geometry(x, y, radius);
    },
    drawImage(sprite, ...args) {
      stats.draws++;
      // The visible nucleus is now a point-cloud. Track its small circular halo.
      if (sprite.width === 64 && args[2] > 80 && args[2] < 400 && Math.abs(args[2] - args[3]) < .1 &&
        Math.abs(args[0] + args[2] / 2 - width / 2) < 1 && Math.abs(args[1] + args[3] / 2 - height / 2) < 1) stats.coreDiameter = args[2];
      geometry(...args);
    },
    clearRect() { stats.clears++; stats.framePaths = 0; stats.sceneDigest = 0; },
    set globalAlpha(v) { if (!(v >= 0 && v <= 1)) assert.fail('Invalid alpha'); },
    set fillStyle(v) { assertGray(v); },
    set shadowBlur(v) { assert.fail('Glow must be precomputed'); }
  };
  const canvas = {id: wave ? 'waveCanvas' : 'visualizerCanvas', getContext: () => ctx};
  const document = {
    renderLite: lite, accent, accent2, bg,
    documentElement: {dataset: {theme}, matches: selector => document.renderLite && selector.includes('.render-lite')},
    createElement: () => ({getContext: () => ({...ctx, clearRect() {}})}),
    addEventListener(name, callback) { events[name] = callback; }
  };
  const window = {devicePixelRatio: 3, matchMedia: () => ({matches: reduced})};
  runInNewContext(source, {
    document, window, performance: {now: () => 10},
    getComputedStyle: () => ({getPropertyValue: key => wave && key === '--viz-focus-y' ? '.59' : key === '--bg2-rgb' ? document.bg : key === '--accent-rgb' ? document.accent : key === '--accent2-rgb' ? document.accent2 : ''}),
    ResizeObserver: class {
      constructor(fn) { resize = (width, height) => fn([{contentRect: {width, height}}]); }
      observe() {}
    }
  });
  const scene = window.createInterplayVisualizer(canvas);
  resize(width, height);
  return {scene, document, stats, canvas, resize, events};
}

test('all scenes paint finite geometry at desktop, tablet and phone sizes', () => {
  for (const options of [{width: 1440, height: 680}, {width: 768, height: 1024, wave: true, reduced: true},
    {width: 360, height: 740, lite: true}, {width: 800, height: 360, lite: true, wave: true},
    {width: 350, height: 180, lite: true}, {width: 330, height: 220, lite: true, wave: true}]) {
    const {scene, stats, canvas} = surface(options);
    assert.ok(canvas.width <= 2 * options.width && canvas.height <= 2 * options.height);
    const signatures = new Set();
    for (const mode of scenes) {
      scene.reset(mode);
      const {sum, clears, draws} = stats;
      scene.idle(0);
      scene.render(8.33, new Uint8Array(1024).fill(220), 48000, 2048);
      scene.render(16.66, new Uint8Array(256), 44100, 512);
      scene.ambient(0, 25);
      scene.ambient(4.3, 33.33, 1.2);
      scene.ambient(2.7, 42, 1, false);
      assert.equal(stats.clears - clears, 6);
      assert.ok(stats.draws > draws);
      signatures.add(Math.round(stats.sum - sum));
    }
    assert.equal(signatures.size, scenes.length);
    // Only independent points and baked soft glows are allowed: no line-mesh or solid bars.
    assert.equal(stats.lines, 0);
    assert.equal(stats.strokes, 0);
    assert.equal(stats.ellipses, 0);
  }
});

for (const mode of scenes) {
  test(`${modeNames[mode]} (${mode}) responds independently to quiet, sub, kick, mid, treble and upper treble`, () => {
    const responses = [[0, 0], [1, 3], [3, 7], [12, 68], [100, 420], [700, 850]].map(([lo, hi]) => {
      const {scene, stats} = surface();
      scene.reset(mode);
      const data = new Uint8Array(1024);
      data.fill(255, lo, hi);
      for (let i = 0; i < 10; i++) scene.render(i * (1000 / 60), data, 48000, 2048);
      return stats.sceneDigest;
    });
    assert.equal(new Set(responses).size, responses.length, `${mode} must produce six distinct scene geometries (dust excluded)`);
  });
  test(`${modeNames[mode]} reacts to weak measured frequency bands, but gates sub-floor silence`, () => {
    const responses = [[0, 0, 0], [0, 1024, 6], [1, 7, 18], [12, 68, 18], [100, 420, 18]].map(([lo, hi, value]) => {
      const {scene, stats} = surface();
      scene.reset(mode);
      const data = new Uint8Array(1024);
      data.fill(value, lo, hi);
      for (let i = 0; i < 12; i++) scene.render(i * (1000 / 60), data, 48000, 2048);
      return stats.sceneDigest;
    });
    assert.equal(responses[0], responses[1], 'FFT floor has no invented motion');
    assert.equal(new Set([responses[0], ...responses.slice(2)]).size, 4, 'weak low/mid/high response must remain independent');
  });
}

test('hidden and zero-sized canvases do no rendering, then resume on visibility', () => {
  const {scene, document, stats, resize, events} = surface();
  resize(0, 0);
  const start = stats.clears;
  scene.idle(100);
  document.hidden = true;
  resize(420, 890);
  scene.setPalette([[5, 72, 152], [251, 17, 81], [90, 245, 50]]);
  scene.reset('supernova');
  scene.render(150, new Uint8Array(1024).fill(255));
  scene.ambient(1, 200);
  scene.idle(250);
  assert.equal(stats.clears, start);
  stats.colors.length = 0;
  document.hidden = false;
  events.visibilitychange();
  assert.ok(stats.clears > start);
  const [left, , highlight, right] = stats.colors;
  assert.equal(new Set([left, highlight, right]).size, 3);
  scene.setPalette([100, 120, 210]);
  scene.setPalette(null);
  scene.setPalette([[NaN, 0, 0]]);
});

test('theme palette follows shared theme tokens and ignores direct cover inputs and audio', () => {
  function tones(options, cover) {
    const {scene, stats} = surface(options);
    scene.setPalette(cover);
    stats.colors.length = 0;
    scene.reset('orbit');
    const parse = color => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    return [parse(stats.colors[0]), parse(stats.colors[3]), parse(stats.colors[2])];
  }
  const coverA = [[55, 33, 99], [70, 47, 125]], coverB = [[18, 170, 215], [245, 120, 23]];
  const dark = tones({}, coverA);
  assert.deepEqual(tones({}, coverB), dark, 'dark is monochrome regardless of cover and colored CSS accents');
  const white = tones({pale: true}, coverB);
  assert.notDeepEqual(white, dark);
  assert.ok(dark[2][0] > 230 && white[2][0] < 50, 'dark/white full player has suitable neutral contrast');
  assert.deepEqual(tones({pale: true, wave: true}, coverB), white, 'Wave now follows the same white theme contrast as fullscreen');
  const dynamicBlue={theme:'dynamic',bg:'15 35 65',accent:'35 145 240',accent2:'65 182 225'};
  const dyn=tones(dynamicBlue,coverA);
  assert.notDeepEqual(dyn,dark,'Dynamic follows artwork-derived theme tokens');
  assert.ok(dyn[0][2]>dyn[0][0]+60,'Dynamic blue palette retains blue');
  assert.deepEqual(tones({...dynamicBlue,wave:true},coverB),dyn,'Wave and fullscreen share the Dynamic palette');
  assert.deepEqual(tones(dynamicBlue,coverB),dyn,'Direct palette input does not bypass shared theme tokens');
  assert.notDeepEqual(tones({...dynamicBlue,accent:'235 70 40',accent2:'220 95 50'},coverB),dyn,'A changed dynamic theme palette updates visualizer colors');
  assert.deepEqual(tones({theme: 'unknown-legacy-theme'}, coverB), dark);

  const forest = {theme: 'forest-rain', accent: '40 170 95', accent2: '105 230 160'};
  const green = tones(forest, coverA);
  assert.ok(green[0][1] > green[0][0] + 35 && green[1][1] > green[1][2] + 25, 'fixed Green theme keeps its actual chromatic hue');
  assert.deepEqual(tones(forest, coverB), green, 'static-theme hue is invariant across covers');
  assert.deepEqual(tones({...forest, wave:true}, coverB), green, 'same static theme palette on Wave and fullscreen');
  const customLight = tones({theme: 'custom', bg: '240 242 245', accent:'145 80 218', accent2:'130 100 200'}, coverA);
  assert.ok(customLight[2][0] < 80 && customLight[2][2] > customLight[2][1], 'light custom theme uses darkened user-selected hue');
  assert.deepEqual(tones({theme: 'custom', bg: '240 242 245', accent:'145 80 218', accent2:'130 100 200', wave:true}, coverB), customLight, 'same light custom theme contrast on both surfaces');

  const {scene, document, events, stats} = surface(forest);
  stats.colors.length = 0;
  const fft = new Uint8Array(1024).fill(170);
  for (let i = 0; i < 80; i++) {
    scene.setPalette(i % 2 ? coverA : coverB);
    scene.render(i * (1000 / 60), fft);
  }
  assert.equal(stats.colors.length, 0, 'neither audio nor cover art rebakes fixed palette');
  document.documentElement.dataset.theme = 'dynamic';
  events['interplay-palette']();
  assert.ok(stats.colors.length > 0, 'explicit theme change updates immediately');
  stats.colors.length = 0;
  document.accent = '10 240 60'; document.accent2 = '240 230 20'; document.bg = '242 242 242';
  events['interplay-palette']();
  assert.ok(stats.colors.length > 0, 'changed Dynamic theme tokens update palette once');
  stats.colors.length=0;
  events['interplay-palette']();
  assert.equal(stats.colors.length,0,'unchanged Dynamic palette is not rebaked');
  document.documentElement.dataset.theme = 'custom';
  events['interplay-palette']();
  assert.ok(stats.colors.length > 0);
  stats.colors.length = 0;
  document.accent = '120 170 220';
  events['interplay-palette']();
  assert.ok(stats.colors.length > 0, 'an explicit custom theme accent change is reflected');
});

test('measured bass gently expands the dandelion seed head, treble and silence remain distinct', () => {
  function response(lo, hi) {
    const {scene, stats} = surface();
    scene.reset('black-hole');
    const fft = new Uint8Array(1024);
    fft.fill(255, lo, hi);
    scene.render(0, fft, 48000, 2048);
    scene.render(16.67, fft, 48000, 2048);
    return stats;
  }
  const bass = response(1, 7), high = response(155, 450), quiet = response(0, 0);
  assert.ok(bass.coreDiameter > high.coreDiameter + 1 && bass.coreDiameter > quiet.coreDiameter + 1);
  assert.notEqual(high.sceneDigest, quiet.sceneDigest);
});

test('weak, ordinary and loud bass preserve distinct visible seed head glow and fade on silence', () => {
  function response(byte) {
    const {scene, stats} = surface();
    scene.reset('black-hole');
    const fft = new Uint8Array(1024);
    fft.fill(byte, 1, 7);
    for (let i = 0; i < 30; i++) scene.render(i * (1000 / 60), fft, 48000, 2048);
    const active = stats.coreDiameter;
    fft.fill(0);
    for (let i = 30; i < 150; i++) scene.render(i * (1000 / 60), fft, 48000, 2048);
    return {active, released: stats.coreDiameter};
  }
  const silence = response(0), weak = response(18), normal = response(96), loud = response(240);
  assert.ok(weak.active > silence.active + 2, 'weak measured tone visibly grows the core');
  assert.ok(normal.active > weak.active + 3 && loud.active > normal.active + 3, 'gain must preserve intensity differences');
  for (const result of [weak, normal, loud]) assert.ok(Math.abs(result.released - silence.released) < .12, 'silence releases all energy');
});

test('a sudden saturated kick cannot make the seed head jump abruptly between frames', () => {
  const {scene, stats} = surface();
  scene.reset('black-hole');
  const fft = new Uint8Array(1024);
  scene.render(0, fft, 48000, 2048);
  const resting = stats.coreDiameter;
  let prior = resting, maxJump = 0;
  fft.fill(255, 1, 7);
  for (let i = 1; i <= 50; i++) {
    scene.render(i * (1000 / 60), fft, 48000, 2048);
    maxJump = Math.max(maxJump, Math.abs(stats.coreDiameter - prior));
    prior = stats.coreDiameter;
  }
  assert.ok(prior > resting + 8, 'sustained bass still causes a visible expansion');
  fft.fill(0);
  for (let i = 51; i <= 160; i++) {
    scene.render(i * (1000 / 60), fft, 48000, 2048);
    maxJump = Math.max(maxJump, Math.abs(stats.coreDiameter - prior));
    prior = stats.coreDiameter;
  }
  assert.ok(maxJump < 3.8, `per-frame diameter jump must be gentle; observed ${maxJump}`);
  assert.ok(Math.abs(prior - resting) < .15, 'release settles to resting size');
});

test('enabled visualizer motion stays lively with OS reduced-motion preference', () => {
  function run(reduced) {
    const {scene, stats} = surface({reduced});
    scene.reset('horizon');
    const data = new Uint8Array(1024).fill(150);
    scene.render(0, data, 48000, 2048);
    const initial = stats.sceneDigest;
    for (let i = 1; i < 12; i++) scene.render(i * (1000 / 60), data, 48000, 2048);
    assert.notEqual(stats.sceneDigest, initial, 'lotus actually moves');
    return stats.sceneDigest;
  }
  assert.equal(run(true), run(false));
});

test('CORS visual beat follows media position and stops when stalled', () => {
  function response(time, playing) {
    const {scene, stats} = surface();
    scene.reset('supernova');
    scene.ambient(time, 100, 1, playing);
    return stats.sceneDigest;
  }
  assert.notEqual(response(0, true), response(.41, true));
  assert.equal(response(0, false), response(.41, false));
});

test('a frozen native media clock releases procedural energy until it advances again', () => {
  const {scene, stats} = surface();
  scene.reset('black-hole');
  scene.idle(0);
  const silentDiameter = stats.coreDiameter;
  for (let i = 1; i <= 156; i++) scene.ambient(0, i * (1000 / 60));
  assert.ok(Math.abs(stats.coreDiameter - silentDiameter) < .05, 'frozen fallback must decay to a quiet core');
  scene.ambient(4 * 60 / 116, 2620);
  assert.ok(stats.coreDiameter > silentDiameter + .1, 'a moving media clock wakes the simulated rhythm');
});

test('performance mode reconfigures the canvas immediately in both directions', () => {
  const {scene, document, canvas} = surface({width: 1440, height: 720});
  const normalWidth = canvas.width;
  document.renderLite = true;
  scene.idle(100);
  assert.ok(canvas.width < normalWidth);
  document.renderLite = false;
  scene.idle(200);
  assert.equal(canvas.width, normalWidth);
});

test('slow frames lower the pixel budget without changing the CSS coordinate space', () => {
  const {scene, canvas, stats} = surface({width: 1440, height: 720});
  const initial = canvas.width;
  const fft = new Uint8Array(1024);
  scene.reset('black-hole');
  for (let i = 0; i < 13; i++) scene.render(i * 35, fft);
  assert.ok(canvas.width < initial);
  assert.ok(Math.abs(canvas.width / canvas.height - 2) < .01);
  const count = stats.clears;
  scene.reset('orbit');
  assert.equal(canvas.width, initial);
  assert.equal(stats.clears, count + 1);
});

test('stalled media clock limits raster work while measured audio resumes every frame', () => {
  const {scene, stats} = surface();
  scene.reset('nebula');
  // Simulate 120Hz native callback with a stuck media clock.
  for (let i = 0; i <= 100; i++) scene.ambient(0, i * 1000 / 120);
  const start = stats.clears;
  for (let i = 101; i <= 220; i++) scene.ambient(0, i * 1000 / 120);
  assert.ok(stats.clears - start >= 29 && stats.clears - start <= 31, 'stalled draws should match idle cadence');
  const stalled = stats.clears;
  scene.ambient(1 / 120, 221 * 1000 / 120);
  assert.equal(stats.clears, stalled + 1, 'clock movement wakes the render immediately');
  const fft = new Uint8Array(1024).fill(170, 1, 200);
  const active = stats.clears;
  for (let i = 222; i <= 241; i++) scene.render(i * 1000 / 120, fft);
  assert.equal(stats.clears - active, 20, 'real FFT is never throttled');
});

test('all six removed scene IDs fall back to surf without losing the live canvas', () => {
  function digest(mode) {
    const {scene, stats} = surface();
    scene.reset(mode);
    const fft = new Uint8Array(1024).fill(170, 1, 200);
    for (let i = 0; i < 10; i++) scene.render(i * (1000 / 60), fft);
    return stats.sceneDigest;
  }
  const fallback = digest('tide');
  for (const removed of ['spectrum','hourglass','flock','cube','spiral-stairs','eclipse','unknown']) {
    assert.equal(digest(removed), fallback, 'removed mode must render the default surf');
  }
});
