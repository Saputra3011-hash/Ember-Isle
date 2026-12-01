// Ember Isle — screenshot run.
// ONE continuous scripted run (seed 42), all 4 shots on Day 1:
//   1-cover (day, campfire lit, wood in inventory), 3-build (all 3 buildings),
//   4-gather (berry bush mid-gather), 2-night (darkness + firelight + wolf).
// Day counter still reads "Day 1" at night — it only increments at dawn.
// Run: node shots.mjs
import { chromium } from '/home/hatch/workspace/physics-game/shot-tools/node_modules/playwright-core/index.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';

const DIR = '/home/hatch/workspace/survival-game-submit';
const SHOT_DIR = path.join(DIR, 'screenshots');
const CHROME = '/home/hatch/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';
const SEED = 42;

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
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('requestfailed', r => errors.push('REQFAIL: ' + r.url()));

async function walkTo(kind, maxSteps = 120) {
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
async function gatherKind(kind, want, invKey) {
  let got = 0;
  for (let attempt = 0; attempt < 16 && got < want; attempt++) {
    if (!(await walkTo(kind))) break;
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
    await page.waitForTimeout(800); // at 2x this is ~4-5 gathers; enough per attempt
    await page.keyboard.up('e');
    const after = (await page.evaluate(() => window.__game.inv))[invKey];
    got += after - before;
  }
  return got;
}
async function snapshot(label) {
  const s = await page.evaluate(() => ({
    day: window.__game.day, tod: window.__game.timeOfDay,
    dayTime: +window.__game.dayTime.toFixed(1),
    hp: Math.ceil(window.__game.player.hp), hunger: Math.ceil(window.__game.player.hunger),
    inv: window.__game.inv, stats: window.__game.stats,
    buildings: window.__game.buildings.map(b => b.kind),
    wolves: window.__game.wolves.length
  }));
  console.log(label, JSON.stringify(s));
  return s;
}
async function takeShot(name, waitMs, label) {
  await page.evaluate(() => window.__game.setTimeScale(1));
  // wait out any toast so it doesn't cover the player/subject
  await sleep(waitMs || 400);
  // element shot of #wrap: a viewport shot clipped the hotbar cost line at the bottom edge
  await page.locator('#wrap').screenshot({ path: path.join(SHOT_DIR, name) });
  log.push([label, await snapshot(label + ' (at shot)')]);
  console.log('saved', name);
}

const log = [];
try {
  await page.goto(`http://127.0.0.1:${port}/index.html?seed=${SEED}`);
  await page.waitForTimeout(600);
  await page.click('#startBtn');
  await sleep(300);

  // ---- Gather everything at 2x (still real key input; clock runs faster) ----
  await page.evaluate(() => window.__game.setTimeScale(2));
  console.log('wood:', await gatherKind('tree', 21, 'wood'));
  console.log('stone:', await gatherKind('rock', 3, 'stone'));
  console.log('fibre:', await gatherKind('grass', 4, 'fibre'));
  console.log('berry:', await gatherKind('bush', 4, 'berry'));
  await page.evaluate(() => window.__game.setTimeScale(1));
  log.push(['after-gather', await snapshot('after-gather')]);

  // ---- Shot 1: COVER (day) — campfire lit, wood in inventory ----
  await page.keyboard.press('1');
  await sleep(400);
  await takeShot('1-cover-day-campfire.png', 2600, 'shot1-cover'); // let the "Campfire lit" toast fade

  // ---- Shot 3: BUILD — shelter + spikes next to the campfire ----
  await page.keyboard.press('2');
  await sleep(300);
  await page.keyboard.press('3');
  await sleep(400);
  // step down-left so all three buildings sit up-right in frame, visible
  await page.keyboard.down('s'); await sleep(400); await page.keyboard.up('s');
  await page.keyboard.down('a'); await sleep(400); await page.keyboard.up('a');
  await takeShot('3-build-shelter-spikes.png', 2600, 'shot3-build'); // let the "Spikes set" toast fade

  // ---- Shot 4: GATHER — berry bush mid-gather (progress ring visible) ----
  await walkTo('bush');
  await page.keyboard.down('e');
  await sleep(350); // progress ring part-filled, floater not yet fired
  await page.keyboard.up('e'); // release BEFORE the shot: a gather tick between image and log made Berries 16 vs log 18
  await takeShot('4-gather-berries.png', 400, 'shot4-gather');

  // ---- Shot 2: NIGHT — darkness + campfire light + wolf on screen ----
  // Eat first so the HUD doesn't show a starving player in the night shot.
  await page.keyboard.press('q');
  await sleep(200);
  await page.keyboard.press('q');
  await sleep(200);
  await page.evaluate(() => window.__game.setTimeScale(4));
  let night = false;
  for (let i = 0; i < 40 && !night; i++) {
    if ((await page.evaluate(() => window.__game.timeOfDay)) === 'night') night = true;
    else await sleep(200);
  }
  // wait for a wolf to come within 300px — but stop if night ends (dawn
  // drives wolves off); the night window is short, so poll fast.
  let wolfClose = false;
  for (let i = 0; i < 30 && !wolfClose; i++) {
    const tod = await page.evaluate(() => window.__game.timeOfDay);
    if (tod !== 'night') break;
    const s = await page.evaluate(() => {
      const p = window.__game.player;
      const ws = window.__game.wolves;
      if (!ws.length) return null;
      let best = 1e9;
      ws.forEach(w => { const d = Math.hypot(w.x - p.x, w.y - p.y); if (d < best) best = d; });
      return { d: best, n: ws.length };
    });
    if (s && s.d < 220) wolfClose = true;
    else await sleep(200);
  }
  console.log('night reached:', night, '| wolf close:', wolfClose);
  // stand by the campfire so firelight + wolf are both in frame
  const fire = await page.evaluate(() => window.__game.buildings.find(b => b.kind === 'campfire'));
  if (fire) {
    for (let i = 0; i < 40; i++) {
      const p = await page.evaluate(() => window.__game.player);
      if (Math.hypot(fire.x - p.x, fire.y - p.y) < 60) break;
      const key = Math.abs(fire.x - p.x) > Math.abs(fire.y - p.y) ? (fire.x > p.x ? 'd' : 'a') : (fire.y > p.y ? 's' : 'w');
      await page.keyboard.down(key); await sleep(110); await page.keyboard.up(key);
    }
  }
  await sleep(500); // let the wolf close in
  await takeShot('2-night-wolf-firelight.png', 3400, 'shot2-night'); // let the "Night falls" toast (3.2s) fade

  console.log('ERRORS:', errors.length ? errors : 'none');
  // shot-log lives at the repo root: screenshots/ must hold only images (dossier cap: max 4 files)
  fs.writeFileSync(path.join(DIR, 'shot-log.json'), JSON.stringify(log, null, 2));
} finally {
  await browser.close();
  server.close();
}
