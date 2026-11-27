/* ============================================================================
   SKY COURIER — RING RUNNER
   A tiny mail plane threads a mountain canyon: fly through golden rings,
   grab stars and fuel, dodge storms, birds and balloons. Fuel runs out,
   the engine quits. Rings build a combo. How far can you deliver?
   100% self-contained: no network, no assets, canvas + WebAudio only.
   ========================================================================== */

'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = 1280, H = 720;

// ---------------------------------------------------------------------------
// Query params (demo / screenshot helpers, harmless in normal play)
//   ?auto=1   autopilot flies by itself (attract mode)
//   ?crash=1  autopilot off, plane drops (game-over screen demo)
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const AUTO = params.get('auto') === '1';
const CRASH_DEMO = params.get('crash') === '1';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const STATE = { TITLE: 0, PLAYING: 1, PAUSED: 2, OVER: 3 };
let state = STATE.TITLE;
let stateTimer = 0;          // time in current state
let time = 0;                // global clock
let last = performance.now();

const G = {
  distance: 0,              // metres flown
  pxTravel: 0,              // px scrolled (spawn timing)
  score: 0,
  best: 0,
  speed: 260,               // px/s base scroll speed
  baseSpeed: 260,
  rings: 0,
  stars: 0,
  combo: 0,
  comboTimer: 0,
  health: 3,
  maxHealth: 3,
  fuel: 100,
  invincible: 0,
  shake: 0,
  flash: 0,
  boost: false,
  muted: false,
  overReason: '',
};

try { G.best = parseInt(localStorage.getItem('skycourier_best') || '0', 10) || 0; }
catch (e) { G.best = 0; }

// Plane
const plane = {
  x: 300, y: 360, vx: 0, vy: 0,
  r: 22, tilt: 0, trail: 0, dead: false,
};

// Input
const keys = {};
let mouse = { x: -1, y: -1, active: false };

// ---------------------------------------------------------------------------
// Audio (all synthesized with WebAudio — works fully offline)
// ---------------------------------------------------------------------------
let AC = null, master = null, engineOsc = null, engineOsc2 = null, engineGain = null;

function initAudio() {
  if (AC) return;
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    master = AC.createGain();
    master.gain.value = G.muted ? 0 : 0.9;
    master.connect(AC.destination);
    // engine hum: two detuned saws through a lowpass
    engineOsc = AC.createOscillator();
    engineOsc.type = 'sawtooth';
    engineOsc.frequency.value = 68;
    engineOsc2 = AC.createOscillator();
    engineOsc2.type = 'sawtooth';
    engineOsc2.frequency.value = 102;
    const lp = AC.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 320;
    engineGain = AC.createGain();
    engineGain.gain.value = 0;
    engineOsc.connect(lp); engineOsc2.connect(lp);
    lp.connect(engineGain); engineGain.connect(master);
    engineOsc.start(); engineOsc2.start();
  } catch (e) { AC = null; }
}

