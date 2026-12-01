/* Ember Isle — a tiny top-down survival game.
   Single file, no external assets, canvas-rendered.
   Test hooks: ?seed= for deterministic placement, window.__game for state. */
(function () {
  'use strict';

  // ---------------- Config ----------------
  var W = 960, H = 600;                 // viewport
  var WORLD_W = 1700, WORLD_H = 1300;   // island world
  var DAY_LENGTH = 72;                  // game-seconds per full day (46 day / 4 dusk / 18 night / 4 dawn)
  var DAY_END = 46, DUSK_END = 50, NIGHT_END = 68;
  var NIGHTS_TO_WIN = 3;
  var PLAYER_SPEED = 195;
  var GATHER_RANGE = 78, GATHER_TIME = 0.35;
  var WOLF_HP = 60, WOLF_SPEED = 132, WOLF_DMG = 8, WOLF_ATTACK_CD = 1.2;
  var CAMPFIRE_LIGHT = 175, CAMPFIRE_SAFE = 150;   // wolves will not enter this radius
  var REGEN_NEAR_FIRE = 1.6;            // hp/s near a lit campfire
  var HUNGER_DRAIN = 1.15;              // per game-second
  var STARVE_DMG = 3;                   // hp/s while hunger is 0
  var COSTS = {
    campfire: { wood: 5, stone: 3 },
    shelter:  { wood: 8, fibre: 4 },
    spikes:   { wood: 4 }
  };

  // ---------------- RNG (seeded) ----------------
  var params = new URLSearchParams(location.search);
  var seed = parseInt(params.get('seed') || String((Date.now() % 2147483647)), 10) || 12345;
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var rand = mulberry32(seed);

  // ---------------- DOM ----------------
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var lightCanvas = document.createElement('canvas');
  lightCanvas.width = W; lightCanvas.height = H;
  var lctx = lightCanvas.getContext('2d');
  var sunCanvas = document.getElementById('sunmoon');
  var sctx = sunCanvas.getContext('2d');
  var $ = function (id) { return document.getElementById(id); };

  // ---------------- State ----------------
  var state = 'menu';           // menu | playing | won | lost
  var timeScale = 1;            // test hook: speed up game time
  var dayTime = 6;              // game-seconds into the current day (starts morning)
  var day = 1;
  var nightsSurvived = 0;
  var elapsed = 0;              // total game-seconds played
  var keys = {};
  var mouse = { x: 0, y: 0, down: false };
  var cam = { x: 0, y: 0 };
  var floaters = [];            // floating "+1 Wood" texts
  var messages = [];
  var gather = { target: null, progress: 0, byClick: false };

  var player = {
    x: WORLD_W / 2, y: WORLD_H / 2, r: 16,
    hp: 100, hunger: 100, face: 1, moving: false,
    attackCd: 0, swing: 0, hurtFlash: 0
  };
  var inv = { wood: 0, stone: 0, berry: 0, fibre: 0 };
  var stats = { gathered: 0, built: 0, wolvesDrivenOff: 0, berriesEaten: 0, wolvesKilled: 0 };

  var trees = [], rocks = [], bushes = [], grasses = [], flowers = [];
  var wolves = [], buildings = [];

  function scatter(list, n, kind) {
    for (var i = 0; i < n; i++) {
      var x = 120 + rand() * (WORLD_W - 240);
      var y = 120 + rand() * (WORLD_H - 240);
      // keep spawn clearing free
      if (Math.hypot(x - player.x, y - player.y) < 150) { i--; continue; }
      list.push({ x: x, y: y, hits: 3, kind: kind, sway: rand() * Math.PI * 2 });
    }
  }
  scatter(trees, 46, 'tree');
  scatter(rocks, 26, 'rock');
  scatter(bushes, 24, 'bush');
  scatter(grasses, 40, 'grass');
  for (var f = 0; f < 60; f++) {
    flowers.push({ x: 90 + rand() * (WORLD_W - 180), y: 90 + rand() * (WORLD_H - 180), c: ['#ff8fb3', '#ffd76a', '#c9a7ff'][f % 3] });
  }

  // ---------------- Helpers ----------------
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.style.opacity = 1;
    clearTimeout(t._h); t._h = setTimeout(function () { t.style.opacity = 0; }, ms || 2200);
  }
  function addFloater(x, y, text, color) {
    floaters.push({ x: x, y: y, text: text, color: color || '#fff', life: 1.1 });
  }
  function hasBuilt(kind) { return buildings.some(function (b) { return b.kind === kind; }); }
  function timeOfDay() {
    if (dayTime < DAY_END) return 'day';
    if (dayTime < DUSK_END) return 'dusk';
    if (dayTime < NIGHT_END) return 'night';
    return 'dawn';
  }
  function todLabel() {
    var t = timeOfDay();
    if (t === 'day') return dayTime < 12 ? 'Morning ☀️' : (dayTime < 28 ? 'Midday ☀️' : 'Afternoon ☀️');
    if (t === 'dusk') return 'Dusk 🌇';
    if (t === 'night') return 'Night 🌙 — wolves are out!';
    return 'Dawn 🌅';
  }
  // darkness 0 (full day) .. 1 (deep night)
  function darkness() {
    var t = timeOfDay();
    if (t === 'day') return 0;
    if (t === 'dusk') return (dayTime - DAY_END) / (DUSK_END - DAY_END) * 0.85;
    if (t === 'night') return 0.85;
    return 0.85 * (1 - (dayTime - NIGHT_END) / (DAY_LENGTH - NIGHT_END));
  }

  // ---------------- Audio (tiny WebAudio synth, no assets) ----------------
  var audioCtx = null;
  function ensureAudio() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { audioCtx = null; }
    return audioCtx;
  }
  function blip(freq, dur, type, vol, slideTo) {
    var ac = ensureAudio(); if (!ac) return;
    try {
      var o = ac.createOscillator(), g = ac.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, ac.currentTime);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), ac.currentTime + dur);
      g.gain.setValueAtTime(vol || 0.15, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
      o.connect(g); g.connect(ac.destination);
      o.start(); o.stop(ac.currentTime + dur);
    } catch (e) { /* audio is cosmetic; never break the game */ }
  }
  function sfxGather() { blip(660, 0.12, 'sine', 0.15, 990); }
  function sfxGrowl() { blip(90, 0.4, 'sawtooth', 0.08, 55); }
  function sfxBite() { blip(160, 0.25, 'sawtooth', 0.18, 70); }
  function sfxWin() {
    [523, 659, 784, 1047].forEach(function (f, i) {
      setTimeout(function () { blip(f, 0.22, 'triangle', 0.18); }, i * 130);
    });
  }

  // ---------------- Input ----------------
  document.addEventListener('keydown', function (e) {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].indexOf(e.key) >= 0) e.preventDefault();
    keys[e.key.toLowerCase()] = true;
    if (state !== 'playing') return;
    if (e.key === ' ') tryAttack();
    if (e.key.toLowerCase() === 'q') eatBerry();
    if (e.key === '1') build('campfire');
    if (e.key === '2') build('shelter');
    if (e.key === '3') build('spikes');
  });
  document.addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });
  canvas.addEventListener('mousemove', function (e) {
    var r = canvas.getBoundingClientRect();
    mouse.x = (e.clientX - r.left) * (W / r.width);
    mouse.y = (e.clientY - r.top) * (H / r.height);
  });
  canvas.addEventListener('click', function (e) {
    if (state !== 'playing') return;
    var r = canvas.getBoundingClientRect();
    var mx = (e.clientX - r.left) * (W / r.width);
    var my = (e.clientY - r.top) * (H / r.height);
    var wx = mx + cam.x, wy = my + cam.y;
    // click a wolf nearby -> attack toward it
    var w = nearest(wolves, wx, wy, 130);
    if (w) { player.face = w.x >= player.x ? 1 : -1; tryAttack(); return; }
    // click a resource nearby -> gather it hands-free until depleted / out of range
    var res = nearestResource(wx, wy, 130);
    if (res) { gather.target = res; gather.progress = 0; gather.byClick = true; }
  });
  function bindBuild(id, kind) {
    $(id).addEventListener('click', function () { if (state === 'playing') build(kind); });
  }
  bindBuild('hbFire', 'campfire');
  bindBuild('hbShelter', 'shelter');
  bindBuild('hbSpikes', 'spikes');
  $('hbEat').addEventListener('click', function () { if (state === 'playing') eatBerry(); });
  $('startBtn').addEventListener('click', startGame);
  $('againBtn').addEventListener('click', function () { location.reload(); });

  // ---------------- Gathering ----------------
  function allResources() { return trees.concat(rocks, bushes, grasses); }
  function nearest(list, x, y, maxD) {
    var best = null, bd = maxD;
    for (var i = 0; i < list.length; i++) {
      var d = Math.hypot(list[i].x - x, list[i].y - y);
      if (d < bd) { bd = d; best = list[i]; }
    }
    return best;
  }
  function nearestResource(x, y, maxD) { return nearest(allResources(), x, y, maxD); }

  var YIELD = { tree: 'wood', rock: 'stone', bush: 'berry', grass: 'fibre' };
  var YIELD_LABEL = { wood: '🪵 Wood', stone: '🪨 Stone', berry: '🫐 Berries', fibre: '🌾 Fibre' };

  // (Holding E is handled by the hold-E branch in update(); a mouse click
  //  sets gather.target so the clicked resource is gathered hands-free.)
  function doGather(res) {
    var kind = YIELD[res.kind];
    var amount = res.kind === 'bush' ? 2 : 1;
    inv[kind] += amount;
    stats.gathered += amount;
    sfxGather();
    addFloater(res.x, res.y - 30, '+' + amount + ' ' + YIELD_LABEL[kind], '#ffe9a8');
    res.hits--;
    if (res.hits <= 0) {
      var list = { tree: trees, rock: rocks, bush: bushes, grass: grasses }[res.kind];
      var idx = list.indexOf(res);
      if (idx >= 0) list.splice(idx, 1);
      addFloater(res.x, res.y - 50, res.kind === 'tree' ? '🌲 felled!' : 'depleted', '#cfe3b8');
    }
    updateObjective();
  }

  // ---------------- Eating / building / attacking ----------------
  function eatBerry() {
    if (inv.berry <= 0) { toast('No berries! Pick some from bushes 🫐'); return; }
    inv.berry--;
    player.hunger = clamp(player.hunger + 30, 0, 100);
    player.hp = clamp(player.hp + 2, 0, 100);
    stats.berriesEaten++;
    addFloater(player.x, player.y - 30, '+30 hunger 🍇', '#ffb347');
    toast('Ate berries — hunger restored!');
    updateHUD();
  }
  function canAfford(kind) {
    var c = COSTS[kind];
    for (var k in c) if (inv[k] < c[k]) return false;
    return true;
  }
  function build(kind) {
    if (!canAfford(kind)) {
      var c = COSTS[kind];
      var need = Object.keys(c).map(function (k) { return c[k] + ' ' + k; }).join(' + ');
      toast('Need ' + need + ' to build that!');
      return;
    }
    var c2 = COSTS[kind];
    for (var k in c2) inv[k] -= c2[k];
    // place next to the player, but never stacked on another building:
    // try a ring of offsets and take the first free one
    var offsets = [[46, 30], [-70, 44], [30, -72], [-56, -62], [96, 62], [-96, -10], [10, 84], [84, -34]];
    var bx = player.x, by = player.y;
    for (var o = 0; o < offsets.length; o++) {
      var cx = clamp(player.x + offsets[o][0], 60, WORLD_W - 60);
      var cy = clamp(player.y + offsets[o][1], 60, WORLD_H - 60);
      var free = true;
      for (var bi = 0; bi < buildings.length; bi++) {
        if (Math.hypot(buildings[bi].x - cx, buildings[bi].y - cy) < 48) { free = false; break; }
      }
      if (free) { bx = cx; by = cy; break; }
    }
    buildings.push({ kind: kind, x: bx, y: by, hp: kind === 'spikes' ? 999 : 100 });
    stats.built++;
    addFloater(bx, by - 34, kind === 'campfire' ? '🔥 Campfire built!' : (kind === 'shelter' ? '⛺ Shelter built!' : '🗡️ Spikes set!'), '#ffd76a');
    toast(kind === 'campfire' ? 'Campfire lit — its light keeps wolves away at night 🔥'
      : kind === 'shelter' ? 'Shelter built — a place to survive the nights ⛺'
      : 'Spike trap set — wolves beware 🗡️');
    updateObjective();
    updateHUD();
  }
  function tryAttack() {
    if (player.attackCd > 0) return;
    player.attackCd = 0.45;
    player.swing = 0.22;
    var hit = false;
    for (var i = wolves.length - 1; i >= 0; i--) {
      var w = wolves[i];
      if (dist(w, player) < 85) {
        w.hp -= 30;
        w.x += (w.x - player.x) / dist(w, player) * 34;
        w.y += (w.y - player.y) / dist(w, player) * 34;
        addFloater(w.x, w.y - 26, '-30 💥', '#ff9d8a');
        hit = true;
        if (w.hp <= 0) {
          wolves.splice(i, 1);
          stats.wolvesKilled++;
          stats.wolvesDrivenOff++;
          addFloater(w.x, w.y - 40, '🐺 driven off!', '#7ee081');
          toast('Wolf driven off! 🐺💨');
        }
      }
    }
    if (!hit) addFloater(player.x + player.face * 30, player.y - 26, 'swish…', '#cfd8dc');
  }

  // ---------------- Wolves ----------------
  function spawnWolf() {
    var ang = rand() * Math.PI * 2;
    var d = 420 + rand() * 120;
    var x = clamp(player.x + Math.cos(ang) * d, 80, WORLD_W - 80);
    var y = clamp(player.y + Math.sin(ang) * d, 80, WORLD_H - 80);
    wolves.push({ x: x, y: y, hp: WOLF_HP, attackCd: 0, speed: WOLF_SPEED + rand() * 18, phase: rand() * 6 });
    sfxGrowl();
    addFloater(player.x, player.y - 44, '🐺 A wolf howls in the dark…', '#ff9d8a');
  }
  function updateWolves(dt) {
    var tod = timeOfDay();
    // spawn at nightfall, up to 3 alive
    if (tod === 'night' && wolves.length < 3 && Math.random() < dt * 0.55) spawnWolf();
    // dawn: remaining wolves flee and despawn
    if (tod === 'dawn') {
      for (var i = wolves.length - 1; i >= 0; i--) {
        wolves[i].x += (wolves[i].x - player.x) * dt * 0.6;
        wolves[i].y += (wolves[i].y - player.y) * dt * 0.6;
        if (dist(wolves[i], player) > 700) { wolves.splice(i, 1); stats.wolvesDrivenOff++; }
      }
      return;
    }
    for (var j = wolves.length - 1; j >= 0; j--) {
      var w = wolves[j];
      w.attackCd = Math.max(0, w.attackCd - dt);
      // keep away from campfire light
      var fireNear = null;
      for (var b = 0; b < buildings.length; b++) {
        if (buildings[b].kind === 'campfire' && dist(w, buildings[b]) < CAMPFIRE_SAFE) fireNear = buildings[b];
      }
      var dx, dy, d;
      if (fireNear) {
        dx = w.x - fireNear.x; dy = w.y - fireNear.y; d = Math.hypot(dx, dy) || 1;
        w.x += dx / d * w.speed * dt; w.y += dy / d * w.speed * dt;
        continue;
      }
      dx = player.x - w.x; dy = player.y - w.y; d = Math.hypot(dx, dy) || 1;
      // wolves far from the player run faster (~170): nights must feel tense, not a waiting game
      var sp = d > 200 ? w.speed * 1.3 : w.speed;
      if (d > 34) { w.x += dx / d * sp * dt; w.y += dy / d * sp * dt; }
      if (d < 40 && w.attackCd <= 0) {
        w.attackCd = WOLF_ATTACK_CD;
        player.hp = Math.max(0, player.hp - WOLF_DMG);
        sfxBite();
        player.hurtFlash = 0.35;
        addFloater(player.x, player.y - 30, '-' + WOLF_DMG + ' HP 🐺!', '#ff6b5e');
      }
      // spike traps damage wolves that step on them
      for (var s = 0; s < buildings.length; s++) {
        var sp = buildings[s];
        if (sp.kind === 'spikes' && dist(w, sp) < 34) {
          w.hp -= 20 * dt;
          if (w.hp <= 0) { wolves.splice(j, 1); stats.wolvesKilled++; stats.wolvesDrivenOff++; addFloater(w.x, w.y - 40, '🐺 caught on spikes!', '#7ee081'); }
        }
      }
    }
  }

  // ---------------- Objective ----------------
  function updateObjective() {
    var t;
    if (!hasBuilt('campfire')) t = 'Gather wood & stone, then build a <b>campfire</b> (press 1). Wood ' + inv.wood + '/5 · Stone ' + inv.stone + '/3';
    else if (!hasBuilt('shelter')) t = 'Campfire built! 🔥 Now gather wood & fibre and build a <b>shelter</b> (press 2). Wood ' + inv.wood + '/8 · Fibre ' + inv.fibre + '/4';
    else if (nightsSurvived < NIGHTS_TO_WIN) t = 'Campfire + shelter ready! 🏕️ Survive <b>' + NIGHTS_TO_WIN + ' nights</b> — nights survived: <b>' + nightsSurvived + '/' + NIGHTS_TO_WIN + '</b>. Eat berries, stay near fire!';
    else t = 'You did it! Hold on until dawn…';
    $('objText').innerHTML = t;
  }

  // ---------------- HUD ----------------
  function updateHUD() {
    $('hpFill').style.width = clamp(player.hp, 0, 100) + '%';
    $('hpNum').textContent = Math.ceil(player.hp);
    $('hungerFill').style.width = clamp(player.hunger, 0, 100) + '%';
    $('hungerNum').textContent = Math.ceil(player.hunger);
    $('dayLabel').textContent = 'Day ' + day;
    $('todLabel').textContent = todLabel();
    $('invWood').textContent = inv.wood;
    $('invStone').textContent = inv.stone;
    $('invBerry').textContent = inv.berry;
    $('invFibre').textContent = inv.fibre;
    $('hbFire').classList.toggle('disabled', !canAfford('campfire'));
    $('hbShelter').classList.toggle('disabled', !canAfford('shelter'));
    $('hbSpikes').classList.toggle('disabled', !canAfford('spikes'));
    $('hbEat').classList.toggle('disabled', inv.berry <= 0);
    drawSunMoon();
  }
  function drawSunMoon() {
    sctx.clearRect(0, 0, 120, 34);
    sctx.strokeStyle = 'rgba(243,234,211,.55)';
    sctx.lineWidth = 2;
    sctx.beginPath(); sctx.arc(60, 32, 26, Math.PI, 0); sctx.stroke();
    var frac = dayTime / DAY_LENGTH;
    var ang = Math.PI * (1 - frac);
    var x = 60 + Math.cos(ang) * 26, y = 32 - Math.sin(ang) * 26;
    var tod = timeOfDay();
    if (tod === 'night' || tod === 'dusk') {
      sctx.fillStyle = '#e8ecff';
      sctx.beginPath(); sctx.arc(x, y, 7, 0, Math.PI * 2); sctx.fill();
      sctx.fillStyle = 'rgba(232,236,255,.35)';
      sctx.beginPath(); sctx.arc(x + 3, y - 2, 5, 0, Math.PI * 2); sctx.fill();
    } else {
      sctx.fillStyle = '#ffd76a';
      sctx.beginPath(); sctx.arc(x, y, 8, 0, Math.PI * 2); sctx.fill();
      sctx.strokeStyle = '#ffd76a'; sctx.lineWidth = 2;
      for (var i = 0; i < 8; i++) {
        var a = i * Math.PI / 4;
        sctx.beginPath();
        sctx.moveTo(x + Math.cos(a) * 11, y + Math.sin(a) * 11);
        sctx.lineTo(x + Math.cos(a) * 14, y + Math.sin(a) * 14);
        sctx.stroke();
      }
    }
  }

  // ---------------- Update ----------------
  function update(dt) {
    dt *= timeScale;
    elapsed += dt;
    var prevTod = timeOfDay();
    dayTime += dt;
    if (dayTime >= DAY_LENGTH) {
      dayTime -= DAY_LENGTH;
      day++;
      if (prevTod === 'night' || prevTod === 'dawn') {
        // a night just ended: it only counts if campfire + shelter were already standing
        if (hasBuilt('campfire') && hasBuilt('shelter')) {
          nightsSurvived++;
          if (nightsSurvived >= NIGHTS_TO_WIN) { winGame(); return; }
          toast('🌅 Dawn of Day ' + day + ' — you survived night ' + nightsSurvived + '/' + NIGHTS_TO_WIN + '!');
        } else {
          toast('🌅 Dawn of Day ' + day + ' — you survived the night, but it only counts once campfire + shelter are built!');
        }
      }
    }
    var tod = timeOfDay();
    if (prevTod !== tod && tod === 'night') toast('🌙 Night falls… wolves are coming! Stay near the fire! 🔥', 3200);
    if (prevTod !== tod && tod === 'dusk') toast('🌇 Dusk — night is coming. Get to your campfire!');

    // movement
    var mx = 0, my = 0;
    if (keys['w'] || keys['arrowup']) my -= 1;
    if (keys['s'] || keys['arrowdown']) my += 1;
    if (keys['a'] || keys['arrowleft']) mx -= 1;
    if (keys['d'] || keys['arrowright']) mx += 1;
    if (mx || my) {
      var len = Math.hypot(mx, my);
      player.x = clamp(player.x + mx / len * PLAYER_SPEED * dt, 40, WORLD_W - 40);
      player.y = clamp(player.y + my / len * PLAYER_SPEED * dt, 40, WORLD_H - 40);
      player.face = mx !== 0 ? (mx > 0 ? 1 : -1) : player.face;
      player.moving = true;
    } else player.moving = false;

    // hold-E gathering: only while E is held; never auto-continues after release
    if (keys['e']) {
      var res = nearestResource(player.x, player.y, GATHER_RANGE);
      if (res) {
        if (gather.target !== res || gather.byClick) { gather.target = res; gather.byClick = false; gather.progress = 0; }
        gather.progress += dt;
        if (gather.progress >= GATHER_TIME) { doGather(res); gather.progress = 0; gather.target = null; }
      } else { gather.target = null; gather.byClick = false; gather.progress = 0; }
    } else if (gather.target && gather.byClick) {
      // click-to-gather continues while in range
      if (dist(player, gather.target) <= GATHER_RANGE) {
        gather.progress += dt;
        if (gather.progress >= GATHER_TIME) { doGather(gather.target); gather.progress = 0; gather.target = null; gather.byClick = false; }
      } else { gather.target = null; gather.byClick = false; }
    } else { gather.target = null; gather.byClick = false; gather.progress = 0; }

    player.attackCd = Math.max(0, player.attackCd - dt);
    player.swing = Math.max(0, player.swing - dt);
    player.hurtFlash = Math.max(0, player.hurtFlash - dt);

    // hunger / health
    player.hunger = Math.max(0, player.hunger - HUNGER_DRAIN * dt);
    if (player.hunger <= 0) player.hp = Math.max(0, player.hp - STARVE_DMG * dt);
    // campfire regen
    for (var b = 0; b < buildings.length; b++) {
      if (buildings[b].kind === 'campfire' && dist(player, buildings[b]) < 130) {
        player.hp = clamp(player.hp + REGEN_NEAR_FIRE * dt, 0, 100);
      }
    }
    if (player.hunger < 25 && Math.floor(elapsed) % 20 === 0 && Math.random() < dt * 0.5) {
      toast('🍖 You are hungry! Eat berries (Q) or starvation will drain your health.');
    }

    updateWolves(dt);

    // floaters
    for (var i = floaters.length - 1; i >= 0; i--) {
      floaters[i].life -= dt;
      floaters[i].y -= 26 * dt;
      if (floaters[i].life <= 0) floaters.splice(i, 1);
    }

    // camera
    cam.x = clamp(player.x - W / 2, 0, WORLD_W - W);
    cam.y = clamp(player.y - H / 2, 0, WORLD_H - H);

    if (player.hp <= 0) { loseGame(); return; }
    updateHUD();
  }

  function winGame() {
    state = 'won';
    sfxWin();
    showEnd(true);
  }
  function loseGame() {
    state = 'lost';
    showEnd(false);
  }
  function showEnd(won) {
    var es = $('endScreen');
    es.style.display = 'flex';
    var title = $('endTitle');
    title.textContent = won ? '🏆 YOU SURVIVED!' : '💀 GAME OVER';
    title.className = won ? 'win' : 'lose';
    $('endSub').textContent = won
      ? 'Three nights on Ember Isle — fire lit, shelter standing, wolves driven off. The rescue boat sees your smoke at dawn!'
      : 'The island got the better of you… but every survivor learns. Try again!';
    $('endStats').innerHTML =
      'Days survived: <b>' + day + '</b> &nbsp;·&nbsp; Nights survived: <b>' + nightsSurvived + '</b><br>' +
      'Resources gathered: <b>' + stats.gathered + '</b> &nbsp;·&nbsp; Things built: <b>' + stats.built + '</b><br>' +
      'Berries eaten: <b>' + stats.berriesEaten + '</b> &nbsp;·&nbsp; Wolves driven off: <b>' + stats.wolvesDrivenOff + '</b>';
    updateHUD();
  }

  // ---------------- Render ----------------
  function render() {
    ctx.clearRect(0, 0, W, H);
    var ox = -cam.x, oy = -cam.y;
    var tod = timeOfDay();

    // ground: grass with sand rim and water beyond
    ctx.fillStyle = '#1e6f8e'; ctx.fillRect(0, 0, W, H); // water
    ctx.save(); ctx.translate(ox, oy);
    ctx.fillStyle = '#e8d28a'; ctx.fillRect(0, 0, WORLD_W, WORLD_H); // sand
    ctx.fillStyle = '#4d9b3f'; ctx.fillRect(46, 46, WORLD_W - 92, WORLD_H - 92); // grass
    // grass texture patches
    ctx.fillStyle = 'rgba(0,0,0,.05)';
    for (var g = 0; g < 240; g++) {
      var gx = 60 + ((g * 137) % (WORLD_W - 120)), gy = 60 + ((g * 251) % (WORLD_H - 120));
      ctx.fillRect(gx, gy, 26, 12);
    }
    // flowers
    for (var f = 0; f < flowers.length; f++) {
      ctx.fillStyle = flowers[f].c;
      ctx.beginPath(); ctx.arc(flowers[f].x, flowers[f].y, 3, 0, Math.PI * 2); ctx.fill();
    }
    // pond
    ctx.fillStyle = '#2f8fc4';
    ctx.beginPath(); ctx.ellipse(330, 1010, 120, 70, 0.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#7cc7ea';
    ctx.beginPath(); ctx.ellipse(330, 1010, 90, 48, 0.4, 0, Math.PI * 2); ctx.fill();

    // --- draw order: sort drawables by y ---
    var drawables = [];
    trees.forEach(function (t) { drawables.push({ y: t.y, f: function () { drawTree(t); } }); });
    rocks.forEach(function (r) { drawables.push({ y: r.y, f: function () { drawRock(r); } }); });
    bushes.forEach(function (b) { drawables.push({ y: b.y, f: function () { drawBush(b); } }); });
    grasses.forEach(function (g2) { drawables.push({ y: g2.y, f: function () { drawGrass(g2); } }); });
    buildings.forEach(function (b) { drawables.push({ y: b.y, f: function () { drawBuilding(b); } }); });
    wolves.forEach(function (w) { drawables.push({ y: w.y, f: function () { drawWolf(w); } }); });
    drawables.push({ y: player.y, f: drawPlayer });
    drawables.sort(function (a, b) { return a.y - b.y; });
    drawables.forEach(function (d) { d.f(); });

    // gather progress ring
    if (gather.target && gather.progress > 0) {
      var p = gather.progress / GATHER_TIME;
      ctx.strokeStyle = '#ffd76a'; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(gather.target.x, gather.target.y - 34, 14, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2); ctx.stroke();
    }
    // highlight the resource E would gather right now (so the player can see it)
    if (state === 'playing') {
      var near = nearestResource(player.x, player.y, GATHER_RANGE);
      if (near) {
        ctx.strokeStyle = 'rgba(255,215,106,.9)'; ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.arc(near.x, near.y - 8, 30, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    // floaters
    ctx.font = 'bold 15px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    floaters.forEach(function (fl) {
      ctx.globalAlpha = clamp(fl.life, 0, 1);
      ctx.fillStyle = fl.color;
      ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 3;
      ctx.strokeText(fl.text, fl.x, fl.y);
      ctx.fillText(fl.text, fl.x, fl.y);
      ctx.globalAlpha = 1;
    });
    ctx.restore();

    // --- night darkness + light ---
    var dark = darkness();
    if (dark > 0.02) {
      lctx.clearRect(0, 0, W, H);
      lctx.globalCompositeOperation = 'source-over';
      lctx.fillStyle = 'rgba(4, 8, 28, ' + (dark * 0.92) + ')';
      lctx.fillRect(0, 0, W, H);
      lctx.globalCompositeOperation = 'destination-out';
      punchLight(player.x - cam.x, player.y - cam.y, 150, 0.95);
      buildings.forEach(function (b) {
        if (b.kind === 'campfire') punchLight(b.x - cam.x, b.y - cam.y, CAMPFIRE_LIGHT + 30, 0.95);
      });
      ctx.drawImage(lightCanvas, 0, 0);
      // warm fire glow
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      buildings.forEach(function (b) {
        if (b.kind !== 'campfire') return;
        var gr = ctx.createRadialGradient(b.x - cam.x, b.y - cam.y, 10, b.x - cam.x, b.y - cam.y, CAMPFIRE_LIGHT);
        gr.addColorStop(0, 'rgba(255,170,60,.30)');
        gr.addColorStop(1, 'rgba(255,170,60,0)');
        ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(b.x - cam.x, b.y - cam.y, CAMPFIRE_LIGHT, 0, Math.PI * 2); ctx.fill();
      });
      ctx.restore();
      // warm wash over lit ground so firelight reads amber, not green
      ctx.save();
      buildings.forEach(function (b) {
        if (b.kind !== 'campfire') return;
        var w = ctx.createRadialGradient(b.x - cam.x, b.y - cam.y, 10, b.x - cam.x, b.y - cam.y, CAMPFIRE_LIGHT);
        w.addColorStop(0, 'rgba(255,160,60,.20)');
        w.addColorStop(1, 'rgba(255,160,60,0)');
        ctx.fillStyle = w;
        ctx.beginPath(); ctx.arc(b.x - cam.x, b.y - cam.y, CAMPFIRE_LIGHT, 0, Math.PI * 2); ctx.fill();
      });
      ctx.restore();
      // red threat glow under wolves at night — so the danger is findable
      ctx.save();
      wolves.forEach(function (w) {
        var rg = ctx.createRadialGradient(w.x - cam.x, w.y - cam.y, 4, w.x - cam.x, w.y - cam.y, 40);
        var pulse = 0.16 + Math.sin(elapsed * 5 + w.phase) * 0.07;
        rg.addColorStop(0, 'rgba(255,60,50,' + pulse + ')');
        rg.addColorStop(1, 'rgba(255,60,50,0)');
        ctx.fillStyle = rg;
        ctx.beginPath(); ctx.arc(w.x - cam.x, w.y - cam.y, 40, 0, Math.PI * 2); ctx.fill();
      });
      ctx.restore();
    }
    // hurt flash
    if (player.hurtFlash > 0) {
      ctx.fillStyle = 'rgba(255,0,0,' + (player.hurtFlash * 0.45) + ')';
      ctx.fillRect(0, 0, W, H);
    }
    // moon in the sky at night (screen-space, top corner)
    if (tod === 'night' || tod === 'dusk') {
      ctx.fillStyle = '#e8ecff';
      ctx.beginPath(); ctx.arc(880, 60, 18, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(4,8,28,.5)';
      ctx.beginPath(); ctx.arc(874, 55, 14, 0, Math.PI * 2); ctx.fill();
    }
  }
  function punchLight(x, y, r, a) {
    var g = lctx.createRadialGradient(x, y, 8, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,' + a + ')');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    lctx.fillStyle = g;
    lctx.beginPath(); lctx.arc(x, y, r, 0, Math.PI * 2); lctx.fill();
  }
  function drawTree(t) {
    var sway = Math.sin(elapsed * 1.2 + t.sway) * 2;
    ctx.fillStyle = '#6b4423';
    ctx.fillRect(t.x - 4, t.y - 8, 8, 22);
    ctx.fillStyle = '#2c7a2e';
    ctx.beginPath(); ctx.arc(t.x + sway, t.y - 26, 22, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#3a9e3d';
    ctx.beginPath(); ctx.arc(t.x + sway - 8, t.y - 34, 14, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(t.x + sway + 9, t.y - 32, 13, 0, Math.PI * 2); ctx.fill();
    if (t.hits < 3) { ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('🪓 ' + t.hits + '/3', t.x, t.y - 52); }
  }
  function drawRock(r) {
    ctx.fillStyle = '#8d9299';
    ctx.beginPath(); ctx.ellipse(r.x, r.y, 22, 15, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#b9bec4';
    ctx.beginPath(); ctx.ellipse(r.x - 5, r.y - 5, 12, 8, 0, 0, Math.PI * 2); ctx.fill();
  }
  function drawBush(b) {
    ctx.fillStyle = '#2f6b2f';
    ctx.beginPath(); ctx.arc(b.x, b.y - 6, 18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#7c4dff';
    for (var i = 0; i < 5; i++) {
      var a = i * 1.256;
      ctx.beginPath(); ctx.arc(b.x + Math.cos(a) * 10, b.y - 6 + Math.sin(a) * 7, 3.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  function drawGrass(g) {
    ctx.strokeStyle = '#7fc25a'; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(g.x - 6, g.y); ctx.lineTo(g.x - 8, g.y - 12);
    ctx.moveTo(g.x, g.y); ctx.lineTo(g.x, g.y - 14);
    ctx.moveTo(g.x + 6, g.y); ctx.lineTo(g.x + 8, g.y - 11);
    ctx.stroke();
  }
  function drawBuilding(b) {
    if (b.kind === 'campfire') {
      ctx.fillStyle = '#777';
      for (var i = 0; i < 6; i++) {
        var a = i * Math.PI / 3;
        ctx.beginPath(); ctx.arc(b.x + Math.cos(a) * 14, b.y + Math.sin(a) * 8, 5, 0, Math.PI * 2); ctx.fill();
      }
      var fl = 10 + Math.sin(elapsed * 9 + b.x) * 3;
      ctx.fillStyle = '#ff7b00';
      ctx.beginPath(); ctx.moveTo(b.x, b.y - 26 - fl); ctx.quadraticCurveTo(b.x + 12, b.y - 6, b.x, b.y + 2); ctx.quadraticCurveTo(b.x - 12, b.y - 6, b.x, b.y - 26 - fl); ctx.fill();
      ctx.fillStyle = '#ffd76a';
      ctx.beginPath(); ctx.moveTo(b.x, b.y - 16 - fl * 0.6); ctx.quadraticCurveTo(b.x + 7, b.y - 2, b.x, b.y + 2); ctx.quadraticCurveTo(b.x - 7, b.y - 2, b.x, b.y - 16 - fl * 0.6); ctx.fill();
      ctx.fillStyle = '#6b4423';
      ctx.fillRect(b.x - 16, b.y - 2, 32, 5);
    } else if (b.kind === 'shelter') {
      ctx.fillStyle = '#8a6d3b';
      ctx.beginPath(); ctx.moveTo(b.x - 34, b.y + 12); ctx.lineTo(b.x, b.y - 34); ctx.lineTo(b.x + 34, b.y + 12); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#a8842f';
      ctx.beginPath(); ctx.moveTo(b.x - 22, b.y + 12); ctx.lineTo(b.x, b.y - 20); ctx.lineTo(b.x + 22, b.y + 12); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#3a2c17';
      ctx.beginPath(); ctx.moveTo(b.x - 10, b.y + 12); ctx.lineTo(b.x, b.y - 8); ctx.lineTo(b.x + 10, b.y + 12); ctx.closePath(); ctx.fill();
    } else if (b.kind === 'spikes') {
      ctx.fillStyle = '#5d4037';
      ctx.fillRect(b.x - 18, b.y - 4, 36, 8);
      ctx.fillStyle = '#d7ccc8';
      for (var s = -1; s <= 1; s++) {
        ctx.beginPath(); ctx.moveTo(b.x + s * 12 - 5, b.y - 4); ctx.lineTo(b.x + s * 12, b.y - 22); ctx.lineTo(b.x + s * 12 + 5, b.y - 4); ctx.closePath(); ctx.fill();
      }
    }
  }
  function drawWolf(w) {
    var bob = Math.sin(elapsed * 8 + w.phase) * 2;
    ctx.fillStyle = '#5a5f6b';
    ctx.beginPath(); ctx.ellipse(w.x, w.y + bob, 22, 12, 0, 0, Math.PI * 2); ctx.fill();
    var hx = w.x + (player.x >= w.x ? 18 : -18);
    ctx.beginPath(); ctx.arc(hx, w.y - 10 + bob, 10, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(hx - 6, w.y - 17 + bob); ctx.lineTo(hx - 3, w.y - 26 + bob); ctx.lineTo(hx, w.y - 17 + bob); ctx.fill();
    ctx.beginPath(); ctx.moveTo(hx + 2, w.y - 17 + bob); ctx.lineTo(hx + 5, w.y - 26 + bob); ctx.lineTo(hx + 8, w.y - 17 + bob); ctx.fill();
    ctx.fillStyle = '#ff5252';
    ctx.beginPath(); ctx.arc(hx + (player.x >= w.x ? 4 : -4), w.y - 12 + bob, 2.4, 0, Math.PI * 2); ctx.fill();
    // hp bar
    ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(w.x - 18, w.y - 34 + bob, 36, 5);
    ctx.fillStyle = '#ff5252'; ctx.fillRect(w.x - 18, w.y - 34 + bob, 36 * (w.hp / WOLF_HP), 5);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('🐺', w.x, w.y - 40 + bob);
  }
  function drawPlayer() {
    var bob = player.moving ? Math.sin(elapsed * 10) * 2 : 0;
    // shadow
    ctx.fillStyle = 'rgba(0,0,0,.25)';
    ctx.beginPath(); ctx.ellipse(player.x, player.y + 12, 14, 5, 0, 0, Math.PI * 2); ctx.fill();
    // body
    ctx.fillStyle = '#2e7d32';
    ctx.beginPath(); ctx.arc(player.x, player.y + bob, 15, 0, Math.PI * 2); ctx.fill();
    // head
    ctx.fillStyle = '#ffcc9e';
    ctx.beginPath(); ctx.arc(player.x, player.y - 14 + bob, 10, 0, Math.PI * 2); ctx.fill();
    // hair / hat
    ctx.fillStyle = '#8d6e63';
    ctx.beginPath(); ctx.arc(player.x, player.y - 17 + bob, 10, Math.PI, 0); ctx.fill();
    // eyes
    ctx.fillStyle = '#222';
    ctx.beginPath(); ctx.arc(player.x - 3.5, player.y - 14 + bob, 1.6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(player.x + 3.5, player.y - 14 + bob, 1.6, 0, Math.PI * 2); ctx.fill();
    // swing arc
    if (player.swing > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(player.x, player.y, 34, player.face > 0 ? -0.9 : Math.PI - 0.9, player.face > 0 ? 0.9 : Math.PI + 0.9); ctx.stroke();
    }
    // name tag
    ctx.fillStyle = '#fff'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
    ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 3;
    ctx.strokeText('YOU', player.x, player.y - 30 + bob);
    ctx.fillText('YOU', player.x, player.y - 30 + bob);
  }

  // ---------------- Main loop ----------------
  var last = performance.now();
  function loop(now) {
    var dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (state === 'playing') update(dt);
    render();
    requestAnimationFrame(loop);
  }
  function startGame() {
    ensureAudio(); // user gesture: unlocks the AudioContext
    $('startScreen').style.display = 'none';
    state = 'playing';
    updateObjective();
    updateHUD();
    toast('Gather wood, stone, berries & fibre — build a campfire before night! 🌲', 3200);
  }

  updateHUD();
  updateObjective();
  requestAnimationFrame(loop);

  // ---------------- Test hooks (read-only state + time scale) ----------------
  window.__game = {
    version: 1,
    get state() { return state; },
    get day() { return day; },
    get dayTime() { return dayTime; },
    get timeOfDay() { return timeOfDay(); },
    get nightsSurvived() { return nightsSurvived; },
    get player() { return { x: player.x, y: player.y, hp: player.hp, hunger: player.hunger }; },
    get inv() { return { wood: inv.wood, stone: inv.stone, berry: inv.berry, fibre: inv.fibre }; },
    get stats() { return { gathered: stats.gathered, built: stats.built, wolvesDrivenOff: stats.wolvesDrivenOff, berriesEaten: stats.berriesEaten, wolvesKilled: stats.wolvesKilled }; },
    get wolves() { return wolves.map(function (w) { return { x: w.x, y: w.y, hp: w.hp }; }); },
    get buildings() { return buildings.map(function (b) { return { kind: b.kind, x: b.x, y: b.y }; }); },
    get counts() { return { trees: trees.length, rocks: rocks.length, bushes: bushes.length, grasses: grasses.length }; },
    nearestResource: function (kind) {
      var list = { tree: trees, rock: rocks, bush: bushes, grass: grasses }[kind];
      if (!list || !list.length) return null;
      var best = null, bd = 1e9;
      list.forEach(function (r) { var d = dist(r, player); if (d < bd) { bd = d; best = r; } });
      return best ? { x: best.x, y: best.y, d: bd, hits: best.hits } : null;
    },
    // nearest resource of ANY kind (what E will gather) — for tests / UI hint
    nearestAny: function () {
      var best = null, bd = 1e9;
      allResources().forEach(function (r) { var d = dist(r, player); if (d < bd) { bd = d; best = r; } });
      return best ? { kind: best.kind, x: best.x, y: best.y, d: bd, hits: best.hits } : null;
    },
    setTimeScale: function (s) { timeScale = s; },
    start: startGame
  };
})();
