# Timeline editing

The main picture follows a sequence. Overlays, audio, titles and effects have their own positions in timeline time. Choose the track according to what should happen when you move or shorten the underlying shot.

## Tracks

| Track | Holds | Notes |
| --- | --- | --- |
| **Effects** | Effects and whole-video looks that span several shots | Appears once you place something on it. |
| **Text** | Titles and captions | Several layers can overlap. |
| **Overlay** | Pictures over the main shot, motion graphics, 3D scenes | Picture in picture, logos, generated graphics. |
| **Main** | The base sequence of shots | Clips sit end to end. Magnet closes gaps. |
| **Audio** | Music, voice-over, sound effects, detached sound | Several layers can overlap. |

Each track has **Add a layer** and a collapse control. Drag layers to reorder them. Plugins can add their own custom tracks. [Custom track and clip types](../sdk/reference/custom-timeline.md)

## Arrange and trim

Drag a clip body to move it and an edge to trim it. On Main, either trim handle ripples later shots with Magnet on and preserves their positions with Magnet off. Select a clip and press **S** at an interior playhead position to split it. **Q** and **W** remove the section to the left or right of the playhead on the selected clip. Clear the selection to target the Main clip under the playhead. The **B** key selects the razor and **V** returns to the selection tool.

For a precise cut, pause playback and use the arrow keys to step one frame at a time. A marker placed with **M** records a timeline position you can return to while adjusting neighboring cuts. Press **M** on a marker to remove it.

**Auto snapping** pulls clips to the playhead, neighboring clips, markers and the start of the timeline, with a guide line where they meet. Toggle it in the timeline toolbar. Zoom with the toolbar slider or **Ctrl**/**⌘** + scroll wheel, scroll sideways with **Shift** + wheel, and fit the whole project with **Fit the project in the timeline**.

## Choose what moves with a cut

| Operation | Result |
| --- | --- |
| Split | Creates two editable pieces at the playhead and keeps the source file intact. |
| Close a main-track gap | Removes the selected gap and brings the following main footage forward. Right-click a gap for **Close gap**. |
| Ripple a range | Removes time and shifts the affected material. Review linked sound and independently timed overlays after the cut. |
| Copy a selection | Copies the selected clips and their media references. The clipboard survives switching projects. Pasting into another project adds the source media there, without copying the file. |
| Duplicate | Makes another editable instance. Right-click a clip for **Duplicate**, or use **⌘D** or **Ctrl+D**. |

## The clip menu

Right-click a clip for everything you can do to it. The most useful entries:

| Group | Commands |
| --- | --- |
| Edit | Copy, Cut, Paste, Delete, **Select all on this layer**, Split, Duplicate, **Move to layer** |
| Timing | **Speed / Duration…** (6.25% to 1600%, linked audio follows), **Freeze frame**, **Reverse** |
| Picture | **Mirror**, **Rotate 90°**, **Reset position and size**, **Move to overlay track** / **Move to main track**, **Track motion…**, **Pin to track** |
| Sound | **Detach audio**, **Extract audio**, **Link clips** / **Unlink audio and video**, **Enhance voice**, **Export clip audio (MP3)** |
| Reuse | **Copy attributes** / **Paste attributes**, **Make replaceable (template)** |
| CraftAI | **Add clip to CraftAI**, **Add selected clips to CraftAI**, **Add clip time range to CraftAI** |
| State | **Deactivate clip** leaves it on the timeline but out of the preview and export |

## Layers and linked sound

Move a clip to another layer when two items need to occupy the same moment. A destination can be unavailable if it is locked or another clip occupies that interval.

Each layer's menu offers **Lock**, **Hide** (left out of the preview and the export), **Mute** and **Solo** for layers with sound, **Duplicate layer**, **Rename layer…** and **Delete layer**. Layer state changes are not Undo steps.

Link the picture and its audio partner before editing them as a pair. Linked clips move, trim, split and change speed together. Copying a linked selection preserves its relationship. Use separate audio when the sound should lead across a cut or continue under a different shot. [Audio and narration](audio.md)

**Clips move together (ripple)** in the timeline toolbar decides what happens to the other tracks when you delete, trim, reorder or insert clips on Main. It is on in new projects: titles, captions, overlays, effects and audio move with the Main shot under their start, and one Undo restores everything. Titles, overlays and audio are never shortened or removed. Captions of footage you removed go with it. Audio that starts the video and lies under several shots stays where it is. Turn it off to keep every other track in place. ClipCraft remembers the last choice for new projects, and projects saved before the switch existed open with it off.

For one layer only, open its menu and choose **Stay in place when Main clips move** or **Move with Main clips (ripple)**. Locked layers keep their positions, and linked audio follows its picture.

## Freeze, reverse and retime

New transitions use available source handles to preserve the cut and sequence length. When a cut has no usable handles, the transition overlaps the clips and shortens the sequence.

Use **Speed / Duration** on a picture or audio clip for a constant speed change. Freeze a frame to hold the visible moment, including its crop and sampled motion. Reverse uses a processed media version. Keep the original available to restore forward playback, especially after trimming a reversed clip.

Custom tracks can contain visual, audio or metadata clips defined by a package. Their inspector exposes the fields the author declared. A missing definition can prevent rendering while still preserving the saved clip data.

## Signals on the timeline

| You see | It means |
| --- | --- |
| **Video export ends at {time}** on the ruler | Clips continue past the end of Main. By default they aren't exported. [What sets the end of the video?](export.md#what-sets-the-end-of-the-video) |
| **Missing media** on a clip | Its source file can't be found. Relink it from the Media panel with **Locate…**. |
| A spotlight and **Agent working** chip | CraftAI or an external agent is editing that range. |
| ⇄ badge | A replaceable template slot. [Project templates](templates.md) |

## Work with CraftAI from the timeline

**Shift**-drag on the ruler to select a range, then **Add selected range to CraftAI**. The assistant receives exactly that span, which is the most reliable way to say “this part.” [Working with CraftAI](craftai.md)

## Keyboard reference

**Space** plays or pauses. **← / →** step by a frame, **Shift + ← / →** by a second, **Home** goes to the start and **F** opens the full-screen player. All bindings can be changed in **Settings → Shortcuts**. [Keyboard shortcuts](shortcuts.md)