function blip(freq, dur, type, vol, when) {
  if (!AC || G.muted) return;
  const t = AC.currentTime + (when || 0);
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type || 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(vol || 0.18, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

function sfx(name) {
  if (!AC || G.muted) return;
  if (name === 'ring')   { blip(660, 0.12, 'sine', 0.22); blip(990, 0.22, 'sine', 0.2, 0.07); }
  if (name === 'star')   { blip(880, 0.09, 'triangle', 0.16); blip(1320, 0.12, 'triangle', 0.12, 0.05); }
  if (name === 'fuel')   { blip(330, 0.12, 'sine', 0.2); blip(495, 0.18, 'sine', 0.18, 0.08); }
  if (name === 'hurt')   { blip(140, 0.3, 'square', 0.2); blip(90, 0.35, 'sawtooth', 0.18, 0.05); }
  if (name === 'crash')  { blip(70, 0.6, 'sawtooth', 0.3); blip(45, 0.8, 'square', 0.22, 0.1); }
  if (name === 'click')  { blip(520, 0.06, 'square', 0.1); }
}

function updateEngineSound() {
  if (!AC || !engineGain) return;
  const on = state === STATE.PLAYING && G.fuel > 0;
  const target = on ? (G.boost ? 0.075 : 0.05) : 0;
  engineGain.gain.setTargetAtTime(target, AC.currentTime, 0.1);
  const f = 62 + (G.speed - G.baseSpeed) * 0.12 + (G.boost ? 26 : 0);
  engineOsc.frequency.setTargetAtTime(f, AC.currentTime, 0.1);
  engineOsc2.frequency.setTargetAtTime(f * 1.5, AC.currentTime, 0.1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function rand(a, b) { return a + Math.random() * (b - a); }
function randi(a, b) { return Math.floor(rand(a, b + 1)); }
function dist2(ax, ay, bx, by) { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }

// ---------------------------------------------------------------------------
// Terrain — canyon walls as scrolling sample strips
// ---------------------------------------------------------------------------
const STEP = 16;                    // px between terrain samples
const terrain = { ceil: [], floor: [], gapC: 360, phase: 0 };
let scrollAcc = 0;                  // fractional px not yet scrolled
let terrainGenX = 0;                // world-x (px) of the next sample to generate

function gapCenterAt(x) {
  // smooth wandering canyon centre (sum of sines = no sudden jumps)
  return 360
    + Math.sin(x * 0.0011) * 130
    + Math.sin(x * 0.0027 + 1.7) * 70
    + Math.sin(x * 0.00053 + 4.2) * 60;
}
function gapHalfAt(dist) {
  // gap slowly tightens as you fly further: 215 -> 155
  return Math.max(155, 215 - dist * 0.004);
}

function terrainInit() {
  terrain.ceil.length = 0; terrain.floor.length = 0;
  scrollAcc = 0;
  terrainGenX = W + STEP * 2;
  for (let x = 0; x <= W + STEP * 2; x += STEP) {
    const c = gapCenterAt(x), h = gapHalfAt(0);
    terrain.ceil.push(c - h);
    terrain.floor.push(c + h);
  }
}

function terrainScroll(dx) {
  scrollAcc += dx;
  const n = Math.floor(scrollAcc / STEP);
  if (n <= 0) return;
  scrollAcc -= n * STEP;
  terrain.ceil.splice(0, n); terrain.floor.splice(0, n);
  for (let i = 0; i < n; i++) {
    const x = terrainGenX + i * STEP;
    const c = gapCenterAt(x), h = gapHalfAt(G.distance);
    terrain.ceil.push(c - h);
    terrain.floor.push(c + h);
  }
  terrainGenX += n * STEP;
}

function terrainYAt(arr, px) {
  const i = clamp(Math.floor(px / STEP), 0, arr.length - 2);
  const t = (px - i * STEP) / STEP;
  return lerp(arr[i], arr[i + 1], t);
}

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------
const rings = [];     // {x, y, r, passed}
const stars = [];     // {x, y, got, spin}
const fuels = [];     // {x, y, got}
const clouds = [];    // {x, y, r, vx, flash}
const birds = [];     // {x, y, vx, flap, dir}
const balloons = [];  // {x, y, r, vy}
const particles = []; // {x, y, vx, vy, life, max, color, size}
const puffs = [];     // background clouds {x, y, s, speed, alpha}

let spawnX = 0;       // distance marker for the next spawn batch

function spawnBatch() {
  const x = W + 80;
  const roll = Math.random();
  const diff = clamp(G.distance / 9000, 0, 1); // 0..1 difficulty
  // gap at the right edge: keep pickups inside the canyon
  const top = terrainYAt(terrain.ceil, W - 20);
  const bot = terrainYAt(terrain.floor, W - 20);
  const mid = (top + bot) / 2;
  const half = Math.max(40, (bot - top) / 2 - 50);
  // always a ring roughly every 700-1100 px of distance
  if (roll < 0.55) {
    const y = clamp(mid + rand(-half, half), 120, H - 120);
    rings.push({ x, y, r: rand(42, 54), passed: false });
  } else if (roll < 0.8) {
    // star arc
    const y0 = clamp(mid + rand(-half, half), 100, H - 140);
    for (let i = 0; i < 4; i++)
      stars.push({ x: x + i * 46, y: y0 + Math.sin(i * 1.2) * 34, got: false, spin: rand(0, 6) });
  } else if (roll < 0.9) {
    fuels.push({ x, y: clamp(mid + rand(-half, half), 110, H - 110), got: false });
  }
  // hazards, denser as difficulty rises
  const hazardRoll = Math.random();
  if (hazardRoll < 0.25 + diff * 0.45) {
    const hy = clamp(mid + rand(-half - 30, half + 30), 90, H - 90);
    const kind = Math.random();
    if (kind < 0.45) clouds.push({ x, y: hy, r: rand(38, 52), vx: rand(-30, 10), flash: rand(0, 3) });
    else if (kind < 0.8) birds.push({ x, y: hy, vx: rand(-90, -40), flap: rand(0, 6), dir: 1 });
    else balloons.push({ x, y: hy, r: rand(34, 44), vy: rand(-14, 14) });
  }
}

function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, Math.PI * 2), s = rand(speed * 0.3, speed);
    particles.push({
      x, y,
      vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: rand(0.4, 1.1), max: 1.1,
      color, size: rand(2, 6),
    });
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  keys[e.key.toLowerCase()] = true;
  if (e.key === 'Enter' || e.key === ' ') startOrRestart();
  if (e.key.toLowerCase() === 'p' && state === STATE.PLAYING) state = STATE.PAUSED;
  else if (e.key.toLowerCase() === 'p' && state === STATE.PAUSED) state = STATE.PLAYING;
  if (e.key.toLowerCase() === 'm') { G.muted = !G.muted; if (master) master.gain.value = G.muted ? 0 : 0.9; }
});

window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * (W / r.width);
  mouse.y = (e.clientY - r.top) * (H / r.height);
  mouse.active = true;
});

