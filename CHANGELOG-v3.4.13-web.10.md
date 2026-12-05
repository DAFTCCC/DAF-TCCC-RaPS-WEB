# v3.4.13-web.10 — Home and class pages (unslop, stage 2 of 4)

Follows the unslop method by Damir Sokolovsky (github.com/heydamir/unslop,
CC BY 4.0). Content, features, and screen order are unchanged.

- **Home header.** The marketing-style hero (eyebrow, 60 px title, sales line,
  tech-stack version line) is now a compact app header: icon, product name,
  and one plain sentence about what it does. This also fixes the logo
  overlapping the eyebrow. The version moved to a quiet line at the bottom.
  The signed-in account bar sits under the header.
- **Plain copy.** Removed "Supabase", "Offline-first + … enterprise sync", and
  "Authentication, role/scope…" from the screens. Each area opens with one
  plain sentence instead of repeating the tab name in capitals. Buttons, card
  titles, and section headings use sentence case. Grading vocabulary (A1,
  PASS, FAIL, NT) and acronyms keep their capitals.
- **Class details.** Twenty bordered boxes became label–value rows. Empty
  fields read "Not set" in muted text. Stored values read as words ("Initial
  qualification", "Standard") instead of "initial" and "standard".
- **Status tags.** ACTIVE, LOCAL, GRADE LOCAL, FINALIZED · AWAITING SYNC and the
  rest are quiet sentence-case tags with one colored dot for the state. Fixed
  the unreadable amber "A1 IN PROGRESS" tag.
- **Offline Ready.** Line icons replace ✕ ⚠ ✓, with the state color on the
  left edge.
- **Destructive buttons** (Remove student, Delete class) are red text on a
  quiet button instead of a solid red block.
- No database or server change.
