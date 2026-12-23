# Get started

Install ClipCraft from source, take a tour of the editor and learn where your projects, settings and plugins live.

> [!NOTE]
> ClipCraft is a desktop app for macOS, Windows and Linux, built with Electron. Release installers are published on the repository's Releases page. This guide runs it from a source checkout, which is the quickest way to try the latest changes.

## Run from source

You need Node.js 22.12 or later and npm. From the repository root:

```sh
npm install
npm run dev
```

`npm run dev` starts the renderer and the desktop window together. On first launch it downloads the Electron runtime and a few sample photos used by the effect and transition previews. Editing then works offline. Online media, cloud transcription and API-based assistants need a network connection.

### Install a local copy on macOS

To use ClipCraft like a normal app while you keep working on the source, build and install it into your Applications folder:

```sh
npm run install:local            # builds and installs ~/Applications/ClipCraft.app
npm run install:local -- --open  # …and opens it afterwards
```

The script needs macOS on Apple silicon or Intel. It replaces an existing copy in one step and refuses to run while that copy is open. The installed app and `npm run dev` share `~/Library/Application Support/ClipCraft`, so settings, interface preferences and installed plugins follow you between them. Quit one before you open the other.

## Home

Home is where every session starts.

![Home with the five new-project formats, the frame rate selector, and the Projects and Templates views.](../screenshots/home.png)

| Area | What it does |
| --- | --- |
| **New project** | Pick a format: **16:9** Landscape, **9:16** Vertical, **1:1** Square, **4:5** Portrait or **21:9** Ultrawide. Choose **24**, **30** or **60 fps** first. |
| **Projects** | Recent projects, with search, grid or list view, rename and remove. Removing a saved project only takes it off the list. The file stays on disk. |
| **Templates** | Projects you saved as reusable templates. [Project templates](templates.md) |
| **Open project**, **Import media**, **Record screen** | Open a `.clipcraft.json` file, start a project from media, or record your screen straight away. |
| Gear button | Opens **Settings**. [Settings reference](settings.md) |

If ClipCraft closed unexpectedly, Home offers **Recover a previous session** with **Restore** and **Discard**.

## A tour of the editor

![The ClipCraft editor: the media library on the left, the player in the middle, project settings on the right and the timeline with text, overlay, main and audio tracks below.](../screenshots/editor.png)

| Area | What's in it |
| --- | --- |
| **Top bar** | The **Project** menu (Projects, Open, Save, Save as, Save as Template), the save state, the **Edit / Agent** workspace switch, the **Plugins** menu, **Settings** and **Export**. |
| **Left rail** | Libraries: **Media**, **Audio**, **Text**, **Effects**, **Transitions**, **Captions**, **Filters** and **Adjust**. |
| **Player** | The composed frame. It has transport controls, a preview speed control (1× to 2×), playback quality, zoom, full screen and **Annotate frame**. You can move, scale, rotate and crop the selected clip directly on the picture. |
| **Inspector** | Settings for whatever is selected. With nothing selected it shows the project's aspect ratio, resolution, frame rate and export quality. |
| **Timeline** | Tracks from top to bottom: Effects (when used), **Text**, **Overlay**, **Main** and **Audio**, with a toolbar for tools, snapping, markers, voice-over and zoom. [Timeline editing](timeline.md) |
| **CraftAI** | The assistant button in the corner. It opens a floating panel, or switch to the **Agent** workspace to dock it beside the player. [Working with CraftAI](craftai.md) |

**Edit** and **Agent** are two layouts for the same project. **Edit** gives the timeline and inspector the most room. **Agent** puts the CraftAI conversation on the left, with the player and a compact timeline beside it.

## Saving and autosave

The first **Save** asks for a name and writes an editable `<name>.clipcraft.json` file. From then on, every change is saved automatically. The top bar shows **Saving…**, **Saved** or **Not saved**. CraftAI conversations are kept beside the project in `<name>.clipcraft.chat.json`.

A project file references your media and does not copy it. To move an edit to another computer, export a [portable project folder](export.md#export-an-editable-project-folder).

## Where ClipCraft keeps its data

| Data | Location |
| --- | --- |
| Projects | Wherever you save them, as `.clipcraft.json` plus a chat sidecar. Projects you haven't saved yet are autosaved in the app's data folder. |
| Settings, API keys, plugins, templates, favorites, fonts | The app's data folder. On macOS this is `~/Library/Application Support/ClipCraft`. API keys are encrypted with the operating system's key store. |
| Screen recordings | The system Videos folder, under `ClipCraft`. |
| Proxies, graphics renders and other caches | The app's data folder. Clear them from **Settings → Performance**. |

## Change the language

ClipCraft's interface is available in English, French, Spanish and Arabic. Arabic is laid out from right to left; the timeline and player keep running left to right. Choose **Settings → Language** and restart the app.

## Next steps

- [Make your first edit](first-edit.md): two shots, a title and an MP4 in a few minutes.
- [Connect an assistant](craftai.md#connect-an-assistant) to edit with CraftAI.
- [Learn the keyboard shortcuts](shortcuts.md).