canvas.addEventListener('click', () => {
  initAudio();
  if (state === STATE.TITLE || state === STATE.OVER) startOrRestart();
});

function startOrRestart() {
  if (state === STATE.TITLE || state === STATE.OVER) {
    initAudio();
    if (AC && AC.state === 'suspended') AC.resume();
    sfx('click');
    resetGame();
    state = STATE.PLAYING;
    stateTimer = 0;
  }
}

function resetGame() {
  G.distance = 0; G.pxTravel = 0; G.score = 0; G.rings = 0; G.stars = 0;
  G.combo = 0; G.comboTimer = 0; G.health = G.maxHealth; G.fuel = 100;
  G.speed = G.baseSpeed; G.invincible = 0; G.shake = 0; G.flash = 0;
  G.boost = false; G.overReason = '';
  plane.x = 300; plane.y = 360; plane.vx = 0; plane.vy = 0; plane.tilt = 0; plane.dead = false;
  rings.length = 0; stars.length = 0; fuels.length = 0;
  clouds.length = 0; birds.length = 0; balloons.length = 0; particles.length = 0;
  spawnX = 500;
  terrainInit();
  // a few starter puffs
  puffs.length = 0;
  for (let i = 0; i < 14; i++)
    puffs.push({ x: rand(0, W), y: rand(40, 300), s: rand(24, 70), speed: rand(8, 26), alpha: rand(0.25, 0.6) });
}

// ---------------------------------------------------------------------------
// Sky palette — the day slowly cycles as you fly: dawn -> noon -> sunset
// ---------------------------------------------------------------------------
function skyColors(dist) {
  const cycle = 26000;                       // metres per full day cycle
  const t = ((dist % cycle) / cycle);
  const stops = [
    [0.00, ['#7ec0ee', '#cfe9f7', '#fff3c4']],   // morning
    [0.28, ['#4aa3df', '#a8d8f0', '#ffffff']],   // noon
    [0.55, ['#f7a35c', '#f9c784', '#fff0c2']],   // golden hour
    [0.75, ['#7b5ea7', '#e07856', '#ffd9a0']],   // sunset
    [0.92, ['#2c2a5e', '#57418a', '#c9a0dc']],   // dusk
    [1.00, ['#7ec0ee', '#cfe9f7', '#fff3c4']],   // back to morning
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i], [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const k = (t - t0) / (t1 - t0);
      return c0.map((c, j) => mixHex(c, c1[j], k));
    }
  }
  return stops[0][1];
}
function mixHex(a, b, k) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const r = Math.round(lerp((pa >> 16) & 255, (pb >> 16) & 255, k));
  const g = Math.round(lerp((pa >> 8) & 255, (pb >> 8) & 255, k));
  const bl = Math.round(lerp(pa & 255, pb & 255, k));
  return `rgb(${r},${g},${bl})`;
}

// ---------------------------------------------------------------------------
// Damage / game over
// ---------------------------------------------------------------------------
function hurt(reason) {
  if (G.invincible > 0 || plane.dead) return;
  G.health--;
  G.combo = 0; G.comboTimer = 0;
  G.invincible = 1.6;
  G.shake = 14;
  G.flash = 0.45;
  sfx('hurt');
  burst(plane.x, plane.y, '#ff5544', 18, 260);
  if (G.health <= 0) crash(reason || 'Wrecked in the canyon');
}

function crash(reason) {
  if (plane.dead) return;
  plane.dead = true;
  G.overReason = reason;
  sfx('crash');
  burst(plane.x, plane.y, '#ff8844', 40, 420);
  burst(plane.x, plane.y, '#555555', 24, 200);
  G.shake = 22;
  setTimeout(() => {
    if (G.score > G.best) {
      G.best = Math.floor(G.score);
      try { localStorage.setItem('skycourier_best', String(G.best)); } catch (e) {}
    }
    state = STATE.OVER; stateTimer = 0;
  }, 1100);
}

