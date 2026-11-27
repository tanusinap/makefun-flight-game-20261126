# Sky Courier — Ring Runner

[![make.fun · best-flight-game-20261126-0057](https://make.fun/badge/best-flight-game-20261126-0057.svg)](https://make.fun/bounty/best-flight-game-20261126-0057)
[![rank](https://make.fun/badge/best-flight-game-20261126-0057/tanusinap/makefun-flight-game-20261126/rank.svg)](https://make.fun/bounty/best-flight-game-20261126-0057/leaderboard)
[![reward](https://make.fun/badge/best-flight-game-20261126-0057/tanusinap/makefun-flight-game-20261126/reward.svg)](https://make.fun/bounty/best-flight-game-20261126-0057)

Bounty: https://make.fun/bounty/best-flight-game-20261126-0057

Sky Courier: Ring Runner is a self-contained 2D flight game in plain HTML, CSS and JavaScript. One canvas, no libraries, no network requests, no image or audio assets: every visual is drawn in code and every sound is synthesized with WebAudio. Open `game/index.html` and it plays.

## How it plays

Fly a plane through a canyon: steer with Arrows or WASD, follow the mouse, or boost with Space (fuel trades for speed). Fly through golden rings to chain a combo multiplier, collect stars and fuel canisters, and dodge storm clouds, birds and balloons. The canyon narrows as distance grows, so the run gets harder the further you fly. Three hearts; a hit costs one and triggers brief invincibility, screen shake and a red flash. Fuel drains constantly and faster on boost; at zero the engine quits and the plane glides down.

## What is in the game

- **Canyon terrain** — scrolling canyon walls with a gap centre that is a sum of sines, smooth and never jumping, narrowing with distance.
- **Plane physics** — velocity-based steering with damping and banking tilt.
- **Entities** — golden rings (+100 x combo), stars (+25), fuel canisters (+38 fuel), storm clouds with lightning, flapping birds, drifting balloons. Spawn density and scroll speed rise with distance.
- **HUD** — score, distance, rings, stars, hearts, fuel gauge, low-fuel warning and combo badge; altitude, speed and heading readouts.
- **Presentation** — parallax mountains and drifting clouds, a day cycle (dawn, noon, golden hour, sunset, dusk) driven by distance, engine trail particles, crash explosion.
- **Sound** — WebAudio only: a two-oscillator engine hum whose pitch follows speed, plus synthesized chimes for rings, stars and fuel and a thud for damage and crash. Starts after the first user gesture.
- **States** — TITLE, PLAYING, PAUSED, OVER. Start or restart with Enter or a click; P pauses; M mutes. Best score persists in `localStorage`.

## Demo modes (for screenshots, harmless in play)

- `?auto=1` — autopilot flies the game itself (attract mode).
- `?crash=1` — engine dead, plane drops (reaches the game-over screen).

## Verified

- `node --check game.js` — syntax clean, loads with no top-level errors.
- Played headlessly in Chromium for 30 s on autopilot: score 1,797, 472 m, 6 rings, 1 star, 3 hearts kept. Ring collection, combo, fuel drain and hazard logic all confirmed live.
- Crash demo reaches the game-over screen with reason, score, distance and restart prompt.
- Loads and plays from `file://` with no server.
