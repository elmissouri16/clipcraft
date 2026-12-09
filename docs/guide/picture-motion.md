# Picture and motion

Select a picture clip before changing its framing, motion or effects. The player shows the composed result and the inspector controls the selected clip. Place a picture on an overlay track if another shot should remain visible beneath it.

The clip inspector has tabs for **Video**, **Animation**, **Audio** and **Speed** (video clips only) and **Adjust**. Motion graphics and 3D scenes add a **Graphic** tab. [Motion graphics and 3D](graphics.md)

## Reframe a shot

Move, scale or rotate the selected picture with the handles on the player, or in **Video → Basic**. Hold **Shift** while rotating for 15° steps. **Fit** and **Fill** size the picture to the canvas, and the nine-point **Align to frame** grid snaps it to an edge or corner. Scale runs from 5% to 400%.

**Crop** removes unwanted areas of the source. Choose an aspect (Free, Original, 1:1, 4:5, 5:4, 16:9, 9:16, 4:3, 3:4 or 21:9), or crop on the player itself. You can keep playing or scrubbing while you crop, and nothing changes until you confirm.

| Control | What it does |
| --- | --- |
| **Blend** | Normal, Multiply, Screen, Overlay, Soft light, Hard light, Darken, Lighten, Color dodge, Color burn, Difference, Exclusion and Add, with opacity and horizontal or vertical flip. |
| **Mask** | Split, Filmstrip, Circle, Rectangle, Stars, Heart or Text, with position, rotation, size, rounded corners, feather, invert, and an outline and glow. |
| **Chroma key** | Removes a background color. Pick it on the player, then adjust intensity, edge feather and color spill. |
| **Custom removal** | **Paint removal…** paints away areas the key misses, with brush, erase and brush size. |

Check a key's edges against the actual footage underneath. Fine details that look clean against black may need another adjustment against a bright shot.

## Animate a move

1. Place the playhead at the start of the motion and set the first keyframe (◇) for the property you want to animate, such as position, scale or opacity.
2. Move the playhead later in the clip and set the ending value and keyframe.
3. Play through the interval. Use **Segment easing** to change how the motion accelerates or settles. Check the frame before and after the move as well as its midpoint.

For a ready-made entrance or exit, open **Animation** and choose an **In**, **Out** or **Combo** motion and its duration. Installed motion packs add more.

## Track a subject or stabilize a shot

To attach a label or overlay to a moving subject, select the **source video** and choose **Motion tracking → Track motion…**. Pick a distinct point in the player and let the analysis finish. Select the **overlay or text clip**, position it where it should start, then use **Pin to track** to select the tracked source. The overlay keeps its starting offset and follows the point. If the point drifts, select the source and choose **Track again…**.

To steady handheld footage, select the video clip, open **Stabilize** and choose **Minimal crop**, **Recommended** or **Most stable**. The editor analyzes the selected source range and prepares a processed copy. Check the edges of the frame for excessive crop. Choose **Off** to restore the original footage.

## Grade, filter or transition

![The Effects library: tiles preview each effect on a real photo, beside the Alpine Journal opening title.](../screenshots/effects.png)

| Goal | Tool |
| --- | --- |
| Correct an individual shot | **Adjust → Basic** for temperature, tint, saturation, exposure, contrast, highlights, shadows, whites, blacks and more. **HSL** and **Curves** target tonal ranges or colors. **Auto color** makes a first pass. |
| Check levels | **Scopes**: Waveform, Parade, Vectorscope and Histogram. |
| Reuse a look | Apply one of 53 **Filters**, a LUT (bundled, from a pack, or your own `.cube` via **Import .cube**) or a color preset. Hold a filter tile to compare before and after. **Save current look** keeps it in **My presets**. |
| Treat a span of the edit | Click an effect or filter with nothing selected to place it on the **Effects** track at the playhead, then stretch it over the shots it should affect. |
| Stylize a shot | **Effects** groups glitch, blur, distortion, film, light, particle and motion effects. Set the strength and optionally **Limit effect to a region**. |
| Blend neighboring shots | Choose a transition at their join and set its duration and direction. **Use this transition between every pair of clips** applies it everywhere. Review frames on both sides of the overlap, especially after a trim. |
| Change an authored effect | Select its effect slot in the inspector and edit the parameters that the pack exposes. |

![The Transitions library with live previews, collections and favorites, beside the project timeline.](../screenshots/transitions.png)

Lower **Playback quality** in the player menu if a heavy grade or effect stutters while you edit. Export always renders at full quality.
