# Agent editing and analysis

CraftAI reads live project structure, analyses the selected audible sources, and inspects actual video samples before making content-based edits. Analysis data is separate from timeline history.

## Attach timeline context to a question

Right-click a clip and choose **Add clip to CraftAI**. If that clip is already part of a multi-selection, **Add selected clips to CraftAI** attaches the whole selection across tracks. **Add clip time range to CraftAI** instead references everything overlapping that clip's interval.

For an arbitrary interval, Shift-drag on the timeline ruler, then choose **Add selected range to CraftAI**. The timeline's range-selection button enables the same gesture without Shift. Right-click the ruler or empty timeline space to select, attach, or clear a range. Selecting or attaching context does not move clips, seek, or send a message.

The chat composer shows up to four removable attachments. Click an attachment to seek to its start, then type the question and send. Each chat keeps its own pending attachments in the saved project. Selected clips follow their stable IDs to their current positions at send time; a time range keeps its absolute bounds. A deleted clip, foreign project reference, or range beyond a shortened timeline blocks sending until the attachment is removed or replaced.

Context includes the current revision, timeline bounds, overlapping clip IDs, layers, source-time mappings through trims/speed, text excerpts and effect references. Summaries are bounded and report omitted details. They contain no image bytes or media paths. The agent uses existing project, frame, scene and transcription tools when it needs more detail or visual/audio evidence. API providers and the native Codex/Claude loops receive the same reference data alongside the user's question.

## Reading the live timeline

CraftAI and external agents share the same timeline clock. The playhead, selected clips and Shift-drag ruler range can change between requests without changing the project revision. Read them again when the user says “here” or “this selection”.

| Question | Tool arguments |
|---|---|
| What plays here? | Call `inspect_timeline` with no arguments for the playhead or with `{"time_sec": 2.5}` for another point. |
| What did I select? | Use `{"focus": "selection"}` for selected clips, or `{"focus": "range"}` for the ruler selection. |
| What overlaps this interval? | Use `{"start_sec": 2, "end_sec": 4}`. The end is exclusive. Follow `next_offset` for more clips. |
| Does the cut look right? | Call `inspect_frames({"cuts_sec": [2, 3]})` to compare the last frame before each cut with the first frame at or after it. Each pair uses the project frame rate. |
| Which media can I insert? | Call `get_project({"scope": "media"})`. Use the library media ID for insertion and the returned clip ID for later edits. |

Times use timeline seconds unless a field names the source clock. In a transition, editable bounds can differ from playback bounds. `handle_only` marks footage available only for the blend at the requested time. Target the owning clip to edit an attached effect.

At a point, `picture_at_time` gives the evaluated transform and opacity before compositing. `mix_gain` includes volume automation, fades, mute, solo and the linear Main crossfade. A routed layer can be obscured, and a nonzero gain does not prove the recording contains sound. Use `inspect_frames` for actual pictures and `transcribe` for speech.

## Applying related edits

Use the `sequence` tool group for `edit_timeline` in the API loop. Native and external agents can call it directly. Take `expected_revision` from the latest inspection. A dry run reports the proposed timeline changes without creating clips, changing history or satisfying a failed operation. Recheck the revision and apply the same steps with `dry_run: false`.

```json
{
  "expected_revision": "<revision from inspect_timeline>",
  "dry_run": true,
  "steps": [
    { "tool": "add_media", "args": { "media_id": "<library video ID>", "as": "overlay", "start_sec": 2, "source_in_sec": 8, "duration_sec": 2, "muted": true } },
    { "tool": "split_at", "args": { "clip_id": "$1", "time_sec": 3 } },
    { "tool": "set_transform", "args": { "clip_id": "$2", "opacity": 0.5 } }
  ]
}
```

The example places source seconds 8–10 over timeline seconds 2–4 and lowers opacity on the second half. Each step sees the preceding result. `$1` identifies the insertion, `$2` the right piece and `$2.left` the left piece. References are local to this call. Use the returned IDs for later calls. A step marked `removed_by_later_step` produced a clip that no longer exists.

