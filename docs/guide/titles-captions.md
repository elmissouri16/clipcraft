# Titles and captions

Use a title for text you place and time yourself. Use captions for a sequence of cues aligned to speech. Both can be styled and animated in the editor.

## Add and style a title

Open **Text** and pick one of 54 templates, grouped into Captions, Titles and Labels, or search for one. Add it at the playhead, select the clip, edit its words in the inspector and drag its edges to set its duration.

![The Text library of title and caption templates beside the Alpine Journal opening title.](../screenshots/text.png)

The text inspector covers font, size, bold, italic, underline and uppercase, alignment, letter spacing, line height, maximum width, rotation and position. Check them in the project's final aspect ratio.

| To | Use |
| --- | --- |
| Make text stand out on a busy shot | An outline, shadow or one of the **Bubbles** backgrounds. Check light and dark frames. |
| Add a stylized look | Text **Effects**: Glow, Neon, Gradient, Chrome, Fire, Ice, 3D, Retro, Double Outline, Hollow, Glitch, Soft Shadow and Emboss. |
| Animate it | Entrance and exit presets, by **Whole text**, **Word by word** or **Letters**, plus loops such as Pulse, Float, Wave, Shake or Glitch. |
| Follow the spoken word | **Word highlight**: Color, Box, Scale Up, Word Sweep, Marker, Word Reveal or One Word. |

Play the full title to see whether it can still be read before it disappears. [Caption animation sample](../media/sample-caption-animation.mp4)

![A caption selected in the timeline with the text inspector open on the right.](../screenshots/captions.png)

## Generate captions from speech

1. Open **Captions**. Choose the engine:
   - **Local · free** runs Whisper on your computer. Pick **Fast**, **Accurate: Arabic** or **Moroccan Darija**. Each model downloads once on first use (about 150 to 575 MB).
   - **Cloud · API key** sends the audio to Groq, OpenAI, Deepgram or ElevenLabs, only when you generate, using your key from **Settings → API keys**. It's usually much faster.
2. Choose the language, or **Auto-detect**. Arabic includes Darija. French, English, Spanish, German and Turkish are also listed.
3. Under **Transcribe**, choose **Video + Audio track**, video clips only, or the audio track only.
4. Set **Max line length** and **Words per line**, then **Generate captions**.

Review the timed cues on the text track. Play through a phrase to check both the spelling and where the words change. Select a cue to correct it, choose a **Caption style** and apply it with **Apply to all main captions**. Use **Regenerate** after changing the source speech, and **Remove auto captions** to start over. To add a cue by hand, use **Manual caption → Add caption**.

If no cues appear, play the source and check that it contains audible speech. Then check the engine, model and language before repeating transcription.

## Import an SRT file

Use **Captions → Subtitles (.srt) → Import .srt file…** to bring in existing cue text and time ranges. Imported subtitles get their own style and their own **Remove imported subtitles** command. The **Words per line** setting applies to imported cues too, so longer cues are split. Check the first and last cue against the audio, particularly when the subtitle file came from a longer source or an earlier cut. SRT cue timing does not provide individual word timings.

CraftAI can export the captions as an `.srt` file: *“Export the captions as subtitles.”*

## Fonts and languages

The font picker has about 80 fonts: Popular, Display, Elegant, Script, Arabic and Basic. Some are system fonts. **Add font** imports a TTF, OTF or WOFF file that every project can use. A missing font shows a warning in the player and blocks export until you restore it or choose another.

Right-to-left text is detected per run, so Arabic and Hebrew lay out correctly next to Latin text. Arabic, Hebrew, Indic and Thai scripts animate word by word so joined letters stay intact. Scripts without spaces, such as Chinese, Japanese and Thai, split at word boundaries. When moving a project, make the same fonts or font packs available on the destination machine. [Font loading and export](../architecture/fonts.md)

## Translate or restyle

The optional caption translation extension reads a source track and lets you review the original and translation before making a separate caption track. Check which track is visible before exporting. [Caption translation example](../../examples/extensions/caption-translation/README.md)
