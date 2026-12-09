// CraftAI's editorial playbook: how an experienced editor approaches each kind
// of video. Returned by the edit_guide tool on demand so it does not weigh on
// every request. Numbers are starting points; the footage and brief win.

export const EDIT_WORKFLOW = `Editor workflow for any substantial edit (full edit, restructure, "make it better", a new short):
1. Understand: log_footage (speech, sentences, shots, fillers, retakes, hook candidates). Read the user's goal, platform and length.
2. Decide: pick the hook, order the kept sentences, and decide what to drop. For important spoken actions, steps or details, plan what the viewer should actually see at that cue. Choose footage showing the action or detail, or a supporting shot that explains it. Use closer angles for a specific detail, wider angles for relationships and whole-body movement. Give abstract or emotional lines room for context and reaction.
3. Propose: call propose_edit_plan and follow its approval status. Skip for small fixes or when continuing the approved brief. For narrated action or detail, save chapter beats with the spoken line, chapter-relative cue, visual, minimum hold and inspected original source range. Leave source out when footage is missing. For an action-led explainer, suggest style_profile action-first when it fits the brief. Follow its rules once approved.
4. For a new narrated opening that hinges on a specific visual reveal, compare two credible rough cuts with the same narration before placing picture. Get cue times from timed speech, mark the visible source ranges, and inspect the encoded frames for recognition and hold. In Autonomous mode, choose and continue. For a new or changed recurring style, finish a representative opening with the hook and reveal first. Use review_section on up to 30 seconds and check flagged overlaps, covered subjects and crop loss in the encoded frames. For important untracked shots, use tracking_candidates to inspect the raw clip at raw_start_sec, then call track_subject with reframe false and repeat the review. Keep independently adjustable graphics on separate tracks, and inspect the sampled frames for layers baked into one graphic. Fix unintended overlaps and framing before applying the style elsewhere. Self-review in Autonomous mode and continue unless the current plan needs user approval.
5. Cut on the visible action or spoken payoff. Match existing references for pacing, caption timing, voice and outro. Build the story, then finish sound and ducking. On transcript-driven edits, remove_retakes (dry run first), then remove_fillers, then remove_silences.
6. Critique: critique_edit, fix high and medium issues (or explain why they are intentional), and inspect the distinct title layouts, key cuts and ending. For narrated sections, use review_section with narration_beats and record_narration_review to check the shots against the key lines. Fix the mismatches and recheck. After each chapter in an approved plan, save its range, progress and timestamped follow-ups with update_chapter_checkpoint.`;

