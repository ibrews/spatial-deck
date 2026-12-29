# Presenter Tools

Spatial Deck has a full suite of presenter-facing tools: a floating popup with notes and timer, an inline drawer, a split view, a phone companion app, and mobile haptic alerts.

---

## Presentation Mode

The deck opens this way: no UI chrome, a clean audience-facing view. `H` brings the chrome back and hides it again; with `?edit` it starts visible.

---

## Stage Safety

What the deck does so a live talk survives the usual accidents:

| Accident | What happens |
|---|---|
| One click too many on the last slide | The slide stays. (`?loop` wraps, for a kiosk.) |
| Two fast clicks during an animation on a slide module | The first press finishes the animation, the next one advances, so a beat is never skipped. |
| One click too many inside a multi-step slide | `←` undoes the last step. Hand-written `slideSteps` need a `reset()` for this; without one `←` goes to the previous slide as before. |
| Clicker's blank button (`B` or `.`) | Black screen, videos on the slide pause. The next press only restores the slide. `W` or `,` is white. |
| Clicker's play button (`F5`) | Ignored while the talk clock runs. `Cmd/Ctrl+R` still reloads. |
| Page reload | Same slide, same step, clock still running. After edits, reload follows the slide by type and title. If it disappeared or the cut hides it, you land on the previous visible slide. A numbered link also skips hidden slides. You can still jump there deliberately from the presenter window. A screen you blacked out stays black until the next press. |
| Browser crash or closed tab | The next open offers "Resume at slide 12 · 23:10" for 20 seconds. Nothing happens unless you click it; starting to present dismisses it. Offered for 30 minutes after the talk's last sign of life. |
| Laptop dims mid-talk | The deck holds a screen wake lock while the clock runs (needs `https://`, `localhost` or `file://`). |
| Mouse cursor parked on the slide | Hidden after 2.5 seconds without movement. |

The clock starts on your first real advance from the cover, not when a deep link opens the deck on slide 12.

---

## Presenter Window (`N`)

Press `N` on the deck. A second window opens; drag it to your laptop screen and put the deck on the projector (`F` for
fullscreen).

| Part | What it tells you |
|---|---|
| Two previews | The live slide, and exactly what your next click does: the next *step* on this slide, or the next slide. Both are this same deck, laid out at the projector window's size, so they match what the audience sees. |
| Notes | Large, with `A−` / `A+` (or `-` / `+`). `↑` `↓` scroll. |
| Clock | Starts when you leave the cover, or press **Start**. **Reset** needs a second press. |
| Pace | "1:20 behind" or "On pace": your clock against the plan for the slide you are on, from the notes' length. |
| Ends | The wall-clock time you will finish, and how far that is over or under your slot. |
| Slot | Taken from `AGENDA.time`; type another number to change it. It is remembered per deck in this browser. |
| Strip | Every slide, as wide as its planned time, colored by chapter. White is where you are, the amber marker is where the clock says you should be. Click to jump. |

**Every key works in either window.** A clicker types into whichever window has focus, so the presenter window answers
the same keys as the deck: next, back, `B`, `W`, `Home`, `End`. `/` or `G` opens a slide picker (number or words) that
the audience does not see, which is the fast way back to a slide in Q&A.

If you reload the deck, the window reconnects by itself. If the deck stops answering for five seconds, it says so. It
works from `file://` too. On a very heavy deck, turn **Previews** off: they load the deck twice more.

---

## Rehearsing (the Timing page)

Start the clock, give the talk, then press **Timing** in the presenter window.

- Each run is a column: the time you spent on every slide next to the plan. The heading names the slides that ran longest over what their notes suggest.
- **Plan from this run** makes your real pace the plan. The strip, "behind" and "Ends at" then follow how you talk instead of a word count. A slide the run skipped keeps its own time.
- **Copy as a table** gives you Markdown for your notes.
- A run counts after one minute and three slides. Reloading earlier keeps the time already spent on each slide. The closing slide is left out, because questions happen there.
- Runs are matched by slide title, so adding or moving slides keeps them. Renaming a slide starts it afresh. They stay in this browser, 12 at most, and are saved every few seconds.

Where the plan comes from, first match wins: a run you chose, `secs` on the slide, the notes at 150 words per minute.

## Running Late

- **Shorter cut:** with `CUTS` in the deck, the menu next to Start shows when each cut would end if you switched now. Choosing one drops slides ahead of you only. Your slot does not change, and slides you have passed do not move.
- **One slide:** press `/`, then **Skip** beside it. **Keep** brings it back. The audience sees neither.

