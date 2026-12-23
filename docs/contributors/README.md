# Contributor documentation

How ClipCraft is built: source layout, process boundaries, file formats, agent contracts and development checks. To use the editor, see the [user guide](../README.md). To build plugins, see [Build plugins](../sdk/README.md).

> [!IMPORTANT]
> Read the [contributor instructions](../../AGENTS.md) first. They cover the originality rule, when to push and package, real-app verification and the test battery baseline.

## Start here

| Read | Why |
| --- | --- |
| [Project structure and development commands](../architecture/project-structure.md) | Where each feature lives and how to run, test and check the tree. Read it before adding a module. |
| [The project file and its chat sidecar](../architecture/project-file.md) | The `.clipcraft.json` document format and what lives beside it. |
| [Design system](../design/DESIGN-SYSTEM.md) | The flat desktop design language, tokens and the four shared component patterns. |
| [Localization](../design/localization.md) | Every string goes through one dictionary in English, French, Spanish and Arabic. |

## Editor, media and export

- [Bundled, system and imported fonts](../architecture/fonts.md): loading, availability and export checks.
- [Word animation](../design/WORD-MODE-ADDENDUM.md): word-unit animation for captions and titles.
- [Editable motion graphics](../design/motion-graphics.md) and their [input forms](../design/motion-graphics-inputs.md).
- [Export containers, codecs and cover images](../architecture/export-experience.md#output-formats)
- [Export quality](../architecture/export-quality.md): the quality resolver and effective settings.
- [Effect export storage and failure handling](../architecture/effect-storage.md)
- [Online media sources and project credits](../architecture/openverse-media.md)
- [Service connections and API keys](../architecture/service-connections.md)
- [Package size and bundled asset licensing](../architecture/package-size.md)
- [Editor usability and UI regression coverage](../design/editor-usability.md)

## CraftAI and agents

- [Agent editing](../agents/agent-editing.md): attachments, workspaces, the queue, approvals and the timeline spotlight.
- [Native agent tools](../agents/native-agent-tools.md): adapter wiring and the managed runtimes.
- [Agent tool contract and adapters](../design/agent-adapters.md)
- [External agents over MCP](../design/external-agent-mcp.md) and its [user guide](../guide/external-agents.md).
- [AI providers: one table, four protocols](../agents/ai-providers.md)
- [AI thinking controls](../agents/ai-thinking.md)
- [Editorial agent: plans, transcript cuts, critique and beats](../agents/editorial-agent.md)
- [Editorial quality research and roadmap](../agents/editorial-quality-roadmap.md)
- [Source analysis evidence contract](../agents/source-analysis-contract.md)
- [Long source clip discovery and reviewed preview cards](../agents/source-discovery.md)
- [Optional native analysis subagents](../agents/analysis-subagents.md)
- [Edit vocabulary and reference videos](../agents/edit-vocabulary.md)
- [Visual tool activity and inline exports](../agents/tool-activity.md)
- [Agent evaluation harness](../agents/agent-eval.md)

## Plugins and the extension host

- [Trusted Node extension host](../sdk/reference/extension-host.md): implementation status and the current contract.
- [Plugin inventory ownership and recovery](plugin-recovery.md)
- [Adopted extension media retention](../design/plugin-media-retention.md): startup ownership cleanup and project and Undo protections.
- [SDK verification command and nonpublishing CI](../design/plugin-sdk-validation.md)
- [Plugin management layout](../design/plugin-management-layout.md): research, configuration hierarchy and packaged icons.
- Every public API page is listed under [Build plugins](../sdk/README.md#api-reference).

## Documentation

- The docs site is built from this Markdown by `docs/reader`. Run `npm ci --prefix docs/reader` once, then `npm run --prefix docs/reader build`, and open `docs/reader/dist/docs/README.html`. Add primary pages to `docs/reader/navigation.mjs`. [Docs reader](../reader/README.md)
- Write `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]` or `> [!CAUTION]` callouts. They render on GitHub and in the reader.
- Regenerate the screenshots with `node scripts/docs-screenshots.cjs --write`. It drives the real app in a temporary profile and writes `docs/screenshots/`. Ask before committing new binary files.

## History

Retired designs, implementation passes, validation runs and raw evidence are kept in [Project history](../history/README.md). They are read in the repository and are not part of the docs site.
