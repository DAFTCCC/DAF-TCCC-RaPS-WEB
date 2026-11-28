# v3.4.13-web.7 — Grade without scrolling

From the JBER field week: instructors watch and grade at the same time, so the
screen has to show what they need right away. Every change applies on every
browser and screen size.

- **The first criterion is on screen when a lane opens.** Before, it started
  about 870–990 px down, below the screen on phones, iPads held sideways, and
  laptops. Now the first criterion and its grade buttons are visible at
  390×844, 820×1180, 1180×820, and 1366×900. On a 375×667 phone the first
  criterion starts on screen. A new test enforces this for two tiers.
- **Timers side by side** from 560 px wide. On phones each timer is one row:
  name, clock, Start / Hold / End. The status line stays under each timer.
- **One phase bar.** The fixed bottom bar is the phase selector. Its copy inside
  the checklist card is hidden and stays in step for accessibility.
- **The next criterion is highlighted in place** with a blue edge, and the
  highlight moves as you grade. The separate Current focus box is still
  announced to screen readers.
- **Fewer rows above the checklist.** Review observations sits beside
  Observe/Review. On phones the standing hint is hidden and the save message
  ("… → PASS · saved on device", with Undo) appears after each change. Previous
  / Next are arrow buttons on phones. Status numbers read label-beside-value on
  phones. On wider screens the save and sync tags sit beside the student line.
- **Accurate connectivity line.** It said "reconnect to finalize", but offline
  finalization has worked since 3.4.13. It now reads "Online · finalized records
  sync to the server" or "Offline · grades and finalization save on this device
  until sync". On phones the routine Online line is hidden; Offline always
  shows.
- No database or server change.
