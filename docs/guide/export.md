# Export and delivery

Video export renders the composed timeline, including visible text, effects and the audible mix. Choose a container for the destination player, then set the quality and dimensions.

## Make a review copy

1. Play through the first and last shots. Check titles, track visibility, muted tracks and the end of the main picture.
2. Open **Export**. Select **MP4**, **H.264** and **Medium** for a common review format. The preset caps the longest side at 1080 pixels. Read the effective output dimensions and frame rate in the dialog.
3. For MP4, use **Choose cover** to embed a composed frame as the cover. It also becomes the project's picture on Home. Start export, wait for completion and open the delivered file. Check motion at a cut and the sound level during dialogue.

![The Export video dialog for the Alpine Journal project, with the output, format, quality and summary settings.](../screenshots/export.png)

## Quality presets

| Preset | Video | Size |
| --- | --- | --- |
| **Low** | CRF 28, AAC 96 kbps | Longest side up to 720 px |
| **Medium** | CRF 23, AAC 128 kbps | Up to 1080 px |
| **High** | CRF 18, AAC 192 kbps | Full project size |
| **Ultra** | CRF 14, AAC 320 kbps | Full size, never upscaled |
| **Custom** | Constant quality (CRF) or a target bitrate (0.5 to 100 Mbps), codec, frame rate, encoder preset and audio bitrate (96 to 320 kbps) | Native size, or a cap of 2160, 1440, 1080, 720 or 480 px |

Installed creative packs can add their own presets to the quality menu. Set a project's default under **Export quality** in the project inspector. Lower resolutions only ever scale down. On Apple computers, H.265 uses hardware encoding where available, and the progress view shows whether hardware or software encoding is in use.

## Export an editable project folder

In **Export**, set **Output** to **Video and project folder**, then choose where to create the folder. ClipCraft saves the rendered video, an editable `.clipcraft.json` project, and a `media` folder with the timeline's source files. This includes photos used in motion graphics, rendered graphics, enhanced audio and imported LUT files where the timeline uses them. The copy omits unused media and CraftAI conversations.

To continue editing on another computer, move or share the whole folder and open the `.clipcraft.json` file from inside it. The document finds its bundled media relative to that file. If the project uses third-party plugins or custom fonts, install the same dependencies on the other computer to reproduce those edits.

`LICENSES.txt` includes recorded media licenses, creator credits and source links. It lists bundled media without a recorded license and includes available notices for LUTs and extension fonts used by the project. Use **Open licenses** on the export completion screen to read it.

You can also ask CraftAI or a connected external agent to export the open project as a folder. The `export_project_folder` tool creates a new folder in Downloads by default and returns local paths to the video, project file, media folder, and `LICENSES.txt`. To choose another location, give the agent the path of an existing destination folder.

## Containers and codecs

Choose the container first. If a codec is absent, check the combinations below before changing the quality settings.

| Output | Video | Audio when present |
| --- | --- | --- |
| MP4 | H.264 or H.265 | AAC |
| QuickTime MOV | H.264 or H.265 | AAC |
| Matroska (MKV) | H.264, H.265 or VP9 | AAC |
| WebM | VP9 | Opus |

Availability depends on the encoders available to the app. Use **Custom** to choose constant quality (CRF) or a target bitrate. A longest-side cap only scales down. A portrait project and a landscape project with the same cap will have different output dimensions. [Quality settings and presets](../architecture/export-quality.md)

## What sets the end of the video?

Main picture clips and custom visual or audio clips determine the default renderable extent. If clips or visible particle and light effects extend past it, the timeline marks the export end. Select **Include clips past the end of Main** in Export to include them over the project background. To hold the last image under a closing line, extend that picture on the timeline.

Entries on metadata-only custom tracks do not add pixels, sound or video duration. Extensions can render a section within the supported extent and inspect the actual output metadata. [Range export API](../sdk/reference/exports.md)

## Other deliverables

- **Audio mix**: use the arrow beside **Export** for **Audio only (MP3)**, **(WAV)** or **(M4A)**. Right-click a clip for **Export clip audio (MP3)**.
- **Subtitles**: ask CraftAI to export the captions as an `.srt` file.
- **Animated GIF**: install the GIF export extension, choose the section, size and frame rate, then review the rendered animation. [GIF example](../../examples/extensions/gif-export/README.md)
- **Credits**: copy required attribution for the media used in the edit. Include it in your delivery as appropriate. [Media and credits](../architecture/openverse-media.md)

## When export stops

Check the reported stage and the requested destination. Missing source files, fonts or an unavailable pinned plugin can affect rendering. Restore the exact dependency or make an explicit change to the project, preview the affected clip and retry. The export pipeline writes a temporary output before publishing the completed file. Canceling or failing an encode preserves an existing destination.
