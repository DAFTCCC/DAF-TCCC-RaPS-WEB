# v3.4.13-web.11 — Grading screen (unslop, stage 3 of 4)

Follows the unslop method by Damir Sokolovsky (github.com/heydamir/unslop,
CC BY 4.0). Grading rules, layout, and controls are unchanged.

- **The lane clock is the focal point.** Larger tabular figures on tablets and
  laptops, in neutral text until a standard is met (green) or missed (red).
  Before, every clock was green, even at 00:00.
- **Signature detail: phase codes as key-tags.** CUF, TFC, M, A, R… appear as
  small monospace tags in the phase header and the bottom bar.
- **Readable phase titles.** "H — HYPOTHERMIA TREATMENT AND PREVENTION" reads
  "Hypothermia treatment and prevention" beside its H tag. Acronyms (CUF, DAF,
  MACE, IED-HEADS) keep their capitals.
- **Sentence case.** Timer buttons (Start, Pause, Admin hold, End, Stop),
  timer status (Standard met, Ready / incomplete), Observe / Review, the
  header figures (Elapsed, Critical fails, Unresolved), and the attempt status
  (Finalized · awaiting sync). PASS / FAIL / NT and CRITICAL keep their
  capitals.
- Admin hold and Next / reset are quiet buttons. Start, Stop and End keep their
  meaning colors.
- Phones: Review observations stays beside Observe / Review after a grade
  instead of dropping below the save message.
- The responsive test now checks that phase tabs use the monospace font and
  every other control uses the body font.
- No database or server change.
