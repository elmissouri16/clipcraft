# Editorial agent

CraftAI edits like an editor, not only like a tool runner: it logs the footage,
decides the story, proposes a plan, executes in a sensible order and critiques
its own result before finishing. The editing tools stay the same guarded
reducer actions as before, so every request remains one Undo step.

## Workflow

For a full edit, restructure, new short or "make it better" request the system
prompt directs the agent to:

1. Load the **editorial** tool group and read `edit_guide` (`workflow` plus the
   matching genre: `tiktok`, `youtube`, `podcast`, `tutorial`, `vlog`, `ad`,
   and `principles`).
2. Call `log_footage`: one cached transcription split into timed sentences,
   linked to visual shots, with filler, false-start and hook-candidate flags.
3. Decide the story and call `propose_edit_plan`. In **Review** mode, the
   agent waits on the **Edit plan** card. In **Autonomous** mode it can approve
   a new brief and continue. The user still decides when to replace a brief
   or rough cut they chose. Small requests and work within an already-approved
   brief skip the proposal.
4. When introducing a recurring visual style, finish a representative opening
   first. Use `review_section` to check up to 30 seconds of encoded output.
   Sample a reveal once its title has settled and check the subject throughout
   the portrait crop. Fix framing and readability before repeating the design.
   The agent reviews its own work in Autonomous mode.
5. Execute the remaining edit in order: format → `remove_retakes` (dry run first) →
   `remove_fillers` → `remove_silences` → story cuts → speed/zooms → b-roll →
   captions → titles → music (`get_beats` for music-driven cuts) → audio
   finishing and ducking.
6. Call `critique_edit`, fix high/medium issues (or explain why they are
   intentional), and inspect distinct title layouts, transitions and the ending.
   Export inspection samples pictures across the delivered file. Continuous
   local picture and audio diagnostics still cover the first 30 seconds.

### Action-led openings

Ask CraftAI to use the **Action first** style for footage where visible action
drives the story. The plan saves that profile with the project. It favors
stable framing, enough time to read each action, captions clear of movement,
and narration supported by useful source sound.

For each important line, the plan card shows the visual to find, the cue time
relative to the chapter start, the minimum hold, and the candidate's original
source range. A beat without a candidate displays **Footage still needed**.
The chapter comparison carries those approved cue timings forward. Each
alternative marks where the action is visible in its own footage, and both
previews use the same narration. Play them before choosing a cut.

Use `payoff_at_sec` for the chapter-relative moment the result should become
readable. Each rough-cut variant can mark its own original source `payoff_sec`.
Use `align_payoffs` to align those marks when the available source ranges allow
it. The chapter duration, shot order, narration and marked evidence stay in
place. Include shot framing in the recipe so the preview and applied cut use
the same crop. Compare the numbered encoded samples before and at the target,
then submit the verdicts together with `record_rough_cut_payoff`. In Autonomous
mode, a late sample alone cannot verify the requested cue. Correct the cut or
record the exception. Review mode leaves the choice with the user.

When refining one alternative in the same editing request, keep the stronger
recipe and its cue marks as submitted. The comparison can reuse its encoded
preview and exact cue verdicts, and return new frames for the changed option
and any cues still awaiting review.

`find_footage_actions` retrieves action ranges saved with `annotate_scene`.
Record an action only after inspecting different raw source frames. An
`inspect_frames` batch can return up to six source samples in one sheet. To mark
a payoff, include samples just before and after it. The search returns unobserved
ranges separately. Inspect tighter ordered frames or play the source when an
action is ambiguous.

For a local correction, `preview_beat_revision` renders before and after with
the surrounding joins. It can change the trim or source of one independently
narrated shot at its current duration, or adjust its static scale. The edit
protects other timed beats and chapters. The Agent panel applies a reviewed
proposal in Review mode. Autonomous mode uses `apply_beat_revision`. The
preview expires when the timeline changes, and applying it is one Undo step.

Set `finishing` on `review_section` to add a timestamped finishing report to
the encoded clip. It includes tracked framing, text and subject overlap,
encoded audio problems and local narration, music and source-sound levels.
Label audio roles before measuring. Pass the approved `chapter_id` and its
current start and end to review picture, narration cues, and finishing in
one encoded section up to 30 seconds. Each planned cue needs a verdict. Use
`beat_ids` to recheck the cues affected by a later change. True peak is
measured on the encoded preview. Listen to the preview and inspect any
untracked action areas before signing off.

### Automatic layout and subject checks

`review_section` reports timestamped overlaps among native titles, captions,
transparent stills and motion graphics. It decodes the alpha of the motion
graphic used in the export and measures each reviewed frame. Unavailable
graphics are listed separately. Use separate editable elements for labels and
progress indicators. Inspect the encoded images for intentional stacking and
elements baked together inside a single graphic.

