# Build plugins

Extend ClipCraft with a **creative pack** (content only, no code) or a **Node extension** (TypeScript that drives the editor through a typed API). Both are built, checked and packaged with the `clipcraft-plugin` CLI from `@clipcraft/plugin-sdk`.

> [!IMPORTANT]
> The extension API is pre-alpha. This checkout pairs ClipCraft 2.0.0 with SDK 0.8.0 and host API 1. Build the SDK from the same checkout as the app you test against. [Compatibility and stored data](reference/compatibility.md)

## Start here

| Guide | What you'll build |
| --- | --- |
| [Build your first extension](../../packages/plugin-sdk/README.md) | A toolbar command that marks the opening of the timeline, as one Undo step. |
| [Create a creative pack](creative-packs.md) | A named export preset you can share with another editor. |
| [CLI and packaging](authoring.md) | Scaffold, check, build, watch, validate, pack and inspect a package. |
| [Development sessions](reference/development-sessions.md) | Live-reload a source folder in the app, with logs and a debugger. |

## Pick a kind

| | Creative pack | Node extension |
| --- | --- | --- |
| Runs code | No | Yes, in its own process, after the user trusts it |
| Manifest | No `main` | `main: "dist/extension.cjs"` exporting `activate(context)` |
| Contributes | `exportPresets`, `effects`, `transitions`, `sounds`, `fonts`, `textStyles`, `luts`, `colorPresets`, `motionPresets`, `trackTypes`, `clipTypes` | All of those, plus `commands`, `views` and `shortcuts`, and anything registered at activation |
| Good for | Looks, presets, title styles, sound and font libraries, GLSL effects | Editing commands, panels, custom tracks, media sources, voice and AI engines, export formats |

The CLI's `create --template` accepts `extension` (the default), `effect`, `transition`, `export-preset`, `content-pack`, `text-style-pack`, `color-pack` and `motion-pack`.

## API reference

An extension's `activate(context)` receives an `ExtensionContext`. Start at the [context index](api.md), then follow the area you need:

| Area | Pages |
| --- | --- |
| Projects and the timeline | [Project and timeline APIs](project-editing.md) · [Project inspection](reference/project-inspection.md) · [Document tools](reference/document-tools.md) · [Custom clip and track types](reference/custom-timeline.md) |
| Media, rendering and export | [Media, rendering and export](media-export.md) · [Video export](reference/exports.md) · [GLSL effects and transitions](reference/glsl.md) · [Jobs and files](reference/jobs-files.md) |
| Interface | [Actions, controls and views](ui.md) · [Native controls](reference/native-controls.md) · [Workbench views](reference/views.md) · [Open surfaces](reference/open-surfaces.md) · [Messages](reference/messages.md) · [Shortcuts](reference/shortcuts.md) · [Prompts, status and processes](reference/prompts-status-processes.md) |
| Commands, services and hooks | [Commands, services and hooks](services-hooks.md) · [Events](reference/events.md) · [Save and export hooks](reference/save-export-hooks.md) · [Document lifecycle hooks](reference/document-lifecycle-hooks.md) · [Custom hooks](reference/custom-hooks.md) · [Host services](reference/host-services.md) |
| CraftAI | [Commands in CraftAI](reference/agent-commands.md) · [AI engines](reference/ai-engines.md) |
| Runtime | [Lifecycle and diagnostics](runtime.md) · [General contracts](reference/general-contracts.md) · [Capability keys](capabilities.md) · [Extension host status](reference/extension-host.md) |
| Packs | [Creative content](reference/content-packs.md) |
| Migration | [Retired executable formats](reference/legacy-migration.md) |

## Examples

- [Runnable Node extensions](../../examples/extensions/README.md): chapter markers, caption translation, GIF export, a local AI provider, local speech, VoiceStudio voices, project dashboards, workbench views and the full SDK workbench.
- [Creative pack examples](../../examples/plugin-showcase/README.md): looks, LUTs, motion presets, title styles, a transition and an export preset, plus a demo project that shows them all.
- The online media sources that ship with ClipCraft (Openverse, Pixabay, Soundza, MyInstants and Poly Haven) are ordinary extensions in `electron/bundled-media/`.

## Users of your plugin

Point them to [Install and manage plugins](../guide/plugins.md), which covers installing, trusting, updating and removing packages.
