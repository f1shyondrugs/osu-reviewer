# osu-reviewer

**osu! Trainer und Replay-Analyse für osu!lazer und osu!stable.** Die App zeigt die Map, die du gerade spielst, live auf einem zweiten Monitor oder als Overlay. Nach jedem Play erklärt sie dir, was du falsch gemacht hast: Overflick, Timing, Sliderbreaks und verpasste Noten.

*English: Live beatmap view (second monitor or click-through overlay) plus automatic replay analysis (overflick / underaim, timing bias, slider breaks, miss causes) for osu!standard. The UI is in German.*

![Fortschritt](docs/fortschritt.png)

## Funktionen

| | |
|---|---|
| **Live-Fenster** | Circles, Slider, Approach Circles und Combo-Zahlen laufen synchron zur Musik. Zwischen den Objekten zeigt eine Linie den idealen Weg, ein Ghost-Cursor fährt ihn ab. Dazu gibt es eine Timing-Leiste und eine Hidden-Vorschau (Objekte blenden wie mit HD aus). |
| **Overlay** | Durchsichtig und klick-durchlässig über dem Spielmonitor. Es nimmt osu! nie den Fokus. Lässt sich über einen Rahmen, X/Y-Versatz und Skalierung kalibrieren. |
| **Replay-Analyse** | Öffnet sich nach jedem Play automatisch, auch nach Fails. Zeigt die größten Fehler mit klickbaren Beispielen und einen Replay-Viewer mit deinem Cursor, deinen Klicks und der Ideallinie. Dazu Diagramme zu Overflick, Timing und Sprungweite. |
| **Fortschritt** | Zeigt über alle Plays, ob dein Timing (Versatz, Unstable Rate), Aim (Landepunkt bei Sprüngen), Accuracy, Misses und Sliderbreaks besser werden. Jeder Punkt ist ein Play, die Linie der gleitende Durchschnitt. Ein Trend-Badge vergleicht das letzte Drittel deiner Plays mit den davor. |
| **Maps** | Karten mit Cover, Sterne-Badge in osu!-Farben, Status, Versuchen, bestem Rang und einer Mini-Kurve. Ein Klick zeigt alle Versuche auf der Map, die Fortschritts-Kurven und eine Heatmap der Stellen, an denen du über alle Versuche die meisten Fehler machst. |
| **Replays** | Alle Plays als Liste, sortierbar und durchsuchbar. |
| **Erkennung** | Die gespielte Map kommt automatisch über [tosu](https://github.com/tosuapp/tosu). Mods wie HR, DT/NC, HT, EZ und MR werden berücksichtigt. |

### Was die Analyse erkennt

- **Overflick oder Underaim:** wo du bei Sprüngen relativ zur Kreismitte klickst, aufgeteilt nach Sprungweite und Richtung. Außerdem, ob du über das Ziel hinausfliegst und zurückkorrigierst.
- **Timing:** mittlere Abweichung (früh oder spät) und Unstable Rate, getrennt nach Streams und Sprüngen, je Taste und für erste und zweite Hälfte.
- **Ursache jedes Miss:** daneben geklickt, Note übersprungen, viel zu früh, Notelock, zu spät oder nicht geklickt (auch wenn der Cursor schon auf dem Kreis war).
- **Slider:** zu früh losgelassen, aus dem Ball gerutscht, Sliderende verpasst.
- **Übungsstellen:** die Abschnitte der Map mit den meisten Fehlern.

Die Analyse spielt dein Replay mit den Regeln von osu!lazer nach: Hit-Windows, Notelock und Slider-Tracking. Das Ergebnis wird mit lazers eigener Wertung abgeglichen. Bei 8 echten Replays stimmten die Misses exakt überein, bei 300/100/50 gab es höchstens 1 Abweichung (Spinner werden nicht bewertet).

![Map-Ansicht](docs/map.png)

![Maps](docs/maps.png)

![Replay-Analyse](docs/analyse.png)

![Fenster](docs/fenster.png)

## Installation (Windows)

1. [Node.js](https://nodejs.org) installieren, dann im Repo-Ordner `npm install` ausführen. Das lädt Electron.
2. tosu holen: `powershell -ExecutionPolicy Bypass -File tools\setup-tosu.ps1`. Das Skript lädt die aktuelle Windows-Version nach `tosu\` und prüft die SHA-256-Summe.
3. `start.cmd` doppelklicken oder `npm start` ausführen. `osu! Reviewer.cmd` öffnet direkt die Übersicht (Fortschritt, Maps, Replays).

Die App startet tosu selbst, wenn es noch nicht läuft, und beendet es danach wieder. Beenden kannst du sie über das Tray-Symbol.

## Hotkeys

| Taste | Funktion |
|---|---|
| `Ctrl+Alt+W` / `Ctrl+Alt+O` | Fenster / Overlay an oder aus |
| `Ctrl+Alt+A` | Analyse des letzten Plays an oder aus. Die Übersicht öffnest du über das Tray-Menü („osu! Reviewer öffnen“). |
| `Ctrl+Alt+D` / `Ctrl+Alt+Shift+D` | Fenster / Overlay auf den nächsten Monitor |
| `Ctrl+Alt+P` / `Ctrl+Alt+I` | Pfade / Hidden-Vorschau |
| `Ctrl+Alt+Bild↑` / `Bild↓` | Offset ±5 ms |

Im Analyse-Fenster:

| Taste | Funktion |
|---|---|
| `Leertaste` | Abspielen oder Pause |
| `←` / `→` | 1 s zurück oder vor (mit Shift: 5 s) |
| `N` / `P` | nächster oder vorheriger Fehler |
| `1` / `2` / `3` | Geschwindigkeit ¼×, ½×, 1× |

Replays (`.osr`) kannst du auch per Drag & Drop ins Analyse-Fenster ziehen.

## Hinweise

- **Overlay:** Stell osu! auf *Borderless*. Im exklusiven Vollbild kann Windows das Overlay verdecken.
- **Datenzugriff:** Die App liest nur. Replays und Beatmaps kommen aus lazers Dateispeicher (`%APPDATA%\osu\files`) bzw. bei osu!stable aus `Data\r` und `Songs`.
- **Online:** Cover kommen von `assets.ppy.sh`, Sterne und Map-Status von der öffentlichen Beatmapset-Seite auf `osu.ppy.sh`. Beides wird lokal zwischengespeichert, jede Map wird nur einmal abgefragt. Abschalten kannst du das über das Zahnrad (dann gibt es lokale Hintergründe oder generierte Banner). Replays und Spieldaten verlassen den PC nie.
- **Ranked:** Overlay und Fenster sind Übungshilfen. Schalte sie bei Ranked-Plays aus. Die Nutzung erfolgt auf eigene Verantwortung.

## Entwicklung

```bash
npm test                                   # Selbsttest mit synthetischem Replay (LZMA, Wertung, Fehlererkennung)
node test/analyze-cli.js <ordner>          # Ordner mit .osr + <beatmap-md5>.osu analysieren
python3 test/make-fixture.py               # Test-Replay neu erzeugen
```

| Datei | Aufgabe |
|---|---|
| `app/main.js` | Fenster, Overlay, Tray, Hotkeys, tosu-Anbindung |
| `app/renderer.js` | Live-Ansicht |
| `app/parser.js` | Beatmap-Parser (Kurven, Stacking, Ticks) |
| `app/replay.js` | `.osr`-Leser mit eigenem LZMA-Decoder |
| `app/analysis.js` | Nachspielen nach lazer-Regeln und Fehleranalyse |
| `app/analysis-ui.js` | Replay-Detailansicht (Viewer, Tipps, Diagramme) |
| `app/ui/hub.js` | Übersicht: Fortschritt, Maps, Map-Detail, Replays, Zusammenfassungen |
| `app/ui/charts.js`, `app/ui/util.js`, `app/ui/hub.css` | Diagramme, osu!-Farben (Sterne, Ränge, Mods), Animationen, Styles |
| `app/library.js` | Findet Replays und Maps und erkennt neue Replays |
| `app/online.js` | Cover-Cache (`reviewer://`), Map-Infos, Speicher für Zusammenfassungen |

## Danksagung

- [tosu](https://github.com/tosuapp/tosu) liefert den Spielzustand. Es ist nicht im Repo enthalten.
- Die Wertungsregeln folgen [osu!lazer](https://github.com/ppy/osu) (MIT).
- Der LZMA-Decoder ist eine Portierung der Referenz `LzmaSpec.cpp` aus dem LZMA SDK (Public Domain).
- Die Icons stammen von [Lucide](https://lucide.dev) (ISC-Lizenz, Hinweis in `app/ui/icons.js`).
- Cover und Map-Infos stammen von [osu!](https://osu.ppy.sh) und gehören den jeweiligen Mappern bzw. ppy.

Lizenz: [MIT](LICENSE)