A sequence accepts up to 16 supported editing steps. A failed step leaves the current document intact. On a stale revision, re-read the relevant span before retrying. Review `changes` for new, removed, updated and shifted clips, including linked partners. If rows were omitted, inspect the affected interval. Preview the resulting frames and follow the usual completion checks.

## Timeline edits

Agent `cut_range`, `keep_ranges`, and `remove_silences` use one timeline time map. Captions, overlays, audio, effects, and markers follow removed intervals. Detached picture/audio pairs are sliced together with distinct IDs and links. An affected locked layer blocks the whole range operation.

Agent speed changes use a piecewise timeline clock: captions/words, effects and markers retime; crossing media split into source-continuous pieces with adjusted rates; detached links and transitions follow the same clock. A boundary through an unrepresentable processed-audio, continuous-preset or fade envelope, or a required rate outside the supported range, fails before mutation. Ordinary manual speed controls retain their existing behavior.

Range endpoints align to output frames; the rounded end reported by the project reader remains usable on sped-up clips. Transition overlaps retain the exact remaining timeline overlap through preview, frame inspection, and export. Normal manual transition duration changes clear that derived overlap.

Failed operations retain distinct IDs. An unchanged retry can resolve its own failure; corrected parameters use `retry_of`. An unrelated successful call cannot hide an earlier failure.

Tools report `applied`, `unchanged`, or `blocked` from the resulting project and check requested fields, additions, deletions, and range duration. A model decision or asynchronous result cannot apply after an external document edit revokes the request. All owned edits form one Undo checkpoint even at history capacity. An old chat Undo button is hidden after newer document edits.

`get_project` distinguishes main-track export duration from total timeline extent. It exposes layers, locks/visibility/mute/solo, links, markers, source ranges, effects, and animation data. Use `clip_ids` or `details:true` for exact clip fields; keyframe `t` values are source seconds, while editing tools accept timeline seconds. Live playhead/selection are returned even for an unchanged document revision. Library insertion accepts exact `media_id`; ambiguous names are rejected.

Use `dimensions: { width: 1080, height: 1920 }` on `export_video` and `export_project_folder` when a delivery specifies that exact portrait size. The request can select the current project size or one of its proportional export sizes. `resolution` is a longest-side limit, and `resolution: 0` uses the project size. The editor probes the encoded video and verifies its dimensions before publishing a project folder.

CraftAI and external agents can use `save_project` to save the editable project. Omit `path` to save to the open project's file. Pass an absolute `.clipcraft.json` path in an existing folder on the first save or to bind the open project to a new file. An existing unrelated project or chat file is protected. Use `export_project_folder` for a portable copy with media.

When `track_subject` fails, read `tracking_failure` for the affected source and timeline times. Pass `retry_inspection` to `inspect_frames` for the exact raw start of the clip. Pick a clearer patch and pass the returned `failed_operation_id` as `retry_of`. If the shot needs a shorter segment, inspect that segment's own starting frame.

## Smooth motion

The agent reviews rendered sections as still images, so it cannot see motion. It measures motion instead.

- **Continuous keyframes.** Every other easing shapes one segment on its own: `in`, `out`, `inout`, `spring` and `back` come to rest at their keyframe, and `linear` changes speed abruptly there. A move through five keys therefore stops and restarts five times.
  - Easing `continuous` (`src/features/timeline/anim.js`) makes a run of keys one cubic curve. It starts from rest, carries its speed through every key, and arrives at rest.
  - It never overshoots a key: where the value turns back, it slows to a stop.
  - The inspector offers it as the **Continuous** chip under Segment easing.
- **`move_along_path`** (`src/features/agent/pathTools.js`) moves a clip through 2–24 waypoints as one journey.
  - Waypoints are spaced by distance for an even speed, with longer first and last legs for a gentle start and arrival.
  - With `orient`, the picture turns to face its direction of travel.
  - The result is ordinary continuous keyframes at the waypoints, so it stays editable.
