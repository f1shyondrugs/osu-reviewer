# osu-reviewer

**osu! Reviewer – live beatmap view and replay analysis for osu!lazer and osu!stable, on Windows, Linux and macOS.**
It shows the map you are playing live (in the app, in a separate window on a second monitor, or as a click-through overlay)
and after every play it tells you what went wrong: overflick, timing, slider breaks and missed notes – and whether you are getting better.

![Progress](docs/progress.png)

## Features

| | |
|---|---|
| **Live** | Circles, sliders, approach circles and combo numbers in sync with the music, the ideal path between objects with a ghost cursor, a timing bar and a Hidden preview. Available as a tab, as a separate window (e.g. second monitor) and as a click-through overlay that never takes focus from osu!. |
| **Progress** | Is your timing (offset, unstable rate), aim (jump landing), accuracy, misses and slider breaks getting better? Every dot is a play, the line is the moving average. Hover a trend icon for before/after values and how much you improved; hover a dot for the play with its map banner. Fits on one screen. |
| **Practice** | A training plan from your last 25 plays: your top 3 weaknesses with the evidence, drills, a button that opens your worst replay for it, and 8 training maps around your level per weakness. The maps come from a curated list (`app/data/practice-maps.json`) of community recommendations – osucatalog style lists, jump/stream/accuracy spreadsheets from r/osugame and the osu! forum, mappools sorted by skillset – and every difficulty is measured by the app's own map analysis (jump share, streams, sliders, OD/AR, length), so it really trains that skill. “Other maps” pages through the list; one click downloads and imports a map into osu!. |
| **Maps → difficulty → replays** | Beatmap cards with cover, status and star-coloured difficulty dots. Click a map, pick a difficulty and see all attempts, progress charts for that difficulty and a heatmap of where you make mistakes across all attempts (click it to jump into the replay). |
| **Replay analysis** | Opens automatically after every play (fails too): your biggest problems with clickable examples and charts for overflick, timing and jump distance. The replay viewer shows your cursor, clicks and the ideal path over the dimmed map background, with live accuracy, 300/100/50/miss counts, combo and max combo, breaks with their countdown and the map's countdown. **Mistake walkthrough** (N / P): plays the lead-up, rewinds to the exact moment and explains it – where you clicked vs. the circle, how early/late inside the hit windows, the cursor path before and after. Music plays in sync (for maps you selected in osu! while the reviewer was running), optionally with your clicks and perfect hitsounds; the timeline zooms smoothly with the mouse wheel. |
| **Detection** | The current map comes automatically from [tosu](https://github.com/tosuapp/tosu). Mods such as HR, DT/NC, HT, EZ and MR are taken into account. |

### What the analysis detects

- **Overflick or underaim:** where you click on jumps relative to the circle centre, by jump distance and direction, plus overshoot-and-correct movements.
- **Timing:** average offset (early/late) and unstable rate, split into streams vs. jumps, per key and first vs. second half.
- **The cause of every miss:** clicked next to it, skipped a note, way too early, notelock, too late, or not clicked (even with the cursor on the circle).
- **Sliders:** released too early, slipped out of the ball, missed slider ends.
- **Parts to practise:** the sections of the map with the most mistakes.

The analysis replays your play with osu!lazer's rules (hit windows, notelock, slider tracking) and checks the result against lazer's own judgements.
On 8 real replays the misses matched exactly and 300/100/50 differed by at most 1 (spinners are not rated).

![Practice](docs/practice.png)

![Map](docs/map.png)

![Replay analysis](docs/analyse.png)

## Installation

[![CI](https://github.com/f1shyondrugs/osu-reviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/f1shyondrugs/osu-reviewer/actions/workflows/ci.yml) – every push is tested on Windows, Linux and macOS (self-test + the real app starting and analysing a replay).

You need [Node.js](https://nodejs.org) and, for the live view, [tosu](https://github.com/tosuapp/tosu).

| | Windows | Linux | macOS |
|---|---|---|---|
| 1. Electron | `npm install` | `npm install` | `npm install` |
| 2. tosu (live view) | `powershell -ExecutionPolicy Bypass -File tools\setup-tosu.ps1` | `bash tools/setup-tosu.sh` | – (tosu has no macOS build) |
| 3. Start | `start.cmd` (overview: `osu! Reviewer.cmd`) | `./start.sh` (overview: `./start.sh --open-hub`) | `./start.sh` |

The app starts tosu itself when it is not running and stops it again on exit. Closing the reviewer window quits the app; the tray icon has the rest.

| Feature | Windows | Linux | macOS |
|---|---|---|---|
| Replay analysis, progress, practice, maps, replays | ✓ | ✓ | ✓ |
| Live tab / separate live window | ✓ | ✓ (tosu) | – |
| Click-through overlay | ✓ | ✓ on X11, limited on Wayland | – (needs live data) |
| Global hotkeys | ✓ | ✓ on X11, depends on the compositor on Wayland | ✓ (Ctrl+Option) |

osu!lazer data is found automatically: `%APPDATA%\osu` (Windows), `~/.local/share/osu` or the Flatpak folder (Linux), `~/Library/Application Support/osu` (macOS), including a data folder moved in the game settings. A custom location can be set with the environment variable `OSU_REVIEWER_OSU_DIR`.

**Linux notes:** tosu reads osu!'s memory – if it cannot attach, start it once with `sudo` or allow ptrace (`sysctl kernel.yama.ptrace_scope=0`). If `.osz` files are not associated with osu!, the practice download shows the file in its folder so you can drag it into the game.

## Hotkeys

| Key | Action |
|---|---|
| `Ctrl+Alt+A` | Analysis of the last play on/off |
| `Ctrl+Alt+W` / `Ctrl+Alt+O` | Separate live window / overlay on/off |
| `Ctrl+Alt+D` / `Ctrl+Alt+Shift+D` | Live window / overlay to the next monitor |
| `Ctrl+Alt+P` / `Ctrl+Alt+I` | Paths / Hidden preview |
| `Ctrl+Alt+PageUp` / `PageDown` | Offset ±5 ms |

In the reviewer: `Space` play/pause, `←`/`→` 1 s (Shift: 5 s), `N`/`P` next/previous mistake (walkthrough), `R` replay the current mistake, `M` music on/off, `1`–`4` speed ¼×, ½×, ¾×, 1×, mouse wheel on the timeline to zoom (Shift/middle mouse to pan, double-click to reset); mouse wheel on the gameplay to zoom in where the mouse is (drag to move, `+`/`-`, `0` or double-click to reset, `F` to follow your cursor; mistakes are zoomed in automatically during the walkthrough), `Esc` back, `S` live view settings. Viewer options (sound, background dim, which mistakes, lead-up length …) are behind the sliders button next to the time.
Replays (`.osr`) can also be dropped into the window.

## Notes

- **Overlay:** set osu! to *Borderless*; Windows can cover the overlay in exclusive fullscreen.
- **Data access:** read-only. Replays and beatmaps come from lazer's file store (`%APPDATA%\osu\files`) or osu!stable's `Data\r` and `Songs`.
- **Online:** covers come from `assets.ppy.sh`, star ratings and map status from the public beatmap set page on `osu.ppy.sh`; training-map search, `.osu` files and downloads come from the [catboy.best](https://catboy.best) mirror. Everything is cached locally. Turn it off in the settings (then local backgrounds or generated banners are used). Your replays and play data never leave your PC.
- **Ranked:** the overlay and live views are practice tools. Turn them off for ranked plays; use at your own risk.

## Development

```bash
npm test                                   # self-test with a synthetic replay (LZMA, judgements, mistake detection)
node test/electron-smoke.js                # starts the real app against a fake lazer folder and checks the log
node test/analyze-cli.js <folder>          # analyse a folder with .osr + <beatmap-md5>.osu
python3 test/make-fixture.py               # regenerate the test replay
```

| File | Purpose |
|---|---|
| `app/main.js` | Windows, overlay, tray, hotkeys, tosu connection |
| `app/renderer.js` | Live view (tab, separate window, overlay) |
| `app/parser.js` | Beatmap parser (curves, stacking, ticks) |
| `app/replay.js` | `.osr` reader with its own LZMA decoder |
| `app/analysis.js` | Replays a play with lazer's rules and finds mistakes |
| `app/analysis-ui.js` | Replay detail view (viewer, tips, charts) |
| `app/ui/hub.js` | Reviewer: live, progress, maps → difficulties → attempts, replays, summaries |
| `app/ui/charts.js`, `app/ui/util.js`, `app/ui/hub.css` | Charts, osu! colours (stars, ranks, mods), animations, styles |
| `app/library.js` | Finds replays and maps, detects new replays |
| `app/online.js` | Cover cache (`reviewer://`), map info, summary store |
| `app/practice.js`, `app/ui/practice-ui.js` | Training-map picker (curated list, mirror search as fallback) and the Practice tab |
| `tools/build-practice-db.js`, `tools/practice-sources.json` | Rebuilds the curated training-map list from the recommendation sources (slow on purpose: max. 1 request/s per host) |

## Credits

- [tosu](https://github.com/tosuapp/tosu) provides the game state (not included in this repository).
- Judgement rules follow [osu!lazer](https://github.com/ppy/osu) (MIT).
- The LZMA decoder is a port of the reference `LzmaSpec.cpp` from the LZMA SDK (public domain).
- Icons by [Lucide](https://lucide.dev) (ISC, notice in `app/ui/icons.js`).
- Covers and map info come from [osu!](https://osu.ppy.sh) and belong to their mappers / ppy.

License: [MIT](LICENSE)
