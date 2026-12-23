# Projects, media and recording

A project stores editing decisions and references to its media. Use the library to collect source material, then place the parts you want on the timeline.

## Choose a canvas

Choose the frame on Home before importing your first shot.

| Format | Size | Typical use |
| --- | --- | --- |
| **16:9** Landscape | 1920 × 1080 | YouTube, desktop |
| **9:16** Vertical | 1080 × 1920 | Reels, TikTok, Shorts |
| **1:1** Square | 1080 × 1080 | Feed posts |
| **4:5** Portrait | 1080 × 1350 | Feed portrait |
| **21:9** Ultrawide | 2520 × 1080 | Cinematic |

With no clip selected, the project inspector lets you change the aspect ratio (it adds **4:3**), the resolution from 480p to 2160p, and the frame rate (24, 25, 30, 50 or 60 fps). Changing the canvas can change how a crop or title fits. Check the player after a change.

If an imported video differs from the project, the editor offers **Change project settings** to match its size and frame rate, or **Keep current settings** to fit the clip inside the existing frame. Compare the two sizes before choosing.

## Import and organize

Use **Media → Import**, drag files onto the window, or choose **Import media** on Home.

| Kind | Formats |
| --- | --- |
| Video | MP4, MOV, MKV, WebM, AVI, M4V, WMV, FLV, 3GP, MTS/M2TS/TS, MPG/MPEG, OGV |
| Audio | MP3, WAV, M4A, AAC, OGG/OGA, Opus, FLAC, WMA, AIFF, AMR, AC3, MKA |
| Images | PNG, JPEG, WebP, BMP and animated GIF |
| 3D models | Self-contained GLB 2.0 files, used in [3D scenes](graphics.md#3d-scenes) |

The **Media** panel has three sources: **This project**, **Favorites** and **Stock**. **This project** groups your files into Video, Audio and Images, plus **Generated** items such as graphics, speech and processed copies. Click a card to preview it in the player and press **Esc** to return. Use **+** to add it at the playhead, or the overlay button to add it as picture in picture.

Star an item to add it to **Favorites**, which every project can use. A card marked **Offline** has lost its source file. Choose **Locate…** to point the project at the file's new location.

Use **Main** for the base picture, **Overlay** for a picture over another shot and **Audio** for sound you want to position independently. Large footage plays from a scaled **Proxy** copy while the original supplies the export. Keep the source file when you clear playback caches.

## Online media and credits

Open **Stock** in Media for photos and videos, or the **Online** view in **Audio** for music and sound effects. Each source is a plugin that ships with ClipCraft:

| Source | Content | Account |
| --- | --- | --- |
| Openverse | Photos, music and sound effects. CC0 by default, or include credit-required CC BY media. | None. It allows a limited number of free searches each day, so nothing is listed until you search. |
| Pixabay | Photos and videos under the Pixabay Content License. | API key in **Settings → Plugins** |
| Soundza | Sound effects and ambience. | API key in **Settings → Plugins** |
| MyInstants | Meme sounds. Their rights are unknown, so check before you publish. | None |
| Poly Haven | CC0 3D models for CraftAI's 3D scenes. Installed separately. [Set up Poly Haven](poly-haven.md) | None |

Preview a result, check its license and source link, then import it. Imported items keep the creator, source and attribution text. **Audio → Credits** lists the credits for media on the timeline, and **Copy media credits** puts them on the clipboard for your description or end credits. [Provider filters and attribution](../architecture/openverse-media.md)

## Record a screen or a voice-over

Choose **Record** in Media, or **Record screen** on Home.

1. Under **What to record**, pick one of **Screens** or **Windows**.
2. Turn on **Computer sound**, **Microphone** and **Camera** as needed. The camera bubble can be **Round** or **Square**, with an outline and glow.
3. Optionally choose **Hide ClipCraft while recording**. Start, then use the floating Stop bar to finish.

The recording is saved as an MP4 in your Videos folder under `ClipCraft` and added at the playhead. A window recording can't include the camera bubble, so the camera is also saved as its own overlay clip. Grant the operating system access to the screen, microphone and camera when prompted. If the microphone is silent, check the input device separately from the computer sound setting.

To record narration against picture, use the microphone button in the timeline toolbar. Recording starts at the playhead and the take lands on an Audio track. [Audio and narration](audio.md#add-narration)

## Save, recover and move

| What you want | What to do |
| --- | --- |
| Reopen a named edit | Keep the `.clipcraft.json` file and all the media it references. |
| Keep CraftAI conversations | Keep the matching `.clipcraft.chat.json` beside the project file. |
| Make another version | Use **Project → Save as…** for a separate file, or ask CraftAI or an external agent to duplicate the project. |
| Restore an interrupted edit | Use **Recover a previous session** on Home. Check the restored timeline and save the version you intend to keep. |
| Reuse a layout with new media | Save it as a [project template](templates.md). |
| Move an edit to another computer | Export a [portable project folder](export.md#export-an-editable-project-folder) with the media and licenses included. |
| Move an edit with pack effects or custom tracks | Install the same package versions on the other computer. Restore any missing dependencies before export. [Using plugins](plugins.md) |

[Project file and chat storage](../architecture/project-file.md)
