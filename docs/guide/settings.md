# Settings

Open **Settings** from the top bar or the gear on Home. Pages are grouped into **General**, **AI** and **Services**, and **About ClipCraft** sits at the bottom of the list.

![Settings → Assistant, with the provider, connection and model groups and the Test connection and Save buttons.](../screenshots/settings-ai.png)

## General

| Page | What you can set |
| --- | --- |
| **Plugins** | Install, enable, trust and remove packages. Browse **Pack content**. Create packs and run development sessions under **Create & develop**. Online media sources keep their API keys here. [Install and manage plugins](plugins.md) |
| **Language** | **System**, **English**, **Français**, **Español** or **العربية**. Restart ClipCraft to apply. |
| **Performance** | **Playback quality** (Full, or scaled copies up to 1280, 960 or 640 px) with **Delete proxies**. **Performance mode**: **Low-End**, **Balanced** or **High-Performance** decides how much background work runs at once. The **Motion graphics** render cache, with **Clear**. |
| **Shortcuts** | Remap any shortcut. [Keyboard shortcuts](shortcuts.md) |

## AI

| Page | What you can set |
| --- | --- |
| **Assistant** | The provider CraftAI uses, its connection and model, **Test connection** and **Save**. Native agents add **Agent executable**, a one-time runtime download, **Web research**, **Subagents** and **Agents at once**. [Connect an assistant](craftai.md#connect-an-assistant) |
| **Voice** | The **Default voice engine** for narration: **Automatic**, Gemini, VoiceStudio or ElevenLabs, plus any extension voices. VoiceStudio's switch and address live here too. [VoiceStudio](voicestudio.md) |
| **External agents** | **Allow external agents**, one-click **Install** for Claude Code, Codex and OpenCode, **Copy setup** for any other MCP client, and the list of allowed agents. [External agents](external-agents.md) |
| **Tool servers** | Local MCP servers that CraftAI can call. Each one has a name, command and arguments, with **Test** and **Remove**. Their tools appear to CraftAI as extra tools. |

## Services

**API keys** holds every key ClipCraft uses, stored encrypted with your operating system's key store:

- assistant providers (Gemini, OpenAI, Anthropic, Groq, OpenRouter, xAI, Mistral, DeepSeek, custom),
- text to speech (Gemini, ElevenLabs),
- cloud captions (OpenAI, Groq, Deepgram, ElevenLabs).

Use **Test key** after adding one. Keys for online media sources such as Pixabay and Soundza are set on their plugin in **Settings → Plugins** instead.

> [!NOTE]
> On macOS, ClipCraft only touches the Keychain when a feature needs a saved key. The first time a new build reads a key, macOS may ask for permission. Choose **Always Allow** to avoid repeated prompts.

## Shared between copies

The development build (`npm run dev`) and an installed copy of ClipCraft share settings, keys, plugins and interface preferences. Quit one before opening the other. [Get started](getting-started.md#install-a-local-copy-on-macos)