- **Measurements.** `src/features/timeline/motionQuality.js` samples the same state the preview and the export draw, frame by frame, and reports:

| Measurement | What it means |
| --- | --- |
| Stops | Stop-and-go at a key; a hold of 0.25 s or more is not a stop |
| Reversals | Zoom by 4 % or more, or a pan by 2 % of the frame or more, changes direction; marked `after_hold` when a real hold comes first |
| Jerks | The speed jumps suddenly from one frame to the next |
| Rotation jumps | More than 10° in one frame |
| Very fast moves | A sustained pan above 1.5 frame widths per second, or a zoom above 120 % per second |

  Overlay entrances and exits (pops, fly-ins) are not judged for jerks or speed.
- **Where the measurements appear:**
  - `add_keyframes` and `move_along_path` return them.
  - `review_section` reports them per clip, under `planned_motion`.
  - `critique_edit` reports them as `motion_stop`, `motion_jerk`, `motion_rotation_jump`, `motion_reversal` (camera only) and `motion_fast`.
  - The completion gate requires fixing stops, jerks and rotation jumps that the request introduced.
- **Tests:**
  - `tests/unit/agents/test-agent-smooth-motion.mjs` covers the tools, the critique and the review.
  - `tests/unit/export/test-continuous-motion-export.mjs` measures a dot on rendered export frames: per-key `inout` stops at the middle waypoints, `continuous` keeps moving.
  - `tests/unit/agents/test-smooth-motion-ui.cjs` runs the real app.

## Motion graphics

The agent draws custom graphics from scratch: charts, buttons, callouts, lower thirds, diagrams
and map routes. They are written for the video's style; there is no template catalogue. Plan and
measurements: [motion graphics](../design/motion-graphics.md).

- **Tools** (`graphics` group, `src/features/agent/graphicsTools.js`):
  - `graphics_guide` gives the component format, the toolkit, design rules and four reference
    components (a chart, a call-to-action button, a lower third, a photo card) to learn from. The
    toolkit answer also lists the library's pictures by media id.
  - `add_graphic` renders the agent's component and places it as a full-frame transparent overlay.
    Set `graphic_role` to `title` for readable opening titles or `decorative` for logos and accents.
    `edit_graphic` can change the role on its own.
  - `edit_graphic` re-renders it with merged inputs, new code, fonts or duration. The clip keeps
    its position, keyframes and effects; the old render leaves the library.
- **Rendering** (`electron/graphics/`):
  - The component runs in a locked-down hidden window: sandboxed, no Node, no network, its own
    session, seeded randomness, a fixed clock, a one-time-token bridge and a time limit per frame.
  - Each SVG frame is rasterised in a canvas into a transparent RLE video (export) plus a
    transparent VP9 copy (preview, at every playback quality).
  - Renders are kept by content hash under user data; identical requests reuse them.
- **What the agent gets back:**
  - up to six sample frames over grey (grey is transparent) as one contact sheet;
  - component errors with their line number;
  - `design_warnings`, measured while rendering: text under 3 % of the frame width, the picture
    standing still for more than 2.5 s, or a graphic longer than 15 s.
