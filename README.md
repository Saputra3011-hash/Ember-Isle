# 🔥 Ember Isle — a tiny survival game

A complete, playable single-page HTML5 survival game. No build step, no external
requests — everything is drawn with canvas and CSS. Open `game/index.html` in any browser.

## The game

You wake up alone on **Ember Isle** with nothing but your hands. Gather wood, stone,
berries and fibre. Build a campfire and a shelter. Eat, or starve. When night falls,
wolves come out of the dark — firelight keeps them back.

**Goal: build a campfire and a shelter, then survive 3 nights.**

## Controls

| Key / input | Action |
|---|---|
| WASD / Arrow keys | Move |
| E (hold) or click a resource | Gather (trees → wood, rocks → stone, bushes → berries, grass → fibre) |
| Space | Attack (swing at wolves) |
| Q or click 🍇 Eat berry | Eat a berry (+30 hunger) |
| 1 or click 🔥 Campfire | Build campfire — 5 wood + 3 stone. Light at night, keeps wolves away, slowly heals you nearby |
| 2 or click ⛺ Shelter | Build shelter — 8 wood + 4 fibre. Needed to win |
| 3 or click 🗡️ Spikes | Build spike trap — 4 wood. Hurts wolves that step on it |

## Rules

- **Day/night cycle:** one full day is 72 seconds. Days are bright; nights are dark
  except for the light around you and your campfires. A sun/moon arc and clock in the
  top bar show the time.
- **Hunger** drains over time. Eat berries to restore it. At 0 hunger your health
  drains until you eat.
- **Health** drops when a wolf bites you or when you starve. Standing near a lit
  campfire slowly restores health.
- **Wolves** spawn at night and chase you. Attack them with Space, or keep them out
  of your campfire's light. At dawn they flee.
- **Win:** have a campfire and a shelter built, then survive 3 nights — a night
  only counts once both are built (surviving without them does not count toward
  the 3). The victory panel shows days, resources gathered and things built.
- **Sound:** tiny WebAudio synth — gather blip, wolf growl and bite, win jingle.
  No audio files.
- **Lose:** health reaches 0 — the game-over screen shows how many days you survived.

## Files

- `main.ts` — the entry point: copies `game/` and `screenshots/` and writes the
  dossier the judge reads (runs on Node 22, standard library only)
- `vendor/makefun-game.ts` — the make.fun library, copied from the kit, unchanged
- `game/index.html` — page, HUD and overlays
- `game/main.js` — the whole game (world, day/night, wolves, crafting, rendering)
- `regression.mjs` — Playwright regression tests (movement, gathering, eating,
  building, day/night, wolves, win path, lose path, shortcut closure)
- `shots.mjs` — scripted Playwright run that takes the 4 screenshots
- `screenshots/` — the 4 screenshots, all from one continuous scripted run
- `shot-log.json` — the state snapshot behind each screenshot (kept out of
  `screenshots/` so the dossier's 4-image cap holds)

## Test hooks

- `?seed=N` — deterministic resource placement (same seed → same island).
- `window.__game` — read-only state for tests (`state`, `day`, `timeOfDay`,
  `player`, `inv`, `wolves`, `buildings`, `nearestResource(kind)`) plus
  `setTimeScale(n)` to speed up game time. Screenshots and claims come from real
  play driven through keyboard/mouse input, never from faked state.
