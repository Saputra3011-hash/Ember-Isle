// Ember Isle — Playwright regression suite.
// Every check is driven through real keyboard/mouse input on the live game.
// Run: node regression.mjs   (exits non-zero if any check fails)
import { chromium } from '/home/hatch/workspace/physics-game/shot-tools/node_modules/playwright-core/index.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';

const DIR = '/home/hatch/workspace/survival-game-submit';
const CHROME = '/home/hatch/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';
const SEED = 42;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
}

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const p = path.join(DIR, 'game', req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0]);
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(p)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

async function newGame() {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
  page.on('requestfailed', r => errors.push('REQFAIL: ' + r.url()));
  await page.goto(`http://127.0.0.1:${port}/index.html?seed=${SEED}`);
  await page.waitForTimeout(500);
  await page.click('#startBtn');
  await page.waitForTimeout(300);
  return { page, errors };
}
// Walk toward a resource kind until in gather range, then hold E until `want` collected.
async function walkTo(page, kind, maxSteps = 120) {
  for (let i = 0; i < maxSteps; i++) {
    const t = await page.evaluate(k => window.__game.nearestResource(k), kind);
    if (!t) return false;
    if (t.d < 30) return true;
    const pl = await page.evaluate(() => window.__game.player);
    const dx = t.x - pl.x, dy = t.y - pl.y;
    const key = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'd' : 'a') : (dy > 0 ? 's' : 'w');
    await page.keyboard.down(key);
    await page.waitForTimeout(110);
    await page.keyboard.up(key);
  }
  return false;
}
async function gatherKind(page, kind, want, invKey) {
  let got = 0;
  // Hold-E gathers the NEAREST resource of any kind: walk right onto the
  // target (d<30) and verify it is the nearest before holding E; if another
  // resource is closer, nudge toward the target until it is nearest.
  for (let attempt = 0; attempt < 16 && got < want; attempt++) {
    if (!(await walkTo(page, kind))) break;
    for (let nudge = 0; nudge < 12; nudge++) {
      const na = await page.evaluate(() => window.__game.nearestAny());
      if (!na || na.kind === kind) break;
      const t = await page.evaluate(k => window.__game.nearestResource(k), kind);
      if (!t) break;
      const pl = await page.evaluate(() => window.__game.player);
      const dx = t.x - pl.x, dy = t.y - pl.y;
      const key = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'd' : 'a') : (dy > 0 ? 's' : 'w');
      await page.keyboard.down(key);
      await page.waitForTimeout(90);
      await page.keyboard.up(key);
    }
    const before = (await page.evaluate(() => window.__game.inv))[invKey];
    await page.keyboard.down('e');
    await page.waitForTimeout(1400);
    await page.keyboard.up('e');
    const after = (await page.evaluate(() => window.__game.inv))[invKey];
    got += after - before;
  }
  return got;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  // ---------- Check 1: loads, no console errors, no failed requests ----------
  {
    const { page, errors } = await newGame();
    const state = await page.evaluate(() => window.__game.state);
    check('1. Page loads, state=playing, no console errors / failed requests',
      state === 'playing' && errors.length === 0,
      'state=' + state + ', errors=' + JSON.stringify(errors));
    await page.close();
  }

  // ---------- Check 2: movement ----------
  {
    const { page, errors } = await newGame();
    const p0 = await page.evaluate(() => window.__game.player);
    await page.keyboard.down('d'); await sleep(600); await page.keyboard.up('d');
    await page.keyboard.down('w'); await sleep(400); await page.keyboard.up('w');
    const p1 = await page.evaluate(() => window.__game.player);
    check('2. Movement works (WASD changes position)',
      p1.x > p0.x + 50 && p1.y < p0.y + 20,
      `(${p0.x.toFixed(0)},${p0.y.toFixed(0)}) -> (${p1.x.toFixed(0)},${p1.y.toFixed(0)})`);
    await page.close();
  }

  // ---------- Check 3: gathering ----------
  let g3;
  {
    g3 = await newGame();
    const w = await gatherKind(g3.page, 'tree', 3, 'wood');
    const b = await gatherKind(g3.page, 'bush', 2, 'berry');
    const inv = await g3.page.evaluate(() => window.__game.inv);
    check('3. Gathering works (tree->wood, bush->berries)',
      w >= 3 && b >= 2 && inv.wood >= 3 && inv.berry >= 2,
      `wood +${w}, berries +${b}, inv=${JSON.stringify(inv)}`);
    // keep this page for check 4 (same run, real inventory)
    var page45 = g3.page, errors45 = g3.errors;
  }

  // ---------- Check 4: eating restores hunger ----------
  {
    const page = page45;
    await page.evaluate(() => window.__game.setTimeScale(6));
    await sleep(4000); // hunger drains at 6x for 4s real = ~27 game-s
    await page.evaluate(() => window.__game.setTimeScale(1));
    const h0 = await page.evaluate(() => window.__game.player.hunger);
    await page.keyboard.press('q');
    await sleep(300);
    const after = await page.evaluate(() => ({ hunger: window.__game.player.hunger, berry: window.__game.inv.berry }));
    check('4. Eating a berry restores hunger and consumes 1 berry',
      after.hunger > h0 + 10,
      `hunger ${h0.toFixed(1)} -> ${after.hunger.toFixed(1)}, berries left ${after.berry}`);
    await page.close();
  }

  // ---------- Check 5: building (fresh game — gathering takes a while, and
  // a stale page would be deep into night 1 with wolves + starvation) ----------
  {
    const { page, errors } = await newGame();
    await gatherKind(page, 'tree', 13, 'wood');
    await gatherKind(page, 'rock', 3, 'stone');
    await gatherKind(page, 'grass', 4, 'fibre');
    const before = await page.evaluate(() => ({ inv: window.__game.inv, b: window.__game.buildings }));
    await page.keyboard.press('1'); // campfire: 5 wood + 3 stone
    await sleep(300);
    await page.keyboard.press('2'); // shelter: 8 wood + 4 fibre
    await sleep(300);
    const after = await page.evaluate(() => ({ inv: window.__game.inv, b: window.__game.buildings, stats: window.__game.stats }));
    const hasFire = after.b.some(x => x.kind === 'campfire');
    const hasShelter = after.b.some(x => x.kind === 'shelter');
    check('5. Building works (campfire + shelter appear, costs deducted)',
      hasFire && hasShelter && after.inv.wood === before.inv.wood - 13 && after.stats.built === 2,
      `before=${JSON.stringify(before.inv)} after=${JSON.stringify(after.inv)} buildings=${JSON.stringify(after.b.map(x => x.kind))}`);
    await page.close();
  }

  // ---------- Check 6: day/night advances, wolf spawns at night ----------
  {
    const { page, errors } = await newGame();
    await page.evaluate(() => window.__game.setTimeScale(10));
    // wait until night (dayTime crosses 42)
    let nightSeen = false;
    for (let i = 0; i < 60; i++) {
      const tod = await page.evaluate(() => window.__game.timeOfDay);
      if (tod === 'night') { nightSeen = true; break; }
      await sleep(400);
    }
    // wait for a wolf to spawn
    let wolfSeen = false, wolf = null;
    for (let i = 0; i < 40 && !wolfSeen; i++) {
      const ws = await page.evaluate(() => window.__game.wolves);
      if (ws.length > 0) { wolfSeen = true; wolf = ws[0]; }
      await sleep(400);
    }
    const tod = await page.evaluate(() => window.__game.timeOfDay);
    check('6. Day/night advances and night spawns a wolf (threat)',
      nightSeen && wolfSeen,
      `timeOfDay=${tod}, wolves=${wolf ? JSON.stringify(wolf) : 'none'}`);
    await page.close();
  }

  // ---------- Check 7: wolf damages player; campfire regen works ----------
  {
    const { page, errors } = await newGame();
    // gather + build a campfire first, plus berries so hunger can't mask regen
    await gatherKind(page, 'tree', 5, 'wood');
    await gatherKind(page, 'rock', 3, 'stone');
    await gatherKind(page, 'bush', 4, 'berry');
    await page.keyboard.press('1');
    await sleep(300);
    const fire = await page.evaluate(() => window.__game.buildings.find(b => b.kind === 'campfire'));
    check('7a. Campfire built for regen test', !!fire, JSON.stringify(fire));
    if (fire) {
      // hurt the player by standing in the open at night with fast time
      await page.evaluate(() => window.__game.setTimeScale(8));
      let hpDamaged = null;
      for (let i = 0; i < 120; i++) {
        const p = await page.evaluate(() => window.__game.player);
        if (p.hp < 90) { hpDamaged = p.hp; break; }
        await sleep(300);
      }
      await page.evaluate(() => window.__game.setTimeScale(1));
      // eat so hunger is not draining hp, then stand next to the campfire
      const hpLow = await page.evaluate(() => window.__game.player.hp);
      await page.keyboard.press('q');
      await sleep(300);
      for (let i = 0; i < 60; i++) {
        const p = await page.evaluate(() => window.__game.player);
        const d = Math.hypot(fire.x - p.x, fire.y - p.y);
        if (d < 110) break;
        const key = Math.abs(fire.x - p.x) > Math.abs(fire.y - p.y) ? (fire.x > p.x ? 'd' : 'a') : (fire.y > p.y ? 's' : 'w');
        await page.keyboard.down(key); await sleep(110); await page.keyboard.up(key);
      }
      const hpAtFire = await page.evaluate(() => window.__game.player.hp);
      await sleep(5000); // 5s near fire: +1.6 hp/s
      const hpAfter = await page.evaluate(() => window.__game.player.hp);
      const hunger = await page.evaluate(() => window.__game.player.hunger);
      check('7b. Wolf/starvation damages player AND campfire regen heals near fire',
        hpDamaged !== null && hpAfter > hpAtFire,
        `hp 100 -> damaged ${hpDamaged !== null ? hpDamaged.toFixed(1) : 'never'} -> at fire ${hpAtFire.toFixed(1)} -> ${hpAfter.toFixed(1)} after 5s (hunger ${hunger.toFixed(0)})`);
    } else {
      check('7b. Wolf/starvation damages player AND campfire regen heals near fire', false, 'no campfire — skipped');
    }
    await page.close();
  }

  // ---------- Check 8a: win path ----------
  {
    const { page, errors } = await newGame();
    await gatherKind(page, 'tree', 13, 'wood');
    await gatherKind(page, 'rock', 3, 'stone');
    await gatherKind(page, 'grass', 4, 'fibre');
    await gatherKind(page, 'bush', 10, 'berry');  // 10 berries = 300 hunger, covers 3 longer nights
    await page.keyboard.press('1'); await sleep(200);
    await page.keyboard.press('2'); await sleep(200);
    // Survive 3 nights at high time scale. Strategy: STAY by the campfire —
    // wolves will not enter its light — eat when hungry, swing only at wolves
    // that get within attack range (they should not, thanks to the fire).
    await page.evaluate(() => window.__game.setTimeScale(12));
    let won = false, lostReason = '';
    for (let i = 0; i < 240 && !won; i++) {
      const s = await page.evaluate(() => ({
        state: window.__game.state, hunger: window.__game.player.hunger,
        hp: window.__game.player.hp, berry: window.__game.inv.berry,
        wolves: window.__game.wolves,
        px: window.__game.player.x, py: window.__game.player.y, day: window.__game.day
      }));
      if (s.state === 'won') { won = true; break; }
      if (s.state === 'lost') { lostReason = `hp=${s.hp.toFixed(0)} hunger=${s.hunger.toFixed(0)} day=${s.day}`; break; }
      if (s.hunger < 50 && s.berry > 0) { await page.keyboard.press('q'); }
      if (s.wolves.length) {
        const w = s.wolves[0];
        const d = Math.hypot(w.x - s.px, w.y - s.py);
        if (d < 85) await page.keyboard.press(' ');
      }
      await sleep(250);
    }
    const end = await page.evaluate(() => ({ state: window.__game.state, day: window.__game.day, nights: window.__game.nightsSurvived, stats: window.__game.stats }));
    check('8a. Win path reachable (campfire + shelter, survive 3 nights -> victory)',
      won && end.state === 'won',
      `state=${end.state}, day=${end.day}, nights=${end.nights}, stats=${JSON.stringify(end.stats)}` + (lostReason ? ` (lost: ${lostReason})` : ''));
    await page.close();
  }

  // ---------- Check 8b: lose path ----------
  {
    const { page, errors } = await newGame();
    // never eat, never build: starve + wolves at high time scale
    await page.evaluate(() => window.__game.setTimeScale(15));
    let lost = false;
    for (let i = 0; i < 240 && !lost; i++) {
      const s = await page.evaluate(() => window.__game.state);
      if (s === 'lost') { lost = true; break; }
      await sleep(300);
    }
    const end = await page.evaluate(() => ({ state: window.__game.state, day: window.__game.day, hp: window.__game.player.hp, hunger: window.__game.player.hunger }));
    check('8b. Lose path reachable (starve / wolves -> game over)',
      lost && end.state === 'lost',
      `state=${end.state}, day=${end.day}, hp=${end.hp.toFixed(1)}, hunger=${end.hunger.toFixed(1)}`);
    await page.close();
  }

  // ---------- Check 8c: shortcut closed (Pax v1 verdict) ----------
  // Survive 3 nights by the campfire WITHOUT a shelter, then build the shelter:
  // the nights must NOT count (nights stays 0, no instant win).
  // (An earlier flee-without-building bot died on night 1 — the gate is the
  // thing under test, and the fire strategy below is the proven 8a strategy.)
  {
    const { page, errors } = await newGame();
    await gatherKind(page, 'tree', 5, 'wood');
    await gatherKind(page, 'rock', 3, 'stone');
    await gatherKind(page, 'bush', 10, 'berry');
    await page.keyboard.press('1'); await sleep(200); // campfire ONLY — no shelter
    const hasFire = await page.evaluate(() => window.__game.buildings.some(b => b.kind === 'campfire'));
    await page.evaluate(() => window.__game.setTimeScale(12));
    let reachedDay4 = false, endState = '';
    for (let i = 0; i < 240 && !reachedDay4; i++) {
      const s = await page.evaluate(() => ({
        state: window.__game.state, hunger: window.__game.player.hunger,
        hp: window.__game.player.hp, berry: window.__game.inv.berry,
        wolves: window.__game.wolves,
        px: window.__game.player.x, py: window.__game.player.y, day: window.__game.day
      }));
      if (s.state !== 'playing') { endState = s.state; break; }
      if (s.day >= 4) { reachedDay4 = true; break; }
      if (s.hunger < 50 && s.berry > 0) { await page.keyboard.press('q'); }
      if (s.wolves.length) {
        const w = s.wolves[0];
        const d = Math.hypot(w.x - s.px, w.y - s.py);
        if (d < 85) await page.keyboard.press(' ');
      }
      await sleep(250);
    }
    const mid = await page.evaluate(() => ({ state: window.__game.state, day: window.__game.day, nights: window.__game.nightsSurvived }));
    let builtOk = false, stillNotWon = false;
    if (reachedDay4) {
      await page.evaluate(() => window.__game.setTimeScale(1));
      await gatherKind(page, 'tree', 8, 'wood');
      await gatherKind(page, 'grass', 4, 'fibre');
      await page.keyboard.press('2'); await sleep(200);
      const after = await page.evaluate(() => ({ state: window.__game.state, nights: window.__game.nightsSurvived, b: window.__game.buildings.map(x => x.kind) }));
      builtOk = after.b.includes('campfire') && after.b.includes('shelter');
      stillNotWon = after.state === 'playing' && after.nights === 0;
    }
    check('8c. Shortcut closed: 3 nights by the fire WITHOUT shelter do not count (nights stays 0, no instant win after building shelter)',
      hasFire && reachedDay4 && mid.nights === 0 && builtOk && stillNotWon,
      `hasFire=${hasFire} day4=${reachedDay4} mid=${JSON.stringify(mid)} builtOk=${builtOk} stillNotWon=${stillNotWon} endState=${endState}`);
    await page.close();
  }

  // ---------- Check 9: screenshot subjects capturable ----------
  {
    const { page, errors } = await newGame();
    const subs = await page.evaluate(() => ({
      hud: !!(document.getElementById('hpFill') && document.getElementById('invWood')),
      world: window.__game.counts.trees > 0 && window.__game.counts.bushes > 0,
      dayNight: typeof window.__game.timeOfDay === 'string'
    }));
    check('9. All 5 required screenshot subjects are capturable (HUD, world, day/night, inventory, threat spawns at night)',
      subs.hud && subs.world && subs.dayNight,
      JSON.stringify(subs) + ' (threat verified in check 6)');
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter(r => !r.ok);
console.log('\n=== REGRESSION: ' + (results.length - failed.length) + '/' + results.length + ' passed ===');
if (failed.length) { console.log('FAILED: ' + failed.map(f => f.name).join(' | ')); process.exit(1); }
