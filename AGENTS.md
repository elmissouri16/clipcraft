# AGENTS.md — working on ClipCraft

Guidance for AI coding agents (and humans) contributing to this repository.

## The originality rule

**Never copy another application's code, assets, icons, wording, or layout.**
Concept-level inspiration from other editors is allowed; every implementation,
asset, and text must be original work created for ClipCraft. If a change would
not be defensible as written-from-scratch, do not ship it.

The ClipCraft name and logo are the author's brand — they are not covered by
the MIT license grant and may not be used to brand another product.

## Working conventions

- **Never push unless the user explicitly tells you to push.** Completing or
  verifying a feature does not authorize a push. Keep commits local otherwise.
  This repo uses text-only snapshot pushes (binaries travel by other routes —
  ask before adding any binary file).
- **Never build/package an installer** (`.deb` / `.exe` / `.dmg`) unless Hamza
  explicitly says "build". Public releases are built by GitHub Actions from
  the `release/vX.Y.Z` branch; local packaging is for development checks only.
  Release builds exclude the bundled content pack — that difference lives in
  `scripts/prepare-release-config.cjs`, never edit the dev default in
  `package.json` to remove the pack.
- **Verify in the real app before claiming a feature works.** Drive the actual
  UI (the dev instance exposes a test harness), measure the result, and
  report failures as failures — with the reason, not a softened summary.
- **Test battery baseline (macOS, 2026-12-23):** 466 PASS / 3 FAIL of 469 suite
  files. The 3 failures are environment-only: `test-captions` (Windows-only),
  `test-assets` (needs `../asset-pack`) and `test-plugin-sdk-cli` (needs its
  packages in the npm cache). UI suites can miss the 5 second server start-up
  when several run at once: run a failing one alone before calling it a
  regression. A change that moves this number needs an explanation in the
  commit message.
- **UI tests stay invisible.** Test windows are transparent and never take the
  keyboard. Set `FVE_SMOKE_VISIBLE=1` only when someone wants to watch.
- **One editor on the tree at a time.** Perf, crop and UI workstreams do not
  edit the tree concurrently; coordinate through the maintainer.
- **Numbers come from disk.** Any benchmark or verification figure you cite
  must be re-read from its evidence file in the same step that cites it.

## Layout

- `src/app/` — application shell, project loading and shared app UI.
- `src/features/` — renderer features: agent, audio, effects, export,
  inspector, library, preview, recording, templates, text and timeline.
- `src/components/ui/` — reusable UI controls; `src/state/` — project/history
  reducer; `src/styles/` — application and frame-inspection styles.
- `electron/main.cjs` and `electron/preload.cjs` — process entry points.
  Services live in `electron/{agents,audio,export,library,media,project,recording,system}/`.
  Pack feeds remain host-gated; the renderer never supplies URLs. There is no updater:
  releases are published on the repository's Releases page and About links there.
- `tests/unit/<feature>/` — standalone Node suites; `tests/smoke/` — Electron
  UI checks; `tests/fixtures/` — test-only executable and service fixtures.
- `scripts/` — development, validation and content-maintenance commands.
- `docs/` — `guide/` (user handbook), `sdk/` (plugin tutorials and API
  reference), contributor references in `architecture/`, `agents/`, `design/`
  and `contributors/`, dated records in `history/`, and the offline site
  generator in `reader/`. Screenshots come from `scripts/docs-screenshots.cjs`. Read `docs/architecture/project-structure.md`
  before adding a new module. Run `npm run test:structure` after moving files.
- `shared/` — LUTs, provider presets, UI dictionaries and shared data.
