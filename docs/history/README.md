# Project history

Dated records of how ClipCraft got here: retired designs, implementation passes, validation runs, audits and their raw evidence. They describe a particular snapshot and are **not** maintained as current documentation. For how things work today, start at the [contributor index](../contributors/README.md).

> [!NOTE]
> Benchmark and verification figures belong to the run that produced them. Re-read a figure from its evidence file before citing it, as the [contributor instructions](../../AGENTS.md) require.

## Retired plugin designs

These design records describe the retired command sandbox, specialized provider recipes and panel protocols. New executable plugins use the trusted Node contract above.

- [Sandboxed plugin command SDK](plugins/commands.md)
- [Custom plugin panels](plugins/panels.md) — isolated docked interfaces, read-only summary SDK, theme/focus contracts and failure recovery.
- [Plugin AI workflows](plugins/ai-workflows.md) — caption sharing, bounded chapter generation and host review.
- [Plugin caption translation](plugins/caption-translation.md) — enum inputs, source-track selection, side-by-side review and hidden translated tracks.
- [Plugin GIF export jobs](plugins/gif-export.md) — bounded local rendering, destination protection, cancellation and verified artifacts.
- [Plugin AI providers](plugins/ai-providers.md) — declarative services, scoped credentials, destination consent and host-owned requests.
- [Historical managed local tools/models](plugins/local-tools.md) — retired speech recipe; current implementations use ordinary Node extensions.
- [Picked media and destination jobs](plugins/media-jobs.md) — managed imports/process recipes and reviewed bounded HTTPS uploads.
- [Reviewed panel actions](plugins/panel-reviewed-actions.md) — host AI/caption review and verified path-free GIF receipts.
- [Historical native plugin controls](plugins/native-controls.md) — retired recipe toolbar actions and inspector drafts; use current Node registrations above.
- [Plugin UI actions](plugins/ui-actions.md) — declarative menu entries, selection conditions and host command controls.
- [Plugin edit transactions](plugins/edit-transactions.md) — atomic, permission-gated clip moves and trims.
- [Plugin editor context](plugins/editor-context.md) — permission-gated selection, playback and bounded timeline metadata.
- [Linked plugin split and trim](plugins/linked-edits.md) — explicit picture/audio partners and synchronized atomic edits.
- [Main-track plugin split and trim](plugins/main-ranges.md) — source continuity, explicit gaps and retained transition overlap.
- [Linked plugin reorder](plugins/linked-reorder.md) — explicit companion pairs, preserved offsets, transition policies and atomic sequencing.
- [Plugin source automation](plugins/automation.md) — fixed-duration speed, source-time curves and validated effect-slot editing.
- [Plugin static properties](plugins/properties.md) — typed text/style, picture geometry/opacity, volume/mute and edge fades.
- [Plugin clip lifecycle](plugins/lifecycle.md) — bounded creation/deletion/duplication, explicit track creation and placement.
- [Plugin ripple removal](plugins/ripple.md) — bounded clock removal, explicit free-clip/pair scope, gap and transition policies.
- [Main-track plugin reorder](plugins/main-reorder.md) — explicit gap/transition policies and atomic transactions.
- [Plugin permission and transaction review](plugins/transaction-review.md) — permission matrix, ordered mixtures, commit/revocation boundaries and bounded generated/app evidence.

## Plugin implementation and verification runs

These records describe particular development snapshots, platform runs and release checks.

- [Pre-alpha SDK defect followup](plugins/api-hardening.md) — resolved registration, replay, configuration, picker and view defects.
- [Author docs and packaged extension verification](plugins/authoring-packaged-followup.md) — current examples, packaged install/trust/Undo/views and cold restart.
- [Plugin API review, 2026-11-18](plugins/api-review.md) — defects found and fixed, what was added and what remains.
- [Creative expansion audit](plugins/creative-expansion.md): native pack authoring, project dependency recovery and six-item acceptance evidence.
- [Plugin usability expansion](plugins/usability-expansion.md): pack search/favorites/previews, reviewed preference migration, live rendering authoring and safe preview-cache cleanup.
- [Plugin implementation roadmap](plugins/roadmap.md)
- [Plugin production-readiness audit](plugins/production-readiness.md) — prioritized release blockers, evidence gaps and acceptance criteria; v1 remains on hold.
- [Plugin candidate release gate](plugins/release-readiness.md) — fixed-candidate full battery, integration fixes, artifact provenance and unresolved failures; production hold remains.
- [Reorganization validation](architecture/reorganization-validation.md)
- [Agent editing validation](agents/agent-editing-validation.md)
- [Agent loop reliability](agents/agent-loop-validation.md)
- [Extension discovery, lifecycle and fixture stabilization](plugins/extension-stabilization.md).
- [Portable package admission and live-library followup](plugins/extension-package-hardening.md).
- [Creative intake and macOS/Linux development verification](plugins/extension-platform-followup.md).
- [Native export reliability and lower-third example followup](plugins/extension-reliability-followup.md).
- [Bounded package work and SDK source capture](plugins/extension-resource-admission.md).
- [Native extension-view keyboard acceptance](plugins/extension-keyboard.md).
- [Closed extension-view package retention](plugins/extension-view-cleanup.md).
- [Native view layout and modal focus](plugins/extension-layout.md).
- [Normal-session observations and remaining retention limits](plugins/extension-normal-session.md).
- [Bounded private-session reuse and stable SDK payloads](plugins/extension-session-reuse.md).
- [Bounded SDK archive publication](plugins/extension-package-publication.md).
- [Archive boundaries, metadata and nested compression](plugins/extension-archive-limits.md).
- [Native encoder FIFO handoff and recovery](plugins/extension-fifo-handoff.md).
- [Combined full application regression and fixture corrections](plugins/extension-full-regression.md).
- [Fresh-cache SDK correction and Mac/Linux verification](plugins/sdk-cache-followup.md).
- [Self-contained ASAR worker and native view](plugins/extension-asar-views.md).
- [Unfinished gates skipped in the resumed pass](plugins/extension-unfinished.md).
- [Remote SDK matrix, installed-app acceptance and release automation](plugins/remote-acceptance.md).
- [Bounded inventory recovery enumeration](plugins/extension-recovery-bounds.md).
- [Native-media ASAR paths and decoded exports](plugins/extension-native-media-paths.md).
- [Preview/preference read bounds and final local plugin selection](plugins/extension-storage-bounds.md).

## Editor, agent and architecture records

- [Everyday agent editing capabilities](agents/agent-capability-expansion.md): completion checklist and audit.
- [Editing engine fixes](agents/editing-engine-fixes.md): fix log for the agent editing engine.
- [Effect and transition rendering audit](architecture/effect-transition-audit.md), with its [validation results](architecture/effect-transition-validation.json).
- [Editing and export performance](architecture/performance-fixes.md), with its [before and after measurements](architecture/performance-validation.json).
- [Export experience validation results](architecture/export-experience-validation.json) for the [export design](../architecture/export-experience.md).

## Earlier plugin records

- [Explicit plugin development sessions](plugins/development.md) (recipe era; see [current development sessions](../sdk/reference/development-sessions.md)).
- [Explicit link management and pair movement](plugins/link-management.md).
- [Remaining pre-v1 capabilities](plugins/remaining-capabilities.md).

## Raw evidence

- [Plugin validation battery, stages 0 to 5a](plugins/validation.json)
- [Plugin release candidate evidence, 2026-11-15](plugins/release-evidence.json)
- [App icon artwork provenance](design/app-icon-artwork.json)