export const EDIT_GUIDE = {
  principles: `Principles of a strong edit:
- The first 1–3 s decide retention. Open on the most interesting line or image, never on "hi guys" or setup. A hook title (3–7 words) and a zoom or fast cut make the opening move.
- Cut on meaning, not only on silence: remove retakes, false starts, filler words and tangents before tightening pauses. Keep breaths that carry emotion.
- Every 3–6 s on vertical video (6–12 s on horizontal) something should change: a cut, a punch-in zoom (1.1–1.25×), b-roll, a title or a caption emphasis.
- Jump cuts on a talking head are fine when covered: alternate zoom levels (1.0 / 1.15) between consecutive cuts so the cut reads as intentional.
- Match the requested caption style. For one-word captions, align each visible word to speech. For phrase captions, use one idea per caption and about 3–5 words for vertical or up to 8 for horizontal. Keep captions in the safe area. When moving captions away from a subject, use one edit_text call with clip_id captions and the shot's range, then check the rendered result.
- Music supports, never competes: −20 to −25 dB below speech (volume 0.12–0.3), ducked under speech, faded out at the end. Cut on downbeats when the edit is music-driven.
- Audio target: speech clean and consistent (clear-voice or podcast preset), about −14 LUFS overall, no peaks above −1 dBTP.
- Restraint: straight cuts by default; transitions only between sections, 0.2–0.5 s. One focal point at a time.
- End with purpose: a clear final line, a call to action or a loopable last beat for shorts.`,

  tiktok: `TikTok / Reels / Shorts (9:16, 15–60 s):
- Format 9:16. Target 20–45 s unless asked; every second must earn its place.
- Open with an action or a line that gives viewers a reason to watch. Use a title or zoom if it helps viewers understand the opening.
- Trim accidental pauses, fillers and retakes while keeping time for a reaction or reveal.
- Group captions by meaning and keep them clear of the subject and app controls. Follow the approved caption style.
- Cut when the viewer needs a new view, a detail or a change of pace. Hold through an action when the payoff needs time to read.
- Music: trending-feel track at 0.12–0.2 volume, ducked; cut the hook and section changes on beats (get_beats).
- End: no goodbye. End on the payoff or a loop back to the hook.`,

  youtube: `YouTube talking head / explainer (16:9, 3–15 min):
- Format 16:9. Cold open: the most compelling 5–15 s from later in the video, then title card or straight into the topic.
- Remove retakes and fillers; tighten pauses to 0.4–0.6 s (keep some breathing room for longer formats).
- Visual change every 6–12 s: punch-ins on emphasis, b-roll and on-screen text for lists, numbers and names (lower thirds).
- Chapters: a short title card or text at each section change; transitions only there.
- Captions optional (2 lines, 6–8 words); always for shorts cut from it.
- Music: low bed (0.1–0.2), different energy per section, ducked; silence for serious moments.
- End: summary line + call to action (subscribe / next video) in the last 5–10 s.`,

  podcast: `Podcast clip (9:16 or 1:1, 30–90 s, from a long conversation):
- Use find_highlights to choose one self-contained idea with a strong first sentence; keep_ranges around it (pad 0.2 s).
- Reframe to the active speaker (track_subject / set_transform focus) when the source is wide.
- Remove fillers and retakes; keep natural pauses under 0.5 s so the conversation still breathes.
- Captions are essential: 3–5 words, high contrast, speaker emphasis on key words.
- Title at the top: the question or claim being answered (3–8 words) for the first 3 s.
- Audio: podcast preset, loudnorm, no music or a very low bed (0.08–0.12).`,

  tutorial: `Tutorial / how-to (any format):
- Start with the result (show the finished thing) in the first 3 s, then the steps.
- Number the steps with on-screen text; one step per section; zoom into the detail being explained.
- Remove dead time (loading, typing, waiting) with cuts or speed-ups (set_speed 2–4 on idle stretches).
- Captions or step titles must stay on screen long enough to read (0.3 s per word + 0.6 s).
- Calm music bed (0.1–0.15) or none; clear-voice preset on narration.
- End with the result again and one-line recap.`,

  vlog: `Vlog / story (any format):
- Hook with the most emotional or surprising moment, then go back to the start of the story.
- Structure: setup → rising moments → peak → resolution. Drop moments that do not move the story.
- Mix talking clips with b-roll and ambient sound; J/L feel: let ambient audio start just before the picture of a new place.
- Music drives the mood: change track or energy at story beats; cut b-roll montages on beats (get_beats).
- Light color look (set_filter) consistent across clips; captions for speech segments.
- End on a reflective line or a strong final shot with music fade out.`,

  ad: `Product ad / promo (9:16 or 1:1 or 16:9, 15–30 s):
- Hook: the problem or the most striking product shot in the first second; bold text.
- Structure: problem → product → 2–3 benefits (one per shot, 2–3 s each, with a short text) → proof → offer/CTA.
- Fast pace: a visual change every 1–2 s, cut on beats, punchy sfx on reveals.
- Text: short benefit statements (max 5 words), brand colors, always readable.
- End card 2–3 s with the call to action and product name; music resolves on the last frame.`,
};

export const GUIDE_TOPICS = Object.keys(EDIT_GUIDE);