- **In the editor** (`src/features/graphics/graphicMedia.js`), a graphic is a graphic, not a
  plain video:
  - The media library lists graphics under Generated ▸ Graphics, with a Graphic badge.
  - "+ Add", double-click and drops always place it over the whole frame at the playhead, never on
    the main track (enforced in the reducer).
  - The inspector opens on a Graphic tab showing the inputs the component declares. The sandbox
    reports them; the editor never runs the code. Text, numbers, colours, on/off, choices, X/Y
    points, library pictures (a searchable thumbnail picker), and recursive data forms get proper
    controls, alongside the duration. Objects, primitive/mixed lists and nested records adapt to
    their values, including legacy JSON declarations. Optional nested fields/items metadata gives
    them labels, choices, image controls, defaults and list bounds. Closed groups mount on demand;
    collections show one page at a time while validation covers all entries. An advanced JSON
    editor remains available. See [the data field contract](../design/motion-graphics-inputs.md).
    Numeric min/max/step,
    units, labels, descriptions and groups are supported; bounded numbers also get sliders.
    Choices keep their original value types. Invalid numbers, choices and JSON keep the last valid
    settings. Valid changes are saved on the clip immediately and preview live in a persistent,
    locked-down graphics sandbox; the editor never executes component code. Preview requests follow
    the timeline clock, coalesce old input values, and reduce raster resolution for slow components.
    After adjusting, a background job prepares the full-quality render and swaps it in without
    another Undo step. A slider gesture or a short typing burst is one Undo step. Draft settings
    survive saving/reopening, and export waits for their current full-quality renders.
    `graphics_guide inputs` documents the contract: expose meaningful motion, appearance and
    content settings for any generated graphic and wire each into the component. Internal
    motion rate is separate from clip duration. Old components retain their fields; previously
    hard-coded settings need a component revision before they can become controls.
  - A new canvas size or frame rate re-draws every graphic, and so does opening a project whose
    cached graphic files are gone. A re-draw is not an Undo step of its own, and during an agent
    request it belongs to the agent's edit.
- **Fonts:** fonts come from the app's bundled `@font-face` rules and are embedded in the graphic.
  - "Inter" finds "Inter Variable".
  - A missing weight uses the family's nearest bundled weight.
  - A family that is not bundled is refused, with the list of available families.
- **Pictures:** an input of type `image` holds the media id of a library picture; the project
  never stores the picture itself. When a graphic is drawn, the editor sends the ids its inputs
  name together with their file paths (`src/features/graphics/graphicImages.js`). The main
  process prepares each file once (`electron/graphics/images.cjs`): decoded with FFmpeg, shrunk
  to the canvas side, re-encoded as JPEG, or PNG when it has transparency, and kept in memory by
  file identity, so the live preview, the full render and later re-draws prepare nothing again.
  The picture travels to the sandbox with the job like a font, and the component reads it with
  `kit.image(id)` as an inline data href, the only kind of image an SVG drawn as an image may
  show (the sandbox may load neither files nor blob URLs). `kit.image` returns null when no
  picture is chosen. The render key covers the picture's content, so a replaced file re-draws and
  an unchanged one never renders twice. At most 8 pictures per graphic and 24 MB together; a
  video or a file that is not a picture is refused by name.
- **Tests:**
  - `tests/unit/agents/test-agent-graphics.mjs` covers the tools against the real reducer.
  - `tests/unit/agents/test-graphic-images.cjs` covers picture preparation with the real FFmpeg:
    shrinking, JPEG/PNG choice, the file-identity cache, refusals, limits and the render key.
  - `tests/unit/agents/test-graphics-ui.cjs` runs the real app: a button over a video,
    transparent in preview and export and pressed later in the export; edits; errors; a US-state
    population chart on an empty project; a photo card showing a library picture in the preview
    and the export, swapped through the inspector's picker, with its raster cost measured.

## Speech and silence

Silence analysis defaults to the audible full mix, including detached and overlay audio. `remove_silences` only removes pauses inside the selected, audible clips (the host returns where they play, using the same rules as the analysis render): stretches where nothing selected plays — other clips, photos, silent b-roll, or pieces of a clip that earlier cuts split under new IDs — are never cut, and the result reports how much of the timeline was analysed. `source` can select `all`, `video`, `overlay`, or `audio`; `clip_ids` isolates particular sources without changing their absolute placement. A source with no audible clips fails rather than treating synthetic silence as removable footage. Background music can mask pauses, so select speech clips when that is the intended analysis.

Transcription supports local or configured cloud engines, source selection, time bounds, search, and pagination. Word timings and their measured/estimated provenance survive retrieval and caption generation. Caption regrouping uses supplied word boundaries; inferred boundaries are labelled estimated. Creating captions reuses the transcript rather than running inference again.