Both survive a reload. After an edit, the deck checks the cut again and follows skipped slides by type and title. Repeated titles are counted in order. How to mark slides for a cut: [Content Authoring](02-content-authoring.md#length-cuts).

---

## Inline Notes Drawer (`Shift+N`)

Press `Shift+N` to toggle a notes drawer that slides up from the bottom of the deck window. Good for single-screen setups where a popup isn't practical.

---

## Split Presenter View (`Shift+P`)

Press `Shift+P` to enter split view:
- The deck shrinks to the **top 58%** of the window
- The notes drawer **pins to the bottom 42%** (no overlap)
- Toggle off with `Shift+P` again

This is useful on a laptop where you want notes visible at all times without a second window.

---

## Phone Remote (`tools/present.py`)

```bash
python3 tools/present.py                                       # this repo's deck
python3 tools/present.py --html ~/Desktop/my-talk/index.html   # an offline folder, for example
```

1. The deck opens on this computer. Press `N` for the presenter window and move that window to your own screen.
2. Click **Phone** there and scan the code. The terminal prints the same address if you would rather type it.
3. Read and press on the phone. The clicker, the keyboard and the presenter window keep working next to it, and more than one phone can connect.

| Question | Answer |
|---|---|
| Which network? | Any network that lets the phone reach the laptop. Guest Wi-Fi often blocks that. Your phone's hotspot, with the laptop joined to it, does not depend on the venue and needs no data |
| What if it drops? | The phone turns red at the top and ignores presses until it receives fresh slide state. A double tap on Next while the screen is black or white only lifts the curtain. A press is never saved up and sent late |
| Who can control the deck? | This computer, and anyone who has the address from this run. The key is random and changes every time you start the tool. A phone cannot load `tools/`, dotfiles, credentials, or anything a symlink in the deck's folder points to elsewhere, so pictures linked in that way are missing from its **Previews**. It travels over plain http, so prefer your own hotspot to an open network |
| Two deck tabs open? | The phone follows the one opened last. Delayed updates from the previous tab are discarded. Go back to the other (click or press a key in it) and the phone follows that one |
| Does the phone stay awake? | Not by itself. Browsers allow that only over https, so set auto-lock to Never before you start |
| Slide pictures on the phone? | Off at first, because each one is a full copy of the deck. Turn **Previews** on if the phone can take it |
| Wrong address in the code? | Start again with `--ip 192.168.x.x`. The terminal lists the other addresses it found |

Use this for driving a talk. Use `?notes` (next section) to edit notes on the phone and sync them through a Google Sheet.

---

## Phone Speaker Companion (`?notes`)

Open `index.html?notes` on your phone (works over your local network or Tailscale) for a phone-optimized speaker view.

### What's on Screen

**Top bar:**
- ▶/⏸ — start/stop timer
- ⟲ — long-press to reset timer
- 🔓 — padlock clicker (see below)
- 📋 — toggle between script view and bullets view
- ✎ — edit current slide's notes
- ⋯ — settings drawer

**Bottom bar:**
- `←` / `→` — navigate slides
- Center thumbnail — current slide preview (after calibration)

### Padlock Clicker (Remote Advance)

When 🔒 (locked), tapping the padlock sends a "next slide" command to the main deck. This lets you advance your laptop presentation from your phone without a clicker device.

The relay works via a Google Sheet (see [Cloud Sync Setup](#cloud-sync-setup) below) — BroadcastChannel only works within the same browser, so a sheet relay handles cross-device communication.

### Calibration

The phone view shows a 160×90 thumbnail for the current slide. Thumbnails are generated by a calibration sweep:

1. Open ⋯ settings drawer
2. Tap **🔁 Calibrate Videos & Thumbs**
3. The deck runs through all slides, capturing thumbnails and video durations
4. Thumbnails are cached to `localStorage` and pushed to the Google Sheet

### Cloud Sync Setup

Without cloud sync, the `?notes` view works locally (notes edits stay on that device only).

To enable sync across devices:
1. Follow the setup guide at `tools/SETUP_NOTES_SYNC.md`
2. Create a Google Apps Script Web App bound to a Google Sheet
3. Drop a `notes-config.json` file at your repo root (gitignored):
   ```json
   {"gasUrl": "https://script.google.com/macros/s/YOUR_ID/exec", "deckId": "my-talk-2026"}
   ```
4. On first load, the `?notes` view auto-seeds the sheet from your SECTIONS notes

### Adaptive Pacing

The `?notes` view tracks your actual speaking pace by timing how long you spend on each completed slide. It adapts the WPM estimate (90–220 WPM floor/cap) and projects your finish time against a target.

To set a target finish time: ⋯ → **⏱ Set target finish**.

The `(over video)` marker in speaker notes tells the estimator that words after it are spoken concurrent with video — those words aren't counted toward talk length.

---

## Timing Estimator (Settings Slide)

The Settings slide shows total estimated duration. The formula:

| Note style | Rate |
|-----------|------|
| Bullet lines (starting with `-` or `•`) | ~20 seconds each |
| Prose sentences | ~150 words per minute |
| No notes | 30 seconds per slide |
| Multi-step slides | +5 seconds per step |

---

## Haptic Pacing Alerts (Mobile Only)

On mobile devices that support `navigator.vibrate`, Spatial Deck adds physical alerts:

| Alert | When | Vibration pattern |
|-------|------|------------------|
| Light pulse | Once per minute, when you're running >110% of estimated duration | 120ms |
| Hard double-pulse | Every 10 seconds during the final minute of the talk | 250ms–80ms–250ms |

These fire silently — no visual indicator, just the vibration. Desktop ignores them.

---

## Slide Search (`/` or `Cmd+F`)

Press `/` or `Cmd/Ctrl+F` to open the search overlay. Full-text search across all slide titles, subtitles, bullets, and taglines. Results show the slide type and jump to that slide on click.

---

## Slide Grid

Click the grid icon (top-right) to see all slides as thumbnails. From the grid:
- Click any thumbnail to jump to that slide
- `Ctrl/Cmd + Click` a thumbnail to hide/unhide it
- Hidden slides show at 30% opacity with a dashed border