// ---------------------------------------------------------------------------
// Autopilot (attract mode ?auto=1 and crash demo ?crash=1)
// ---------------------------------------------------------------------------
function autopilot(dt) {
  // pick the nearest ring ahead, else nearest star, else canyon centre
  const aheadX = clamp(plane.x + 220, 0, W - 10);
  let ty = (terrainYAt(terrain.ceil, aheadX) + terrainYAt(terrain.floor, aheadX)) / 2;
  let best = null;
  for (const r of rings) if (!r.passed && r.x > plane.x && (best === null || r.x < best.x)) best = r;
  if (best) ty = best.y;
  else {
    let bs = null;
    for (const s of stars) if (!s.got && s.x > plane.x && (bs === null || s.x < bs.x)) bs = s;
    if (bs) ty = bs.y;
  }
  // dodge the nearest hazard close in front (only when it is imminent)
  for (const c of [...clouds, ...birds]) {
    if (c.x > plane.x && c.x - plane.x < 190 && Math.abs(c.y - plane.y) < 100) {
      ty = c.y > plane.y ? plane.y - 160 : plane.y + 160;
    }
  }
  // PD steering: accelerate toward the target, damped so it settles
  const err = ty - plane.y;
  plane.vy += clamp(err * 10 - plane.vy * 4, -2400, 2400) * dt;
  plane.vy = clamp(plane.vy, -420, 420);
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------
function update(dt) {
  time += dt;
  stateTimer += dt;
  if (G.invincible > 0) G.invincible -= dt;
  if (G.shake > 0) G.shake = Math.max(0, G.shake - dt * 30);
  if (G.flash > 0) G.flash = Math.max(0, G.flash - dt * 1.6);
  if (G.comboTimer > 0) { G.comboTimer -= dt; if (G.comboTimer <= 0) G.combo = 0; }

  // difficulty: speed grows with distance
  const diff = clamp(G.distance / 12000, 0, 1);
  G.speed = G.baseSpeed + diff * 150 + (G.boost ? 130 : 0);
  const dx = G.speed * dt;
  G.distance += dx * 0.06;             // ~ metres
  G.pxTravel += dx;
  G.score += dx * 0.06;

  // --- plane control ---
  if (plane.dead) {
    plane.vy += 620 * dt;              // wreck falls
  } else if (CRASH_DEMO) {
    plane.vy += 500 * dt;              // engine dead, nose drops
  } else if (AUTO) {
    autopilot(dt);
  } else {
    const up = keys['arrowup'] || keys['w'];
    const down = keys['arrowdown'] || keys['s'];
    const left = keys['arrowleft'] || keys['a'];
    const right = keys['arrowright'] || keys['d'];
    const ACC = 2600;
    if (up) plane.vy -= ACC * dt;
    if (down) plane.vy += ACC * dt;
    if (!up && !down) plane.vy *= Math.pow(0.0015, dt);   // damping
    if (mouse.active && !up && !down) {
      plane.vy += clamp((mouse.y - plane.y) * 9 - plane.vy, -1400 * dt * 60, 1400 * dt * 60) * dt * 6;
    }
    plane.vy = clamp(plane.vy, -430, 430);
    if (left) plane.x -= 130 * dt;
    if (right) plane.x += 130 * dt;
    plane.x = clamp(plane.x, 170, 460);
  }
  G.boost = !!(keys[' '] || keys['shift']);
  plane.y += plane.vy * dt;
  plane.tilt = lerp(plane.tilt, clamp(plane.vy / 430, -1, 1) * 0.42, 1 - Math.pow(0.001, dt));

  // --- fuel ---
  G.fuel -= dt * (G.boost ? 7.5 : 3.0);
  if (G.fuel <= 0) {
    G.fuel = 0;
    plane.vy += 260 * dt;              // engine out: glide down
    if (!plane.dead && Math.random() < dt * 0.4) { /* sputter */ }
  }

  // --- terrain scroll & collision ---
  terrainScroll(dx);
  const ceilY = terrainYAt(terrain.ceil, plane.x);
  const floorY = terrainYAt(terrain.floor, plane.x);
  if (!plane.dead) {
    if (plane.y - plane.r < ceilY + 6) { plane.y = ceilY + 6 + plane.r; plane.vy = Math.abs(plane.vy) * 0.4 + 60; hurt('Clipped the cliff face'); }
    if (plane.y + plane.r > floorY - 6) { plane.y = floorY - 6 - plane.r; plane.vy = -Math.abs(plane.vy) * 0.4 - 60; hurt('Grazed the canyon floor'); }
  }
  if (plane.y < -40 || plane.y > H + 60) crash('Lost in the clouds');

  // --- spawns ---
  if (G.pxTravel > spawnX) { spawnBatch(); spawnX += rand(620, 1050); }

  // --- entities ---
  for (const r of rings) {
    r.x -= dx;
    if (!r.passed && r.x < plane.x - 10) {
      r.passed = true;
      if (dist2(r.x, r.y, plane.x, plane.y) < (r.r + 14) * (r.r + 14)) {
        G.combo++; G.comboTimer = 4;
        const pts = 100 * G.combo;
        G.score += pts; G.rings++;
        sfx('ring');
        burst(r.x, r.y, '#ffd94a', 16, 200);
      } else { G.combo = 0; }
    }
  }
  for (const s of stars) {
    s.x -= dx; s.spin += dt * 3;
    if (!s.got && dist2(s.x, s.y, plane.x, plane.y) < (plane.r + 16) * (plane.r + 16)) {
      s.got = true; G.score += 25; G.stars++; sfx('star');
      burst(s.x, s.y, '#ffe27a', 10, 150);
    }
  }
  for (const f of fuels) {
    f.x -= dx;
    if (!f.got && dist2(f.x, f.y, plane.x, plane.y) < (plane.r + 22) * (plane.r + 22)) {
      f.got = true; G.fuel = Math.min(100, G.fuel + 38); sfx('fuel');
      burst(f.x, f.y, '#7dff8a', 12, 160);
    }
  }
  for (const c of clouds) {
    c.x -= dx - c.vx * dt; c.flash -= dt;
    if (c.flash <= 0) c.flash = rand(1.5, 4);
    if (!plane.dead && G.invincible <= 0 && dist2(c.x, c.y, plane.x, plane.y) < (c.r + plane.r - 8) * (c.r + plane.r - 8))
      hurt('Flew into a storm cell');
  }
  for (const b of birds) {
    b.x -= dx - b.vx * dt; b.y += Math.sin(time * 6 + b.flap) * 24 * dt; b.flap += dt * 8;
    if (!plane.dead && G.invincible <= 0 && dist2(b.x, b.y, plane.x, plane.y) < (plane.r + 12) * (plane.r + 12))
      hurt('Mid-air collision with a bird');
  }
  for (const bl of balloons) {
    bl.x -= dx * 0.55; bl.y += bl.vy * dt;
    if (!plane.dead && G.invincible <= 0 && dist2(bl.x, bl.y, plane.x, plane.y) < (bl.r + plane.r - 10) * (bl.r + plane.r - 10))
      hurt('Bounced off a balloon');
  }

  // cleanup off-screen
  for (const arr of [rings, stars, fuels, clouds, birds, balloons])
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i].x < -120) arr.splice(i, 1);

  // particles
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 60 * dt; p.life -= dt;
    if (p.life <= 0) particles.splice(i, 1);
  }
  // engine trail
  plane.trail -= dt;
  if (plane.trail <= 0 && !plane.dead && G.fuel > 0) {
    plane.trail = 0.03;
    particles.push({
      x: plane.x - 34, y: plane.y + 6 + rand(-3, 3),
      vx: -G.speed * 0.4, vy: rand(-8, 8),
      life: 0.5, max: 0.5, color: 'rgba(255,255,255,0.55)', size: rand(2, 4),
    });
  }
  // background puffs drift
  for (const p of puffs) {
    p.x -= (G.speed * 0.12 + p.speed) * dt;
    if (p.x < -90) { p.x = W + 90; p.y = rand(40, 300); }
  }
  updateEngineSound();
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
function drawSky() {
  const [top, mid, sun] = skyColors(G.distance);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, top); g.addColorStop(0.6, mid); g.addColorStop(1, sun);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // sun / moon
  const sx = W - 180, sy = 110;
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = '#fff6cf';
  ctx.beginPath(); ctx.arc(sx, sy, 44, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 0.25;
  ctx.beginPath(); ctx.arc(sx, sy, 66, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  // distant mountain silhouettes (parallax)
  ctx.fillStyle = 'rgba(90,110,150,0.35)';
  for (let i = 0; i < 3; i++) {
    const off = (G.distance * 0.35 + i * 420) % (W + 500) - 250;
    ctx.beginPath();
    ctx.moveTo(off, H);
    ctx.lineTo(off + 180, H - 260);
    ctx.lineTo(off + 360, H);
    ctx.closePath(); ctx.fill();
  }
  // drifting puffs
  for (const p of puffs) {
    ctx.globalAlpha = p.alpha;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, p.s, p.s * 0.42, 0, 0, Math.PI * 2);
    ctx.ellipse(p.x + p.s * 0.5, p.y + 6, p.s * 0.6, p.s * 0.36, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawTerrain() {
  // canyon walls with rock texture bands
  ctx.fillStyle = '#6b4a35';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let i = 0; i < terrain.ceil.length; i++) ctx.lineTo(i * STEP, terrain.ceil[i]);
  ctx.lineTo(W, 0); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#5d3f2d';
  ctx.beginPath();
  ctx.moveTo(0, H);
  for (let i = 0; i < terrain.floor.length; i++) ctx.lineTo(i * STEP, terrain.floor[i]);
  ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
  // snow / grass edge highlight + strata lines
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3;
  ctx.beginPath();
  for (let i = 0; i < terrain.ceil.length; i++) i === 0 ? ctx.moveTo(0, terrain.ceil[0]) : ctx.lineTo(i * STEP, terrain.ceil[i]);
  ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < terrain.floor.length; i++) i === 0 ? ctx.moveTo(0, terrain.floor[0]) : ctx.lineTo(i * STEP, terrain.floor[i]);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.18)'; ctx.lineWidth = 2;
  for (const off of [26, 54]) {
    ctx.beginPath();
    for (let i = 0; i < terrain.ceil.length; i++) i === 0 ? ctx.moveTo(0, terrain.ceil[0] - off) : ctx.lineTo(i * STEP, terrain.ceil[i] - off);
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < terrain.floor.length; i++) i === 0 ? ctx.moveTo(0, terrain.floor[0] + off) : ctx.lineTo(i * STEP, terrain.floor[i] + off);
    ctx.stroke();
  }
  // little pines on the floor edge, scrolling with the world
  ctx.fillStyle = '#2f6b3a';
  for (let i = 0; i < 16; i++) {
    const px = (((i * 97 - G.pxTravel) % (W + 100)) + W + 100) % (W + 100) - 50;
    const y = terrainYAt(terrain.floor, px);
    ctx.beginPath();
    ctx.moveTo(px, y - 2); ctx.lineTo(px - 9, y + 16); ctx.lineTo(px + 9, y + 16);
    ctx.closePath(); ctx.fill();
  }
}

