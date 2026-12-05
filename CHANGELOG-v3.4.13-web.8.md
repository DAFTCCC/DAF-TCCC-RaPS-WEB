# v3.4.13-web.8 — Glove mode, Quick Find, wide layout

Three more changes for grading while watching a live scenario. Every change
applies on every browser and screen size.

- **Glove mode.** A Gloves toggle in the grading header, remembered on the
  device. PASS / FAIL / NT grow to 60 px with 14 px gaps between them. Timer,
  mode, navigation, and phase-bar buttons grow to 54–56 px. Works with dark and
  Daylight display.
- **Quick Find.** A Find button in the phase toolbar, or press **/** on a
  keyboard. Type a keyword or ID, or tap a topic (Tourniquet, Airway,
  Breathing, Hypothermia, TCCC card, Evacuation, and others present in the
  tier). Tap a result, or press Enter for the first one, to jump to that
  criterion in its phase. The criterion flashes and the keyboard focus lands on
  its PASS button. A criterion hidden as NT is revealed. Results show the
  phase, CRITICAL, and the current grade. Typing "/" in a note does not open
  Find.
- **Two columns on wide screens (1100 px+: iPad landscape, laptops).** The
  timers and running timers sit in a left column that stays on screen while the
  checklist scrolls on the right. Narrower screens keep the single column.
- On phones the back button shows as an arrow ("Back to roster" for screen
  readers) and Daylight display reads "Daylight", so the header stays one row.
- Fixed "5 unresolved criteriona" to "criteria".
- No database or server change.
