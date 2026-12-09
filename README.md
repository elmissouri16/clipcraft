An independent fork of [Hamza Abika’s ClipCraft](https://github.com/hamzaabika/clipcraft) · [Support the original author](https://paypal.me/hamzaAbika)

<p align="center">
  <img src="public/logo.svg" width="72" height="72" alt="">
</p>

<h1 align="center">ClipCraft</h1>

<p align="center">
  <strong>A desktop video editor with a real timeline, an AI editor that leaves everything editable, and a TypeScript plugin SDK.</strong>
</p>

<p align="center">
  <a href="docs/guide/getting-started.md">Get started</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/guide/craftai.md">CraftAI</a> ·
  <a href="docs/sdk/README.md">Plugin SDK</a> ·
  <a href="docs/media/clipcraft-demo.mp4">Watch the demo</a>
</p>

[![The ClipCraft editor: a four-shot travel project with titles, a 3D graphic and music on the timeline, the media library on the left and project settings on the right.](docs/screenshots/editor.png)](docs/guide/getting-started.md#a-tour-of-the-editor)

## Highlights

| | |
| --- | --- |
| **🎬 A full editor**<br>Trim, split and ripple on a multi-track timeline. Keyframe motion, masks, chroma key, stabilization, tracking, color grading with scopes and LUTs, transitions and effects. [Editor guide](docs/guide/timeline.md) | **🤖 CraftAI**<br>Ask for an edit in plain words. CraftAI cuts, captions, mixes, designs graphics and reviews its own encoded output. Every request is one Undo step, and everything it makes stays editable. [Working with CraftAI](docs/guide/craftai.md) |
| **🧭 Editorial workflow**<br>For whole edits, CraftAI proposes a plan, compares two rough cuts of an opening, revises single beats and checks pacing, captions and loudness before it calls the job done. [Editorial workflow](docs/guide/editorial.md) | **🧊 Motion graphics and 3D**<br>Generate charts, lower thirds and real 3D scenes with lighting, cameras and physics. Change their text, data, camera or objects in the inspector, no code needed. [Graphics and 3D](docs/guide/graphics.md) |
| **💬 Captions in any script**<br>Transcribe on your computer with Whisper or with a cloud service, import SRT, highlight words as they're spoken. Right-to-left and Arabic text, about 80 fonts plus your own. [Titles and captions](docs/guide/titles-captions.md) | **🔌 Plugins**<br>Creative packs add looks, LUTs, transitions, title styles, fonts and sounds. Node extensions add commands, panels, custom tracks, media sources, voices and AI engines. [Plugins](docs/guide/plugins.md) |
| **🧩 Templates and portable projects**<br>Save an edit as a template with replaceable photos and titles. Export a project folder with its media and licenses to continue on another computer. [Templates](docs/guide/templates.md) | **🛰️ Works with your agents**<br>Run CraftAI on Codex, Claude, OpenCode, Ollama or an API such as Gemini, OpenAI or OpenRouter, or let Claude Code, Codex and other MCP clients edit in ClipCraft. [External agents](docs/guide/external-agents.md) |

<table>
  <tr>
    <td width="50%"><a href="docs/guide/craftai.md"><img src="docs/screenshots/craftai.png" alt="The Agent workspace with the CraftAI conversation beside the player and timeline."></a></td>
    <td width="50%"><a href="docs/guide/graphics.md#3d-scenes"><img src="docs/screenshots/graphics-3d.png" alt="A 3D scene on the timeline with its camera settings in the Graphic inspector."></a></td>
  </tr>
  <tr>
    <td align="center"><strong>CraftAI in the Agent workspace</strong></td>
    <td align="center"><strong>An editable 3D scene</strong></td>
  </tr>
</table>

## Quick start

You need Node.js 22.12 or later.

```sh
npm install
npm run dev
```

On macOS, `npm run install:local` builds and installs `~/Applications/ClipCraft.app` from your checkout. Add `-- --open` to launch it afterwards. Both copies share one settings and plugin folder. [Get started](docs/guide/getting-started.md)

Then pick a format on Home and [make your first edit](docs/guide/first-edit.md), or connect an assistant in **Settings → Assistant** and ask CraftAI for one.

## What CraftAI can do

> *“Remove the silences and filler words, add captions that highlight each word, and duck the music under the voice.”*

> *“Find five 20–45 second clips in this stream that would work as Shorts.”*

> *“Turn this interview into a 60-second vertical explainer. Open on the capsize.”*

> *“Make an orange 3D car drive over a ramp, then brake. Orbit the camera.”*

CraftAI sees the project the way you do. It can inspect frames, read transcripts, measure a reference video's pacing and loudness, and render a section to check its own work. [See what to ask for](docs/guide/craftai.md#what-to-ask-for)

## Build a plugin

```sh
npm ci --prefix packages/plugin-sdk --ignore-scripts
node scripts/build-plugin-sdk.cjs
node packages/plugin-sdk/dist/cli.cjs create ../my-extension \
  --id studio.hello --name "Hello" --publisher Studio
```

Scaffold, type-check, build, validate and pack with the `clipcraft-plugin` CLI, then install the archive in **Settings → Plugins**. A trusted extension gets a typed `ExtensionContext` for the timeline, media, captions, exports, views, commands, services and more.

[Your first extension](packages/plugin-sdk/README.md) · [Creative packs](docs/sdk/creative-packs.md) · [API reference](docs/sdk/api.md) · [Examples](examples/extensions/README.md)

## Documentation

| | |
| --- | --- |
| [**User guide**](docs/README.md) | Editing, CraftAI, plugins, settings, shortcuts and troubleshooting. |
| [**Build plugins**](docs/sdk/README.md) | Tutorials, the CLI and the full extension API. |
| [**Contributors**](docs/contributors/README.md) | Architecture, file formats, agent contracts and [contributor instructions](AGENTS.md). |
| [**Offline docs site**](docs/reader/README.md) | Build a searchable HTML version of all of the above with light and dark themes. |

## License and attribution

Hamza Abika created the original ClipCraft. This independent fork focuses on agent-assisted editing, editable motion graphics and plugins. The code uses the MIT license. The ClipCraft name and logo remain the original author’s brand. [MIT license](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
