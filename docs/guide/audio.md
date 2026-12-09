# Audio and narration

Keep sound attached to picture while assembling shots. Move it to an audio layer when you need to trim it independently, overlap dialogue across a cut or mix it with music.

![The Audio library with its Library, Online, This project and Favorites views, beside the project timeline and its ambient music bed.](../screenshots/audio.png)

## Find sound

Open **Audio** in the left rail:

| View | What's there |
| --- | --- |
| **Library** | The installed sound library, when an asset pack provides one. |
| **Online** | Music and sound effects from Openverse, Soundza and MyInstants. [Online media and credits](media-projects.md#online-media-and-credits) |
| **This project** | Audio files already in the project. |
| **Favorites** | Sounds you starred, available in every project. |

**Text to speech** and **Credits** are in the same panel.

## Separate a clip's sound

Right-click an unmuted video clip that contains audio. Choose how the sound should behave after separation.

| Command | What the editor creates | When to use it |
| --- | --- | --- |
| **Extract audio** | An independent clip referencing the same media, with the original timing, speed and mix. The picture is muted. | Let dialogue continue under the next shot, or move a sound independently of its picture. |
| **Detach audio** | A separate audio file and a linked picture/audio pair. The picture is muted and the detached clip carries its mix settings. | Keep the sound in sync while trimming or moving the picture, with a separate file available for audio work. |

Play the join and solo the audio layer to check you have one copy of the signal. To move one member of a linked pair independently, unlink it first. [Timeline editing](timeline.md#layers-and-linked-sound)

## Shape the mix

| Control | Use it to |
| --- | --- |
| **Volume** | Set a clip's level, up to 200%. |
| **Fade in** and **Fade out** | Smooth the start and end of a clip (up to 5 seconds each). Recheck the fade after shortening the clip. |
| **Enhance voice** | Clean up dialogue locally at **Light**, **Standard** or **Strong**. You hear it in the preview and the export. |
| **Audio effects** | Presets (**Clear Voice**, **Podcast**, **Warm**, **Bright**) or individual controls: high-pass and low-pass, three-band EQ (±15 dB), pitch (±12 semitones), compressor, limiter, noise reduction, **Loudness normalize** to −14 LUFS and echo. |
| Track mute and solo | Isolate a problem before changing any clip settings. |
| Player volume | Adjust listening level only. To change the delivered mix, adjust clip and track settings. |

> [!IMPORTANT]
> Audio effects are applied on export. The preview plays the original sound, so render a short section to judge an effect. **Enhance voice** is the exception and plays live.

### Ducking and volume automation

Lowering music under speech is a job for CraftAI: *“Duck the music under the narration and bring it back up between lines.”* It writes volume points on the music clip that follow the voice. Plugins can write volume automation too. To remove the points from a clip, select it and choose **Clear automation** in the inspector.

## Add narration

Record a voice-over with the microphone button in the timeline toolbar. It records from the playhead, shows your level while you speak, and places the take on an Audio track. You can also import a recorded take or open **Audio → Text to speech**.

Text to speech supports Gemini, ElevenLabs and VoiceStudio, plus voices added by plugins. Choose a configured engine and voice, enter the narration and generate the audio. Then play the clip against picture and adjust its placement and level. Set the engine CraftAI uses by default in **Settings → Voice**. API keys go in **Settings → API keys**.

A separately installed VoiceStudio service can supply local voices through its extension. Install and trust the extension, enable the engine in Voice settings and test its address before generating narration. [VoiceStudio setup](voicestudio.md)

CraftAI can also write and voice narration for you: *“Write a 30-second voice-over for this montage and add it from the start.”* Multi-line narration with several timed lines uses Gemini's text-to-speech.

## Deliver sound on its own

Use the arrow beside **Export** and choose **Audio only (MP3)**, **Audio only (WAV)** or **Audio only (M4A)**. To export a single clip's sound, right-click it and choose **Export clip audio (MP3)**. Play a section with dialogue and music together before exporting. If a source is missing, restore access to the file and retry. [Export and delivery](export.md)
