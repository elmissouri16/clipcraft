# Motion graphics and 3D

CraftAI can design graphics for your edit: animated charts, counters, lower thirds, callouts, photo cards and full 3D scenes with physics. Every graphic lands on the timeline as a transparent overlay you can still edit, without code, after the cut.

## Motion graphics

Ask for a graphic the way you'd brief a designer:

> Add a lower third at 0:04 with “Maya Chen · Field biologist”. Slide it in from the left and keep it on screen for three seconds.

> Make an animated bar chart of these four yearly numbers. Count the values up and use our violet as the accent.

CraftAI writes the graphic, checks sample frames, and places it on an **Overlay** track. Graphics also appear in the Media panel under **Generated → Graphics**.

Select the overlay and open the **Graphic** tab in the inspector to change what the graphic exposes. That can be text, numbers and sliders, colors, points, choices, library photos and data lists. Changes preview live in the player while a full-quality render prepares in the background. Export waits for the current render. **Duration (s)** sets its length (0.2 to 60 seconds). **Reset** returns to the graphic's defaults and **Retry update** reruns a render that failed.

Position, scale, fades and keyframes work on a graphic like on any other overlay. For bigger changes, such as a new layout or a different animation, ask CraftAI to edit the graphic. It keeps the same clip and placement.

> [!TIP]
> Graphics are rendered in a sandbox and cached. If disk space matters, clear the **Motion graphics** cache in **Settings → Performance**. Graphics re-render when they are next needed.

## 3D scenes

![A 3D scene over the last shot of the edit, with the Graphic inspector showing the 3D camera position and target fields.](../screenshots/graphics-3d.png)

CraftAI can build real-time 3D scenes with lighting, cameras and rigid-body physics:

> Make a blue 3D ball fall and bounce off a platform, with the camera orbiting for three seconds.

> Animate an orange car accelerating over a ramp, steering left and braking.

Before anything is placed, CraftAI renders a draft contact sheet over your actual timeline so it can check framing and motion. Once the draft passes, it adds the scene as an overlay. The scene can sit over footage, or alongside motion graphics on the timeline.

### Edit a scene

Select the 3D overlay and open **Graphic**:

| Group | Controls |
| --- | --- |
| **3D Camera** | Position, target, orbit, field of view, **Follow object** (the camera moves with an object), **Camera keyframes** for moves over time. |
| **Lighting and physics** | Key and ambient light, environment (**None**, **Studio** or **Outdoor** for reflections), **Shadows** for contact shadows, gravity. |
| **Scene object** | Color, visibility, position, rotation, size, bounce and friction for the selected object. |
| **Model** | **Import or relink GLB** to swap the selected object for a model. **Preview model** checks orientation. For animated models, choose a named animation and set its start, end, speed and loop. |
| **Car** | Front and rear tire grip, plus timed **Driving cues** for throttle, steering, braking and handbrake. |
| **Advanced scene JSON** | The complete editable scene, for exact values. |

> [!NOTE]
> The 3D field labels are currently shown in English in every interface language.

### Limits

| Item | Limit |
| --- | --- |
| Scene length | 0.2 to 60 seconds |
| Objects | Up to 64, of which up to 32 can be physics bodies |
| Shapes | Box, sphere, cylinder, imported model, car (one car per scene) |
| Camera keyframes, driving cues | Up to 128 each |
| Models | Self-contained GLB 2.0 with embedded PNG or JPEG textures. Up to 24 MB each, at most 4 models and 48 MB per scene, textures up to 4096 px. |

GLB files that reference external textures or URLs are refused. Convert them to a single self-contained GLB first.

### Use 3D models

- **Your own files:** ask CraftAI to import a local GLB by its path, or pick it with the media file picker. The model is added to the library and can be used in a scene right away.
- **Poly Haven:** install the [Poly Haven plugin](poly-haven.md) to let CraftAI search its library of CC0 models by name: *“Find a football and make a three-second close-up that slowly orbits it.”* The model is embedded in a local GLB and saved with the project, so the plugin doesn't need to stay enabled to reopen or export the scene.

Models are only used inside 3D scenes, so they don't appear as ordinary clips in the Media panel. A [portable project folder](export.md#export-an-editable-project-folder) includes every GLB the project references.

## For developers

Graphics are frame-pure components rendered in a restricted sandbox, and 3D scenes use Three.js with deterministic Rapier physics so preview and export match frame for frame. [Motion graphics design](../design/motion-graphics.md) · [Editable inputs](../design/motion-graphics-inputs.md)
