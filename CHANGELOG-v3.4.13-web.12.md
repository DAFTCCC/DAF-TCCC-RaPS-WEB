# v3.4.13-web.12 — Dashboards, sign-in, and admin (unslop, stage 4 of 4)

Follows the unslop method by Damir Sokolovsky (github.com/heydamir/unslop,
CC BY 4.0). Data, permissions, and calculations are unchanged.

- **Missed Trends is the dashboards' focal point.** Most-missed criteria are a
  ranked list with one thin bar per criterion. The top miss carries the accent
  and the rest stay neutral, so the biggest gap reads first. Each row gives
  the miss rate, how many were graded, and the main cause with a suggestion.
- **Fixed:** the three summary figures (first-attempt pass rate, retest
  recovery, awaiting retest) ran together on one line. Each is now a label,
  a large number, and what it is out of.
- **Fixed:** the grading-consistency table pushed the dashboard sideways on
  phones. It now scrolls inside its own frame.
- Pass rate by month uses month names. Only the latest month is highlighted.
  Calibration flags are quiet text with a dot.
- **Plain copy.** Removed "Supabase" and "Row Level Security" from the safety
  screen, dashboards, sign-in, and admin messages. The safety headings and
  sign-in labels are in sentence case ("Training use only", "No PHI or CUI",
  "Works offline", "RaPS account"). The sign-in intro is shorter.
- Sentence case for the dashboard, admin, and sign-in buttons and headings.
- The CRITICAL tag looks the same everywhere: red text on a soft red tag.
- No database or server change. Server messages are unchanged.