Use `edit_text` with `clip_id: "captions"` and `range: { start_sec, end_sec }` to change caption position or appearance for one shot. This styles every caption whose cue starts at or after the range start and before its end. Words, cue lengths and word timings stay intact. Omitting the range styles all captions.

A bounded local cache fingerprints audible edits, source files, and engine options. Title, crop, and color changes reuse speech work. Audio edits or replaced files invalidate it. Stop cancels decoding, inference, downloads, and cloud requests; incomplete results are not cached as success.

## Narration and speech limits

`add_voiceover` speaks one clip. `add_narration` speaks 2–40 lines with **one** Gemini request
(`electron/audio/narration.cjs`): the lines are read as paragraphs with a requested pause between
them, ffmpeg finds the pauses, and the N−1 pauses that best match where each line should end by its
share of the text are the cuts (short pauses inside a line stay in it). Each line becomes its own
audio clip; a line without `start_sec` follows the previous one after `gap_sec`. When the pauses do
not fit the lines (the voice ran lines together) each line is spoken on its own request instead and
the result says so. Lines are cached, so the same narration asked again needs no request.

Google limits Gemini TTS requests per model and API tier (per minute and per day), separately from
the project's spend cap. `electron/audio/geminiTts.cjs` reads only the quota id, its value and the
retry delay from a 429, never the provider message:

- per minute: speech requests run one at a time, and a limit is waited out (as long as Google says,
  up to 65 s, three times); the result carries `rate_limit_wait_sec` and tells CraftAI to group lines
  into `add_narration`;
- per day: no retry; the model is remembered as out of requests until midnight Pacific time (per key,
  in memory) so later calls fail without a request. The tool result carries `provider_limit`
  (`kind`, `model`, `requests_allowed`, `resets`, `other_model`) and `next` advice: switch to the
  other Gemini model with `retry_of`, otherwise finish the rest and tell the user what is missing.

A failed `add_voiceover` can be replaced by `add_narration` (and the reverse) when the new call names
it in `retry_of` (one id or a list). Real-app check: `tests/unit/audio/test-gemini-tts-ui.cjs`
(simulated Gemini, real IPC, FFmpeg and tool loop).

## Scenes and storyboard

1. Load the media tools and call `analyze_scenes`. Source shot IDs are cached by file fingerprint and detector options; timeline occurrences are projected fresh through trims, speed, transitions, and overlay layers.
2. Call `get_storyboard` or `inspect_frames`. `source:'media'` uses `media_id` and explicit `source_times_sec` to inspect library footage before insertion. `source:'clip'` shows raw footage at timeline times; `source:'timeline'` shows the composition.
3. Inspect the attached images before calling `annotate_scene`. Observations require raw frames from the same shot and file, presented to the configured model in the current request. Stored provenance includes sample times, image hashes, source fingerprint, and provider/model.
4. Search observed descriptions/tags or current transcript/caption excerpts with `analyze_scenes({query:...})`. Use the returned live clip IDs and timeline ranges for edits.

The detector finds visual shot candidates, not semantic events. Long shots have paged interval samples. Still frames cannot establish continuous motion or audio, and layer eligibility alone does not prove visibility through an overlay or mask.

## Image context and completion checks

At most six bounded JPEG frames are attached to a model step. Tool results and saved conversation contain handles and metadata, never image base64. Codex uses local image files; other adapters use transient typed image inputs, including Claude Agent SDK. Models without vision must surface an error; fallback preserves image evidence.

After visual edits, completion requires structural validation and current-revision composed samples sent through another model step.

Changed main-track video shots get separate samples near the beginning, middle, and end when the shot contains enough frames. This includes footage whose motion was baked into the source. Inspect coverage across the shot before calling it ready.

For narrated edits, plan the important lines around something the viewer can see, such as an action, a step, a comparison, or a specific detail. Pass up to two timed lines and their expected picture in `review_section.narration_beats`. The rendered samples are tied to each cue. Use `record_narration_review` to describe the evidence and record a direct match, a mismatch, or intentional supporting footage. A mismatch keeps completion pending in that request. Repair the shot and reuse the same beat ID when reviewing it again. A change to the picture or audio in that beat's range requires fresh samples. The agent judges the samples and can use context, reaction, or illustration where those serve the line.

