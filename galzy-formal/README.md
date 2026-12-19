# Galzy formal verification models

- `models/` — tla-ts `.tla.ts` models (8). On tla@0.0.22 + Node v25.6.1 they all fail with TlaStackLimitError (exit 255); kept for rerun after upstream fix.
- `tla/` — equivalent `.tla` + `.cfg` separate models (8). These produced the report results.
- `output/` — raw checker output per model.
- `tools/` — unpacked tla@0.0.22 package (not committed; reproduce with `npm pack tla` or use `npx tla`).

Reproduce a passing/failing check:
`npx tla galzy-formal/tla/TaskLifecycle.tla -config galzy-formal/tla/TaskLifecycle.cfg -deadlock`