function drawRing(r) {
  ctx.save();
  ctx.translate(r.x, r.y);
  const pulse = 1 + Math.sin(time * 4) * 0.05;
  ctx.scale(pulse, pulse);
  ctx.lineWidth = 9;
  ctx.strokeStyle = '#c8951a';
  ctx.beginPath(); ctx.arc(0, 0, r.r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#ffd94a';
  ctx.beginPath(); ctx.arc(0, 0, r.r, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#fff3b0';
  ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawStarShape(x, y, r, rot) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = rot + (i * Math.PI) / 5 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.45;
    i === 0 ? ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr)
            : ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
}

function drawEntities() {
  for (const r of rings) drawRing(r);
  for (const s of stars) {
    if (s.got) continue;
    ctx.save();
    ctx.translate(s.x, s.y); ctx.rotate(Math.sin(s.spin) * 0.25);
    drawStarShape(0, 0, 15, 0);
    ctx.fillStyle = '#ffe27a'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#d9a400'; ctx.stroke();
    ctx.restore();
  }
  for (const f of fuels) {
    if (f.got) continue;
    ctx.save(); ctx.translate(f.x, f.y);
    ctx.fillStyle = '#2fae4e';
    ctx.fillRect(-13, -16, 26, 32);
    ctx.fillStyle = '#57d977';
    ctx.fillRect(-13, -16, 26, 10);
    ctx.fillStyle = '#1d7a34';
    ctx.fillRect(-5, -22, 10, 7);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 15px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('F', 0, 4);
    ctx.restore();
  }
  for (const c of clouds) {
    const lightning = c.flash > 2.7;
    ctx.save(); ctx.translate(c.x, c.y);
    ctx.fillStyle = lightning ? '#5a5470' : '#3d3a52';
    ctx.beginPath();
    ctx.arc(-20, 6, 22, 0, Math.PI * 2);
    ctx.arc(0, -6, 28, 0, Math.PI * 2);
    ctx.arc(22, 8, 20, 0, Math.PI * 2);
    ctx.fill();
    if (lightning) {
      ctx.strokeStyle = '#ffe95c'; ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, 14); ctx.lineTo(-6, 30); ctx.lineTo(2, 30); ctx.lineTo(-4, 46);
      ctx.stroke();
    }
    ctx.restore();
  }
  for (const b of birds) {
    ctx.save(); ctx.translate(b.x, b.y);
    const flap = Math.sin(b.flap) * 10;
    ctx.strokeStyle = '#222'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-14, -flap); ctx.quadraticCurveTo(-6, 0, 0, 0);
    ctx.quadraticCurveTo(6, 0, 14, -flap);
    ctx.stroke();
    ctx.fillStyle = '#222';
    ctx.beginPath(); ctx.arc(10, -2, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  for (const bl of balloons) {
    ctx.save(); ctx.translate(bl.x, bl.y);
    ctx.fillStyle = '#e05252';
    ctx.beginPath(); ctx.ellipse(0, -6, bl.r * 0.7, bl.r, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f2d16b';
    ctx.beginPath(); ctx.ellipse(0, -6, bl.r * 0.35, bl.r, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#7a3a3a'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-12, bl.r * 0.6); ctx.lineTo(-8, bl.r + 12); ctx.moveTo(12, bl.r * 0.6); ctx.lineTo(8, bl.r + 12); ctx.stroke();
    ctx.fillStyle = '#8a5a2a'; ctx.fillRect(-10, bl.r + 10, 20, 12);
    ctx.restore();
  }
  // particles
  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawPlane() {
  if (plane.dead) return;
  ctx.save();
  ctx.translate(plane.x, plane.y);
  ctx.rotate(plane.tilt);
  if (G.invincible > 0 && Math.floor(time * 14) % 2 === 0) ctx.globalAlpha = 0.35;
  // tail
  ctx.fillStyle = '#c0392b';
  ctx.beginPath(); ctx.moveTo(-30, -2); ctx.lineTo(-42, -16); ctx.lineTo(-36, 0); ctx.closePath(); ctx.fill();
  // fuselage
  ctx.fillStyle = '#e74c3c';
  ctx.beginPath(); ctx.ellipse(0, 0, 34, 11, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#f5b041';
  ctx.fillRect(-8, -9, 26, 5);
  // cockpit
  ctx.fillStyle = '#aed6f1';
  ctx.beginPath(); ctx.ellipse(14, -6, 10, 7, -0.2, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#7d3c98'; ctx.lineWidth = 1.5; ctx.stroke();
  // wing
  ctx.fillStyle = '#f39c12';
  ctx.beginPath(); ctx.moveTo(-4, 2); ctx.lineTo(-16, 26); ctx.lineTo(6, 22); ctx.lineTo(10, 2); ctx.closePath(); ctx.fill();
  // propeller
  const pa = time * 28;
  ctx.strokeStyle = 'rgba(40,40,40,0.75)'; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(36, -Math.sin(pa) * 16); ctx.lineTo(36, Math.sin(pa) * 16);
  ctx.moveTo(36 - Math.cos(pa) * 16, -Math.sin(pa) * 0); ctx.lineTo(36 + Math.cos(pa) * 16, 0);
  ctx.stroke();
  ctx.fillStyle = '#333';
  ctx.beginPath(); ctx.arc(36, 0, 4, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  // combo badge
  if (G.combo >= 2) {
    ctx.save();
    ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd94a';
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4;
    ctx.strokeText(`COMBO x${G.combo}`, plane.x, plane.y - 44);
    ctx.fillText(`COMBO x${G.combo}`, plane.x, plane.y - 44);
    ctx.restore();
  }
}

function drawHUD() {
  ctx.save();
  ctx.textBaseline = 'top';
  // score
  ctx.textAlign = 'left';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillText(`${Math.floor(G.score)}`, 22, 16);
  ctx.fillStyle = '#fff';
  ctx.fillText(`${Math.floor(G.score)}`, 20, 14);
  ctx.font = '16px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillText(`DIST ${Math.floor(G.distance)} m   RINGS ${G.rings}   STARS ${G.stars}`, 20, 56);
  // hearts
  ctx.textAlign = 'right';
  for (let i = 0; i < G.maxHealth; i++) {
    const x = W - 30 - i * 36, y = 30;
    ctx.font = '26px sans-serif';
    ctx.fillText(i < G.health ? '❤' : '♡', x, y);
  }
  // fuel gauge
  const fw = 220, fh = 16, fx = W - 30 - fw, fy = 66;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fillRect(fx - 2, fy - 2, fw + 4, fh + 4);
  ctx.fillStyle = G.fuel < 25 ? '#ff5544' : '#57d977';
  ctx.fillRect(fx, fy, fw * (G.fuel / 100), fh);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'left';
  ctx.fillText('FUEL', fx, fy - 16);
  if (G.fuel < 25 && Math.floor(time * 2) % 2 === 0) {
    ctx.fillStyle = '#ff5544';
    ctx.font = 'bold 18px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('LOW FUEL — GRAB A CANISTER!', W / 2, 92);
  }
  if (G.boost) {
    ctx.fillStyle = '#ffd94a';
    ctx.font = 'bold 16px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('BOOST', W / 2, 120);
  }
  ctx.restore();
}

function drawCentered(lines, y0, gap) {
  ctx.textAlign = 'center';
  lines.forEach((l, i) => {
    ctx.font = l.font;
    if (l.stroke) { ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.strokeText(l.text, W / 2, y0 + i * gap); }
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, W / 2, y0 + i * gap);
  });
}

function drawTitle() {
  ctx.save();
  ctx.fillStyle = 'rgba(10,16,40,0.45)';
  ctx.fillRect(0, 0, W, H);
  drawCentered([
    { text: 'SKY COURIER', font: 'bold 84px sans-serif', color: '#ffd94a', stroke: true },
    { text: 'R I N G   R U N N E R', font: 'bold 30px sans-serif', color: '#fff' },
    { text: 'Thread the canyon. Thread the rings. Mind the fuel.', font: '22px sans-serif', color: '#e8f1ff' },
    { text: 'Arrows / WASD or mouse to fly  ·  Space to boost  ·  P pause  ·  M mute', font: '18px sans-serif', color: '#c8d8ee' },
    { text: 'Rings +100 × combo  ·  Stars +25  ·  Fuel canisters keep the engine alive', font: '18px sans-serif', color: '#ffe9a8' },
    { text: stateTimer > 0.4 ? '— PRESS ENTER OR CLICK TO FLY —' : '', font: 'bold 24px sans-serif', color: '#fff' },
  ], 150, 62);
  if (G.best > 0) {
    ctx.font = 'bold 20px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#ffd94a';
    ctx.fillText(`BEST SCORE: ${G.best}`, W / 2, 560);
  }
  ctx.restore();
}

function drawPaused() {
  ctx.save();
  ctx.fillStyle = 'rgba(10,16,40,0.55)';
  ctx.fillRect(0, 0, W, H);
  drawCentered([
    { text: 'PAUSED', font: 'bold 64px sans-serif', color: '#fff', stroke: true },
    { text: 'Press P to keep flying', font: '20px sans-serif', color: '#c8d8ee' },
  ], 300, 70);
  ctx.restore();
}

function drawGameOver() {
  ctx.save();
  ctx.fillStyle = 'rgba(20,8,8,0.55)';
  ctx.fillRect(0, 0, W, H);
  drawCentered([
    { text: 'DELIVERY FAILED', font: 'bold 64px sans-serif', color: '#ff6b5e', stroke: true },
    { text: G.overReason || 'Wrecked in the canyon', font: '24px sans-serif', color: '#ffd9d0' },
    { text: `SCORE ${Math.floor(G.score)}    DISTANCE ${Math.floor(G.distance)} m`, font: 'bold 28px sans-serif', color: '#fff' },
    { text: `Rings ${G.rings}   ·   Stars ${G.stars}   ·   Best ${Math.max(G.best, Math.floor(G.score))}`, font: '20px sans-serif', color: '#ffe9a8' },
    { text: stateTimer > 0.5 ? '— PRESS ENTER TO FLY AGAIN —' : '', font: 'bold 22px sans-serif', color: '#fff' },
  ], 210, 64);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;

  if (state === STATE.PLAYING) update(dt);
  else if (state === STATE.TITLE) { time += dt; stateTimer += dt; }
  else if (state === STATE.OVER) { stateTimer += dt; time += dt; updateParticlesOnly(dt); }

  ctx.save();
  if (G.shake > 0) ctx.translate(rand(-G.shake, G.shake) * 0.5, rand(-G.shake, G.shake) * 0.5);
  drawSky();
  drawTerrain();
  drawEntities();
  drawPlane();
  ctx.restore();

  if (state === STATE.PLAYING || state === STATE.PAUSED) drawHUD();
  if (state === STATE.TITLE) drawTitle();
  if (state === STATE.PAUSED) drawPaused();
  if (state === STATE.OVER) drawGameOver();

  if (G.flash > 0) {
    ctx.fillStyle = `rgba(255,60,40,${G.flash * 0.5})`;
    ctx.fillRect(0, 0, W, H);
  }
  requestAnimationFrame(frame);
}

function updateParticlesOnly(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 60 * dt; p.life -= dt;
    if (p.life <= 0) particles.splice(i, 1);
  }
  if (G.shake > 0) G.shake = Math.max(0, G.shake - dt * 30);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
resetGame();
if (AUTO || CRASH_DEMO) {
  state = STATE.PLAYING;
  stateTimer = 0;
}
requestAnimationFrame(frame);