`review_section` reports encoded softness candidates and large source enlargements. Softness is a sampled edge signal and can reflect intentional focus or motion. Compare it with the original subject. Source enlargement uses the current crop and transform at the project size, so re-importing an upscaled file loses that part of the evidence. Use shorter sections to see more than one sample per shot.

For `track_subject`, pass `subject_bounds` from the inspected raw start to distinguish the visible subject from the texture patch that the tracker follows. The tool refuses a fill reframe whose tracked subject bounds cannot fit. Trim the shot, choose a different source, or frame it more widely, then check the composed result.

Overview checks tile 2–6 captured frames into numbered **contact sheets** of up to 1024 px, with three cells per row for vertical video and two for horizontal. The completion check can attach up to four sheets per pass while storyboards use one. Each cell keeps its frame ID and exact timestamp. Measured on the configured Codex model, six 576×1024 frames cost about 4,500 image tokens and one sheet about 1,100, with caption-sized text still read correctly. A frame seen only in a sheet counts as evidence for scene notes. Subject tracking needs a full-size inspection of its starting frame. Explicit `inspect_frames`, section reviews and export inspection also send full-size frames. When a sheet cannot be built, completion returns the separate frames that fit within the six-image attachment limit and queues any remaining timestamps for the next pass. Native Codex replies show the token usage the provider reports for that reply. Failed mutations or failed captures cannot become a successful final claim. Sampling is evidence about the selected moments, not continuous playback validation.

## Resume a long edit

Use **Editing approvals** in the Agent panel. **Review** pauses for the brief
and rough-cut choice. **Autonomous** lets the agent take those decisions and
continue working on the open project. It still pauses before replacing a
brief you approved or changing a cut you chose. Opening a project starts in
Review mode. The setting applies to CraftAI and external MCP sessions.

For a substantial edit, the agent can save a proposed brief with the audience,
opening, recurring visual and audio choices, and chapters tied to original
media ranges. Choose **Approve plan** in the Agent panel, or reply in the chat
("go ahead", "yes, but keep the intro", "forget the plan"), to answer it. An
approved brief becomes current. The agent can only record an answer to a plan
that was waiting before your message, never approve one it has just proposed. A pending proposal pauses agent edits until it is approved or
dismissed. Manual editing stays available. If it changes the proposed
timeline, ask the agent to refresh the proposal before approving.

CraftAI and external MCP share the approved brief and chapter progress. After
reopening the project or changing agents, `get_edit_plan` returns that state.
Pass a `chapter_id` to read a single chapter's evidence and notes.
`update_chapter_checkpoint` records progress and outstanding work against the
current approved plan ID. Ready and reviewed checkpoints include a live
timeline range. A composition change in that range marks the chapter as
**Needs review**. The chapter read includes changed clip IDs when known,
and its notes describe what the agent inspected.
Checkpoints are saved with the project and survive timeline Undo. Approving a
replacement brief starts its chapters with fresh checkpoints.

### Compare two rough cuts

After a brief is approved, CraftAI and external agents are instructed to
compare two cuts before placing picture for a new narrated opening whose
visual reveal has two credible options. You can also ask for a comparison
for a specific chapter. Each preview can use 1–8 shots from the project
library for a total of 1–30 seconds. Each shot has an original source range
and a reason. A shared narration range starts both previews with the same
audio and lets you compare the timing of the reveal.

For shared narration, the agent can give `beats` for the hook and key lines.
Set `at_sec` relative to the start of the narration trim and set
`min_hold_sec` to the time the visual needs to read. Each alternative's
`reveals` mark where that visual appears using a zero-based `shot_index`
and `start_sec` and `end_sec` in original media time. The **Narration and
reveals** section shows cue timing and hold for both cuts. The agent receives
encoded frames from both previews and can request up to three specific
`focus_beat_ids` when proposing or refreshing a comparison. Timings come
from the declared ranges, and sampled frames let the agent check visual fit
at specific times.

