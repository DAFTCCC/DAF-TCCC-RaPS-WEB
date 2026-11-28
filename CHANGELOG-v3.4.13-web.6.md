# v3.4.13-web.6 — Tablet grading layout

Based on instructor feedback from grading on an iPad. Every change applies on
every browser and screen size: phone, tablet, and laptop.

- **Grading rows.** The criterion text is larger (18–19 px). Pass, Fail, and NT
  are compact outlined buttons that fill with color only when selected. On
  screens 700 px and wider (tablets, laptops), the text sits on the left and the
  buttons on the right. On phones, the buttons stay below the text. Every button
  is still at least 44 px tall. Mark moment sits under the buttons on wider
  screens.
- **CRITICAL tag first.** It appears before the criterion text as a softer tag,
  so it no longer competes with a selected FAIL.
- **Tap again to clear.** Tapping the selected grade again removes it. The
  event log records the clear, Undo restores the grade, and the next sync
  removes the result from the server. A FAIL forced by a missed timing standard
  cannot be cleared this way. Clearing a FAIL that has coaching notes asks
  first.
- **New Class form.** Date fields use the same height, width, and alignment as
  the fields beside them in every browser (iPad Safari drew them shorter and
  centered). The default class date is the device's calendar day. It had used
  UTC, so evening classes defaulted to the next day. The same fix applies to the
  server event date fallback, the class end date, and the management export
  filename.
- **Scenario Applicability.** New instructions. Select all and Clear all, with
  a running count. Named scenario profiles saved on this device, per tier: save
  the current selection, load it into another class, or delete it. Loading
  fills the checklist only; Apply to Class saves it. Items no longer in the
  curriculum are skipped with a message. A locked class can still be saved as a
  profile.
- Daylight display matches the new layout.
- No database or server change.