For framing, inspect the raw starting frame and call `track_subject` with
`reframe: false` to record the patch while keeping the current crop. Review
reports when a saved patch is partly clipped, when its center goes outside the
picture, when a caption or graphic covers it, and when the track is too
uncertain to judge. These measurements follow the crop, placement and timing of
the clip. `tracking_candidates` prioritizes untracked shots that share time with
foreground layers. Recheck the same section after making a change.

Approving sends a normal chat message ("Approved. Carry out this edit plan…"),
so the queue, history and Undo behave as for any other request. Change… fills
the composer with "Change the plan: ". Only the latest reply's plan is
actionable, and only when nothing is running or queued.

## Tools

| Tool | Group | Edits | What it does |
| --- | --- | --- | --- |
| `edit_guide` | editorial | no | Workflow and genre recipes (`editGuide.js`). |
| `log_footage` | editorial | no | Sentences, shots, fillers, retakes, hook candidates, words per minute. |
| `remove_fillers` | editorial | yes | Cuts hesitations of the spoken language on word boundaries; `discourse` also removes "you know", "يعني"… |
| `remove_retakes` | editorial | yes | Lists false starts, restart cues and stutters; cuts only the ones named in `retake_ids`, keeping the later take. |
| `find_highlights` | editorial | no | Ranks hook/short candidates; `clip_length_sec` returns ready `keep_ranges` windows. |
| `propose_edit_plan` | editorial | no | Shows the plan card and waits for approval. |
| `critique_edit` | editorial | no | Score 0–100 and issues with time and fix. |
| `get_beats` | audio | no | BPM, beats, estimated downbeats and accents in timeline seconds. |
| `set_audio_role` | audio | yes | Label timeline clips as narration, music or other for editorial review. Use auto to clear the label. |

Set `audio_role` when placing audio with `import_media` or `add_media` if you know its role.
Mix review uses the labels to identify narration and check music over speech.

For caption spelling and punctuation, use `edit_caption_words` with
`replacements` and zero-based word indexes. Speech timestamps and neighboring
words keep their timing. Verify against the audio before supplying new times.
One Word playback gives short words more display time in preview and export.
When a cue is too dense, it shows the phrase together. `critique_edit` reports
these cases and cues that miss the project's frame grid.

### Transcript-driven cuts

Whisper's word times drift by roughly ±0.3 s between runs, so a cut placed
from the transcript alone can clip the neighbouring word and leave the filler.
Cuts are therefore checked against the audio (`electron/audio/speechCuts.cjs`,
IPC `agent:refineCuts`) on the selected speech sources. With no selection,
ClipCraft prefers identified narration and falls back to picture clips with audio.

- **Single-word fillers**: the short sounds between pauses within ±0.7 s of the
  transcript time are each recognized on their own (one batched whisper-cli
  run). Only a sound heard as a hesitation ("um", "uh", "ah", "امم"…) is cut,
  from inside the pause before it to inside the pause after it (biased late to
  include the decay). `[BLANK_AUDIO]` is not accepted as proof: Whisper also
  returns it for word fragments.
- **Retakes** (multi-word spans): each edge snaps to a real pause; the end edge
  takes the longest pause shortly before the redo, since a restart follows a
  noticeable pause.
- A span that cannot be confirmed — no pause around it, spoken together with a
  word, or not heard as a hesitation — is **skipped and reported** with its
  time and reason. Precision comes first: an unconfirmed filler stays.

Without the host (for example in unit tests) the tools fall back to transcript
boundaries and report `boundaries: "transcript"`.

All tracks ripple, as with `remove_silences`. After its own cuts the agent
remaps the transcript words through the cuts instead of transcribing again;
any other audible change invalidates them. After ripple cuts the original clip
IDs name only one piece of the split clip; `remove_silences` limits itself to
the selected clips, so a stale ID cannot remove the other pieces, but select
speech by track (`source`) to cover all of them.

Words with estimated timing are skipped unless `allow_estimated` is passed.
Default fillers are hesitation sounds only. Ambiguous words are excluded on
purpose: Darija "آه"/"ايه" mean "yes", "ام" means "mother", and Spanish "em"
is a Portuguese word, so auto-detected speech uses the unambiguous English,
French and Arabic lists. Discourse markers need `discourse: true`.

Retakes are detected three ways: a repeated three-word run within a few
seconds ("the best way is — the best way is to cut"), a sentence redone by the
next one, and an explicit restart cue ("sorry, let me start again", "من جديد").
Stutters ("I I think") drop the first repeat. The model is told to dry-run and
apply only real retakes by ID.

### Verbatim speech and word timing

