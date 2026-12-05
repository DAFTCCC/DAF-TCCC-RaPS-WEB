# v3.4.13-web.9 — Design foundation (unslop, stage 1 of 4)

The first of four design passes that follow the unslop method by Damir
Sokolovsky (github.com/heydamir/unslop, CC BY 4.0): find the signs of
generated-looking UI, set a direction from the product, then fix one layer at a
time. Direction for RaPS: steady, exact, plain-spoken; near-neutral surfaces;
color only where it means something (the lane clock, PASS / FAIL, Missed
Trends).

This stage changes the shared foundation used by every screen. Screens,
features, and wording are unchanged; stages 2–4 handle each screen.

- **One color system.** 332 hard-coded colors became named roles: a near-neutral
  ink ramp (page, card, raised, hairline), three text roles (primary,
  secondary, muted), one accent, and toned semantic colors (pass, fail,
  warning). Daylight display swaps the values instead of overriding rules one
  by one.
- **No decorative effects.** Removed 25 gradients, the two color washes over the
  page, glows, 16 decorative drop shadows, and background blurs. The background
  photo stays, very faint.
- **Type.** Weights above 600 are capped at 600. Letter-spaced uppercase labels
  are sentence case (PASS / FAIL / NT and phase codes keep their capitals).
  Text that was 6–10 px is now 11–12 px.
- **Figures and focus.** Clocks and counts use tabular monospace figures. One
  visible focus ring for keyboard users. Buttons change color on hover and
  press without other motion.
- No database or server change.