Open **Compare cuts** in the Agent panel, play both previews, and choose the
one you want to keep. The project saves the choice and ordered source ranges.
In Autonomous mode, the agent can choose and save its reason. Either agent
can read the selected cut using `get_edit_plan` with `chapter_id`.
Preview videos are kept in a bounded local cache. If the preview is missing
or its source changes, the agent can re-render the comparison using its
saved ID.

Use **Apply chosen cut at playhead** for an empty gap or the end of Main.
ClipCraft inserts editable clips with the saved trims and narration as one
Undo step. Existing picture stays in place. Agents use
`apply_chapter_rough_cut` with the exact timeline start, which returns any
beat timing on the project clock.

After the next chapter is on the timeline, `review_chapter_join`
renders a short local section on both sides of the boundary, with sampled
frames and audio diagnostics. Agents can use that evidence and timed dialogue
to record follow-ups at specific times in the chapter checkpoints.

## Verification

Regression suites cover range identity/link safety, mutation contracts, audible-source analysis, transcript reuse/timing, scene mapping/cache/evidence, and every image transport. Isolated Electron smoke modes `agent-editing`, `agent-audio`, and `agent-scenes` drive the real chat/UI/IPC and FFmpeg. Speech inference is injected in the audio smoke; `agent-vision` also supports a bounded live Codex check using `FVE_CODEX_VISION_LIVE=1`.

No installer is required for these checks. Pushes require an explicit user instruction as stated in `AGENTS.md`.

## Edit and Agent workspaces

Use **Edit | Agent** in the top bar to switch workspaces for the same project.
Edit keeps the full editing layout and floating CraftAI assistant; **Expand** in
that assistant opens the same conversation in Agent mode.

Agent mode places the conversation beside the preview, with a compact timeline
below the preview. Drag the conversation and timeline borders to resize them;
**Expand timeline** enlarges the timeline; **Compact timeline** restores the smaller view. **Media** and **Properties**
open one docked tool panel at a time beside the preview. The preview resizes
to remain fully visible; the conversation stays accessible while using those tools.

Import footage from the empty-state action or Media drawer, then describe the
video. Suggestions in Agent mode fill the composer for review before sending.
For an existing edit, the composer's clock button (**Attach selected clips**)
and timeline ruler range selection focus a request on particular material; the
model chip beside the Send button changes the model for the next message.

Edits apply live. Stop, activity details, completion receipts, and the current
request's Undo remain available. Changing workspaces preserves requests,
drafts, attachments, selection, playback position, and timeline view. Manual
document edits retain the interruption and continuation behavior described above.
The last workspace and separate panel dimensions are remembered on this PC;
they are not project edits.

## Conversation and message queue

While CraftAI is working, keep typing and press Enter or the queue button to
add another instruction. Shift+Enter inserts a new line. Messages run one at a
time in the order shown, each with its own reply and Undo checkpoint. A queued
message keeps the clips/range attached when it was added; those references are
refreshed against the live timeline when its turn starts.

The queue shows each pending instruction. Pause it, edit a message in place,
remove an attachment, or remove a message without changing the composer draft.
Editing a queued message pauses submission until **Resume queue** is selected.
Stop ends the current request and pauses remaining messages. Provider errors,
manual-edit interruptions, and unavailable attachments also pause the queue.
Completed edits remain available for review and Undo.

Queues belong to their chat and are included in project autosaves. Reopening a
project always restores queued instructions paused; it never submits saved
instructions automatically. Starting or selecting another chat keeps that
chat's queue separate.

The timeline displays **Agent working** while preparing/reading, **Agent editing**
after owned document changes, and a stopping/interrupted state when applicable.
The strip offers **View chat** and **Stop** and clears when the request ends.
Manual controls remain available and take priority over agent edits.

### Spotlight and trail on the timeline (2026-11-10)

