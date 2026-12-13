<p align="center"><img src="docs/icon.png" width="96" height="96" alt="osu! Reviewer logo"></p>

<h1 align="center">osu! Reviewer</h1>

<p align="center"><b>See why you miss.</b><br>
After every osu! play it shows you each mistake – where you clicked, how early or late you were, where you overflicked – and what to practise next.</p>

<p align="center">
  <a href="https://osu.f1shy312.com"><b>Website &amp; download</b></a> ·
  <a href="https://github.com/f1shyondrugs/osu-reviewer/releases">All releases</a> ·
  <a href="#faq">FAQ</a>
</p>

<p align="center">
  <a href="https://github.com/f1shyondrugs/osu-reviewer/actions/workflows/ci.yml"><img src="https://github.com/f1shyondrugs/osu-reviewer/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/f1shyondrugs/osu-reviewer/releases"><img src="https://img.shields.io/github/v/release/f1shyondrugs/osu-reviewer?include_prereleases&label=version&color=ff66ab" alt="version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ff66ab" alt="MIT"></a>
</p>

![The replay viewer explains a miss right on the playfield](docs/walkthrough.webp)

## What it does

- 🎯 **Explains every mistake** – plays the moment before it, rewinds and stops right at the mistake.
- 📈 **Shows if you get better** – timing, aim, accuracy, misses and slider breaks over all your plays.
- 🏋️ **Plans your practice** – your 3 biggest problems, drills and fitting training maps.
- 🖥️ **Live view & overlay** – the map you play, in sync, on a second monitor or over the game.

Free, open source, for **osu!lazer**. Runs on Windows, Linux and macOS.

## Get started

