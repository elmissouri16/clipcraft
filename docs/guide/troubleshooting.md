# Troubleshooting

Find the symptom, then try the fix. Each section links to the page with the full background.

## Setup and launch

| Symptom | Fix |
| --- | --- |
| `npm run dev` stops with *Electron failed to install correctly* | Delete `node_modules/electron`, run `npx install-electron --no`, then start again. |
| macOS asks for Keychain access when ClipCraft starts or saves a key | A new ClipCraft build is reading your saved API keys. Choose **Always Allow**. |
| `npm run install:local` refuses to run | Quit the installed ClipCraft first. Only one install can run at a time. |
| Settings or plugins look different between the dev build and the installed app | Both copies share one data folder. Quit one before opening the other. |
| The app closed unexpectedly | Reopen it and choose **Restore** under **Recover a previous session** on Home. |

## Media and playback

| Symptom | Fix |
| --- | --- |
| A library card says **Offline**, or a clip shows **Missing media** | The source file moved or was renamed. Choose **Locate…** on the card and select it. |
| Playback stutters | Lower **Playback quality** in the player menu, or set **Settings → Performance → Performance mode**. Export always renders at full quality. |
| A Pixabay or Soundza search asks for a key | Add the key on that source's plugin in **Settings → Plugins**, not in API keys. |
| An audio effect makes no difference in the preview | Audio effects are applied on export. Export a short section to hear them. **Enhance voice** plays live. |
| A screen recording has no microphone sound | Check the input device and the operating system's microphone permission. The **Computer sound** switch doesn't control the microphone. |

## Captions and text

| Symptom | Fix |
| --- | --- |
| **Generate captions** produces no cues | Play the source to check it has audible speech, then check the engine, model and language. The first use of a local model downloads it, which can take a while. |
| A title shows a missing-font warning and export is blocked | Install the font, use **Add font** to import it, or choose another font. |

## CraftAI and agents

| Symptom | Fix |
| --- | --- |
| The panel says **Connect an AI first** | Choose a provider in **Settings → Assistant**, then **Test connection** and **Save**. [Connect an assistant](craftai.md#connect-an-assistant) |
| A native agent isn't signed in | Run its login in a terminal: `codex login`, `claude auth login` or `opencode auth login`. |
| A request ends *without completing editor validation* | The agent stopped before ClipCraft's checks passed. The changes it made are kept. Ask it to continue, or undo the request. |
| CraftAI stops with **Editing was interrupted** | You edited the timeline while it worked. Choose **Continue from current timeline**. |
| CraftAI won't make images | Image generation needs **Codex (native)** with its image skill. |
| An external agent can't connect | Open ClipCraft, turn on **Allow external agents**, then reconnect the server in the agent (in Claude Code, `/mcp`) or start a new session. [External agents](external-agents.md) |
| An external agent is refused | Only one agent works at a time. Wait two minutes after the other one goes idle, or **Disconnect** it. |
| A 3D model is refused | The GLB references external textures or URLs, or exceeds the size limits. Use a single self-contained GLB. [3D limits](graphics.md#limits) |

## Export

| Symptom | Fix |
| --- | --- |
| A codec or container is missing | Check the [container and codec combinations](export.md#containers-and-codecs). VP9 isn't available in every build. |
| The video ends before some clips | Clips past the end of Main aren't exported by default. Turn on **Include clips past the end of Main**. |
| Export stops at a stage | Check the reported stage. Restore missing source files, fonts or plugins, preview the affected clip and retry. An existing file at the destination is never overwritten by a failed export. |
| A reopened project reports a missing effect, transition or clip type | Install the exact plugin version the project used, or use its replacement or bypass option. [Plugins](plugins.md#troubleshoot-an-installation) |

Still stuck? Open an issue on the repository with the steps, what you expected, and what happened. Include the relevant lines from the app's logs if there are any.