While a request runs, the timeline shows what the running tool works on: its clips carry a violet
inset ring with an animated informational stripe and a "CraftAI · <tool title>" chip on the first of
them (`agent-live`), and a requested time range (a cut, a placement, a zoom) is a `tl-agent-range`
band with a ruler chip. The scroller reveals an off-screen target by scrolling, never zooming, unless
playback follow-scroll owns it or the user wheeled or pressed in the timeline in the last two seconds;
the newest target always wins. Each finished change leaves a trail: the changed and created clips get a
1 px ring and a ✓ mark (`agent-done`), cut seams a thin line. Six seconds after the request ends the
trail fades out; an undo, redo or project load after the run clears it at once. A manual edit that
interrupts the agent drops the spotlight in the same render the strip turns "Agent interrupted" and
keeps the trail of the edits that did happen. None of this touches history: the focus state lives in
App (`agentFocus`), fed by CraftPilot from the turn's steps, whose `activity.targets` come from
`src/features/agent/toolTargets.js` (arguments on the running event; reducer actions, a content diff
that ignores pure ripple shifts, and created ids on the done event). Reads spotlight what they look at
and leave no trail. An outside MCP agent (docs/guide/external-agents.md) gets the same treatment: its
host's activity events feed the same state through `src/features/agent/externalFocus.js` (one edit is
one run, ended by `complete_edit`, a read-only call, an interruption or Disconnect), and the chip and
marks carry the client's name ("Claude Code · Adding text") instead of CraftAI. The edit's own Undo
commit lands in the render that ends the run, so only a history move after that clears the trail.
`tests/smoke/smoke-agent-spotlight.cjs` (launcher `tests/unit/agents/test-agent-spotlight-ui.cjs`)
proves all of it in the real app; `tests/unit/agents/test-tool-targets.mjs` pins the mapper, and
`tests/unit/agents/test-external-focus.mjs` the external mapping, which `tests/smoke/smoke-external-agents.cjs`
shows in the real app over MCP.

Activity expands during a request and collapses after successful replies in
Agent mode. Reading earlier messages stops automatic scrolling; **Latest activity**
returns to the current turn. The composer and its Send/Stop controls remain
visible while the conversation, queue, attachments, and long drafts scroll
within their own bounds.

`tests/unit/agents/test-agent-chat-ui.cjs` drives these paths through an isolated
Electron window with deterministic provider reasoning and real tools/history.

## Image attachments

Use the paperclip in the composer, drop images onto the chat, or paste an image
from the clipboard. Attach up to six images of 20 MB each. Thumbnails can be
removed before sending; each queued instruction keeps its own references.
Sending only images creates a request to review them. Attaching references does
not insert media into the project or change the timeline.

The chooser accepts PNG/JPEG, WebP, GIF/APNG, BMP, TIFF, AVIF, HEIC/HEIF, SVG,
ICO, Photoshop and additional camera/still-image formats. Decoding uses bundled
FFmpeg, an isolated Chromium image decoder, and macOS ImageIO where available.
An unavailable decoder or damaged file produces an attachment error. Animation
and multipage inputs use the first frame. SVGs are rasterized with scripts and
external resources blocked. The selected model still needs image understanding.

Originals remain in the application's local `chat-images` storage. Providers
receive bounded JPEG previews as actual image inputs: native Codex local images,
Claude image blocks, or the selected API provider's image transport. Image
attachments are reference material, separate from composed-timeline evidence.
Project files, drafts, queued instructions and messages save metadata/IDs rather
than image bytes. Reopening on the same computer retains those references;
moving a project to another computer requires attaching the images again.
Missing current attachments block sending until removed or reattached. Historical
images unavailable locally are identified as unavailable rather than presented
as visual evidence. A new native session receives recent available images from
its saved conversation.

`tests/unit/agents/test-chat-images.cjs` checks provider input schemas, persistent
references, bounds and missing-image handling. `test-chat-images-ui.cjs` exercises
real picking, decoding, clipboard/drop events, queued image messages, restored
drafts and responsive layout in Electron with deterministic provider reasoning.