1. **Download** the version for your system from [osu.f1shy312.com](https://osu.f1shy312.com) (or [GitHub releases](https://github.com/f1shyondrugs/osu-reviewer/releases)).

   | System | File | Note |
   |---|---|---|
   | Windows | `…-setup-win-x64.exe` | one click install · or `…-portable-win-x64.exe` without install |
   | Linux | `…-linux-x86_64.AppImage` | `chmod +x`, then start it (tosu included) |
   | Linux (Flatpak) | `…-linux-x86_64.flatpak` | `flatpak install --user <file>` · live view needs tosu running on your system |
   | macOS | `…-mac-arm64.dmg` (Apple Silicon) / `…-mac-x64.dmg` (Intel) | no live view on macOS (see FAQ) |

   **Linux, live view:** some distros (Arch, Ubuntu …) stop tosu from reading osu!'s memory. The Live tab then shows an **Allow live view** button (asks for your password once).

2. **Start it, then play osu! as usual.** It runs in the background and never takes focus from the game.
3. **After every play you pass** the analysis opens – on your second monitor if you have one. osu!lazer keeps no replay of a fail unless you save it on the fail screen.

**Optional, in the gear menu:** a small **PP counter** on top of osu! (in song select what the map is worth at 95–100 %, while playing 100/50/miss and pp). The Practice tab has a plan from your own plays (**For you**) and the basics like aim, alternating and streams (**General**).

> The builds are not signed. Windows: “More info” → “Run anyway”. macOS: right-click the app → Open.

## Features

### Every mistake, explained

Press **N** for the next mistake. The viewer plays the lead-up, rewinds and freezes at the exact moment:
where you clicked vs. the circle, how many ms early or late (with the hit windows), your cursor path before and after,
and the reason – *clicked next to it, too early, notelock, not clicked, slider released…*

![Mistake walkthrough](docs/mistake.webp)

Also in the viewer: the map background, the music, your clicks as sounds, live accuracy / combo / 300-100-50-miss counts,
break countdowns, smooth zoom into the gameplay (mouse wheel) and a zoomable timeline. Everything is adjustable:

![Viewer settings](docs/settings.webp)

### Are you getting better?

Every dot is a play, the line is the trend. Hover a trend icon to see before vs. now and how much you improved.

![Progress](docs/progress.webp)

### A practice plan made for you

Your 3 biggest problems from the last 25 plays, with short drills and 8 training maps each. The maps come from
more than 3,600 community-recommended maps and are measured by the app (jump share, streams, sliders, OD, AR, length).
One click imports a map into osu!; “Other maps” shows the next ones.

![Practice](docs/practice.webp)

### Maps → difficulties → attempts

All maps you played, with covers and star ratings. Open one to see every attempt, charts for that difficulty
and a heatmap of where you keep making mistakes.

![Maps](docs/maps.webp)
![Map detail](docs/map.webp)

### Live view & overlay

The map you are playing, in sync: circles, sliders, the ideal path between notes and a Hidden preview.
As a tab, on a second monitor, or as a click-through overlay. Great for learning a map.

<p><img src="docs/live.webp" width="49%" alt="Live view"> <img src="docs/overlay.webp" width="49%" alt="Overlay"></p>

### Discord status

Optional: your Discord profile shows the map you play or analyse (map cover, stars, accuracy, combo), with your grade (SS, S, A … F) as the small icon – hover it for accuracy, [300/100/50/miss] and pp,
with a **Get osu! Reviewer** button and – if the map exists on osu.ppy.sh – a **Get map** button. Turn it off in the settings (gear icon).

## Keys

| Where | Key | Action |
|---|---|---|
| Replay | `Space` | play / pause |
| Replay | `N` / `P` | next / previous mistake (walkthrough) · `R` replay it |
| Replay | `←` `→` | 1 s back / forward (with Shift: 5 s) |
| Replay | `1`–`4` | speed ¼×, ½×, ¾×, 1× |
| Replay | mouse wheel, `+` `-` `0`, `F` | zoom into the gameplay, reset, follow your cursor |
| Replay | `M` | music on / off |
| Anywhere | `Ctrl+Alt+A` | open the analysis of your last play |
| Anywhere | `Ctrl+Alt+W` / `Ctrl+Alt+O` | separate live window / overlay |
| Anywhere | `Ctrl+Alt+PageUp` / `PageDown` | live view offset ±5 ms |

You can also drop an `.osr` replay into the window.

## FAQ

**Is this allowed? Can I get banned?**
osu! Reviewer only *reads*: your replay files, and for the live view the game state through [tosu](https://github.com/tosuapp/tosu) – the tool streamers use for overlays. It never touches input or gameplay. Still: keep the overlay off in ranked plays, it is a practice tool. Use at your own risk.

**Which osu! version?**
Made for osu!lazer. The analysis replays your play with lazer's rules (hit windows, notelock, slider ticks and ends) and was checked against lazer's own results: misses matched exactly on all test replays.

**Does it upload my replays?**
No. Everything stays on your PC. Optional online extras: map covers and star ratings from osu.ppy.sh, training-map downloads from beatmap mirrors, the GitHub star count. Turn them off with *Load covers & star ratings* in the settings.

**Why no live view on macOS?**
The live view needs tosu, and tosu has no macOS version. Replay analysis, progress, practice and maps work.

**The music does not play in a replay.**
The reviewer learns where a map's music is when you select that map in osu! while the reviewer is running. Select the map once in song select.

**Video or storyboard?**
osu!lazer does not expose them to other programs, so the viewer shows the background image instead.

<details>
<summary><b>For developers</b></summary>

Run from source (Node 22):

```bash
npm install
powershell -ExecutionPolicy Bypass -File tools\setup-tosu.ps1   # Windows: downloads tosu for the live view
bash tools/setup-tosu.sh                                           # Linux
npm start                                                          # or start.cmd / ./start.sh
```

Tests and builds:

```bash
npm test                         # self-test with a synthetic replay (LZMA, judgements, mistake detection)
node test/electron-smoke.js      # starts the real app against a fake lazer folder
npx electron-builder             # local build; release builds run on GitHub Actions for tags v*
```

| File | Purpose |
|---|---|
| `app/main.js` | windows, overlay, tray, hotkeys, tosu connection, Discord status |
| `app/renderer.js` | live view (tab, separate window, overlay) |
| `app/parser.js` | beatmap parser (curves, stacking, ticks) |
| `app/replay.js` | `.osr` reader with its own LZMA decoder |
| `app/analysis.js` | replays a play with lazer's rules, finds mistakes, live stats |
| `app/analysis-ui.js` | replay viewer (walkthrough, zoom, sound, timeline, tips, charts) |
| `app/ui/hub.js`, `app/ui/*.css` | the reviewer: progress, maps, replays, navigation |
| `app/practice.js`, `app/ui/practice-ui.js`, `app/data/practice-maps.json` | practice plan and the curated training-map list |
| `app/library.js`, `app/online.js`, `app/discord.js` | replay/map library, cover cache & media, Discord IPC |
| `tools/build-practice-db.js` | rebuilds the training-map list (slow on purpose: max. 1 request/s per host) |
| `.github/workflows/` | CI on Windows/Linux/macOS, release builds |

Discord status uses the application id from `OSU_REVIEWER_DISCORD_ID` (or the built-in one).
</details>

## Credits

- [tosu](https://github.com/tosuapp/tosu) provides the live game state (bundled in the Windows and Linux builds).
- Judgement rules follow [osu!lazer](https://github.com/ppy/osu) (MIT).
- LZMA decoder: port of `LzmaSpec.cpp` from the LZMA SDK (public domain).
- Icons by [Lucide](https://lucide.dev) (ISC).
- Training-map recommendations: [osucatalog](https://osu.maselabs.com/maps) style lists and community spreadsheets from r/osugame and the osu! forum.
- Covers and map info belong to their mappers and [ppy](https://osu.ppy.sh). Not affiliated with osu! or ppy Pty Ltd.

License: [MIT](LICENSE)