Whisper tends to clean hesitations out of transcripts. Editorial tools request
a **verbatim** local transcript: whisper-cli receives a disfluent initial
prompt that biases decoding toward keeping "um"/"uh". The option is part of the
transcript cache key only when set, so existing caption transcripts keep their
cache entries; captions continue to use the clean transcript. Cloud engines
ignore the option.

Whisper sometimes reports a zero-length token. The transcript reader now gives
only that word a short span and marks it `estimated`; the other words of the
segment keep their measured timing (previously the whole segment became
estimated, spreading every word by length).

### Critique

`critique_edit` (`editorial.js`) checks:

- uncovered black gaps on the main track (an empty stretch under a title or
  overlay is a title card, not a gap);
- pacing: the longest stretch without a cut, zoom, overlay, title or effect
  (more than 6 s on vertical video, 12 s otherwise);
- the hook: something must change in the first 3 seconds;
- remaining fillers, retakes, late first words and pauses over 2 s (when a
  transcript for the current audio is known; `speech: "transcribe"` refreshes it);
- caption reading speed (over 22 characters/s), overlaps and safe area;
- title reading time and safe area;
- music above 40 % under speech without ducking;
- integrated loudness (−18 to −10 LUFS accepted) and true peak above −1 dBTP,
  measured with FFmpeg `ebur128` on the rendered analysis mix;
- long or overused transitions, and the target duration.

### Completion gate

Both the API loop and native `complete_edit` run one editorial pass before
finishing. Only structural issues **introduced by this request** count (gaps,
caption speed/safe area/overlap, title readability, music level, hook,
transition length; high or medium severity). The agent is asked once to fix
them or to explain why they are intentional; the next completion on the same
revision proceeds. Pre-existing problems and speech issues never widen the
user's requested scope.

A native turn that changed nothing — an answer or a proposed plan — no longer
needs `complete_edit`; any edit still requires a current, successful
completion.

### Beat grid

`electron/audio/rhythm.cjs` renders the selected sources (absolute placement
kept), decodes 11 kHz mono, computes a log-spectral-flux onset envelope,
estimates tempo by autocorrelation (biased toward common tempos), and places
beats with dynamic programming. Downbeats are the strongest 4-beat phase and
are labelled estimated. Calibration on synthetic click tracks: mean beat error
under 3 ms, worst under 10 ms. Call it before ripple cuts that slice the music.

## Verification

- `tests/unit/agents/test-editorial.mjs` — fillers (including the Arabic
  exclusions), retakes, word-boundary cuts, remapping, hooks, all tools against
  the real reducer, plan sanitizing, critique, the completion gate inputs,
  verbatim requests and cache keys, evaluation scoring.
- `tests/unit/audio/test-speech-cuts.cjs` — drifted transcript times still cut
  the verified filler; unconfirmed and glued fillers are skipped; no cut on
  timing alone; real FFmpeg decode.
- `tests/unit/agents/test-silence-scope.mjs` — `remove_silences` never cuts
  outside the selected audible clips (split pieces, photos, silent b-roll,
  narration-only selections); real FFmpeg.
- `tests/unit/audio/test-whisper-words.cjs` — zero-length tokens repaired per
  word, using a token pattern from a real whisper-cli run.
- `tests/unit/audio/test-rhythm.cjs` — tempo and beat alignment at 90/120/140
  BPM, downbeats, refusal of silence, the real FFmpeg decode and `ebur128` path,
  abort.
- `tests/unit/agents/test-agent-editorial-ui.cjs` — the real app: plan card,
  approval as the next message, footage log, retake/filler/silence cuts, beat
  grid on a 120 BPM bed, real loudness, completion and one-step Undo. Model and
  speech recognizer are fixtures by default. With `FVE_EDITORIAL_MEDIA` (a
  speech video) and `FVE_WHISPER_MODEL` (a local `ggml-base.bin`) it runs real
  Whisper, re-transcribes the delivered edit and checks that no more fillers
  are heard and content words survive; with `FVE_EDITORIAL_TRUTH` (known word
  positions) it checks every cut against ground truth.

Measured on 2026-11-07 (macOS, whisper base):

| Sample | Fillers cut | Words damaged |
| --- | --- | --- |
| Ground truth: phrases spoken separately with known gaps, 5 fillers, plus a music bed | 5 / 5, each covering 100 % of the filler | 0 (0 ms overlap with any word) |
| Continuous synthetic voice, 5 fillers run into neighbouring words | 1 / 5 (4 skipped with reasons) | 0 |

The second row is the honest limit: when a hesitation is spoken together with
the next word there is no pause to cut at, and the tool leaves it.

Measure editorial quality with real models using the
[agent evaluation harness](agent-eval.md).
