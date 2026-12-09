# Working with CraftAI

CraftAI is the editing assistant built into ClipCraft. It works on the open project with the same tools you use, so everything it makes stays editable. That includes cuts, captions, sound, graphics, 3D scenes and exports. Each request is one Undo step.

![The Agent workspace: the CraftAI conversation on the left with editing approvals, editing style and quick actions, and the player and timeline on the right.](../screenshots/craftai.png)

## Connect an assistant

Open **Settings → Assistant**, choose a provider, test the connection and save.

| Kind | Providers | How it connects |
| --- | --- | --- |
| **Native agents** | **Codex (native)**, **Claude (native)**, **OpenCode (native)** | A coding-agent runtime that ClipCraft downloads once and reuses. Sign in with the agent's own login (`codex login`, `claude auth login` or `opencode auth login`). Supports web research and analysis subagents. |
| **API providers** | Google Gemini, Groq, OpenAI, OpenRouter, Anthropic Claude, xAI Grok, Mistral, DeepSeek | An API key, stored encrypted in **Settings → API keys**. Use **Load models** to pick a model. |
| **Local** | **Ollama (local, free)** | A model running on your computer. Install Ollama and pull a model first. |
| **Custom** | **Custom (OpenAI-compatible)** | Any OpenAI-compatible endpoint, such as LM Studio. Needs an address. |

Plugins can add their own AI providers to the same list. If an API provider fails with a service error, CraftAI tries the next provider that has a saved key, and says so in the chat.

> [!NOTE]
> Image generation needs **Codex (native)** with its image skill. Multi-line narration uses Gemini text-to-speech. Everything else works with any provider, though larger models plan and review edits much better.

The model chip next to **Send** shows the current model. Click it to switch models or set **Thinking effort**, from **Minimal** up to the highest level the model supports. The choice is saved per provider and model.

## Two ways to work

- **Floating:** click **CraftAI** in the corner of the editor for a panel over your workspace.
- **Agent workspace:** switch the top bar to **Agent** to dock the conversation beside the player and timeline. This is the best layout for longer sessions.

The panel header has **Chat sessions**, **New chat** and **Assistant settings**. Conversations are saved beside the project file.

## Give CraftAI context

The more precisely you point at something, the better the edit:

| Point at | How |
| --- | --- |
| Clips | Right-click → **Add clip to CraftAI**, or **Attach selected clips** in the composer. |
| A time range | Right-click → **Add clip time range to CraftAI**, or **Shift**-drag on the ruler and choose **Add selected range to CraftAI**. |
| A spot in the frame | **Annotate frame** on the player. Draw with pen, arrow or box in four colors, then **Attach to CraftAI**. |
| Images and references | The paperclip attaches up to 6 images (20 MB each) and 3 reference videos per message. You can also drop or paste them. |

Messages you send while CraftAI is working join a queue. You can edit, remove or **Pause** them.

## What to ask for

| Area | Try |
| --- | --- |
| Cutting | *“Remove the silences and the filler words.”* · *“Keep only the parts where she talks about the bridge.”* |
| Long recordings | *“Find five 20–45 second clips in this stream that would work as Shorts.”* [Source discovery](../agents/source-discovery.md) |
| Captions | *“Add captions, two lines max, and highlight each word as it's spoken.”* |
| Sound | *“Add calm music under everything and duck it under the voice.”* · *“Add a whoosh on each transition.”* |
| Picture and motion | *“Punch in on her face on every key sentence.”* · *“Track the cyclist and pin the label to him.”* |
| Graphics and 3D | *“Add a lower third with her name.”* · *“Make a 3D car drive over a ramp.”* [Motion graphics and 3D](graphics.md) |
| Style | *“Edit this like the reference video I attached.”* CraftAI measures pacing, cuts, camera moves, color and loudness on your computer and never sends the video itself to the model. [Edit vocabulary](../agents/edit-vocabulary.md) |
| Whole edits | *“Turn this interview into a 60-second vertical explainer.”* See [Editorial workflow](editorial.md). |
| Projects | *“Save the project as Episode 2 in my Videos folder.”* · *“Export a portable project folder.”* · *“Start from the Product launch template.”* |

The empty chat offers quick actions for common jobs under **Cut**, **Captions**, **Ask** and **Format**.

## Review what it did

Each reply shows its state: **Working**, **Complete**, **Needs attention** or **Stopped**. Open **View activity** to see every step, with thumbnails, the changed ranges and any errors. While CraftAI edits, the timeline spotlights the clips and range it is working on.

- **Undo these changes** under a reply reverses that request, as long as you haven't edited since.
- If you edit the timeline while CraftAI is working, the request pauses with **Editing was interrupted**. Choose **Continue from current timeline** to carry on from your version.
- Before finishing an edit, native agents must pass ClipCraft's own checks, which cover structure, sampled composed frames and editorial warnings. A request that ends without passing says so.

Play dialogue and motion yourself when timing matters. Frame checks sample stills.

## Native agent options

In **Settings → Assistant**, native agents also offer:

- **Web research**: the agent can search the web, show the searches in the chat and link its sources. A search never changes your project on its own.
- **Subagents** and **Agents at once** (1 to 6): long-source analysis is split across helper agents that can only read the range they're given.
- **Agent executable**: use your own installed copy of the agent instead of the managed download.

## Use another agent app

To drive ClipCraft from Claude Code, Codex, OpenCode or any MCP client, see [External agents](external-agents.md).

[Editorial workflow](editorial.md) · [Native agent tools](../agents/native-agent-tools.md) · [AI providers](../agents/ai-providers.md) · [Thinking controls](../agents/ai-thinking.md)
