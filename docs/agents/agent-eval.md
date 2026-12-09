# Agent evaluation harness

Unit and UI suites prove the editing machinery is correct. They use fixture
models, so they say nothing about whether CraftAI makes *good* edits. The
evaluation harness runs the real agent, with a real provider, on real footage
and scores the delivered edit, so prompt, guide and tool changes can be
compared run against run.

```sh
# Create a synthetic talking-head case (macOS `say`): hesitations, a false start, long pauses.
node scripts/agent-eval.cjs --make-sample ~/ClipCraftEval/sample

# Run cases with your configured provider and model (SDK providers need no key).
node scripts/agent-eval.cjs --cases ~/ClipCraftEval/sample/cases.json --use-my-ai-settings --out ~/ClipCraftEval/runs/2026-11-07

# Compare with an earlier run.
node scripts/agent-eval.cjs --cases cases.json --use-my-ai-settings --compare ~/ClipCraftEval/runs/2026-11-01/summary.json
```

`--provider` and `--model` override the provider for every case. `--build`
rebuilds the renderer first (it is built automatically when `dist/` is
missing). Each case runs in its own isolated Electron profile; your projects
and settings are not modified. With `--use-my-ai-settings` the profile receives
a copy of your `ai` settings section (provider, models and locally encrypted
keys). Real runs use the account behind that provider.

## Cases

`cases.json` is an array:

```json
[{
  "id": "podcast-clip-01",
  "brief": "Cut a 45 s vertical clip from the strongest answer, with captions.",
  "media": ["/absolute/path/podcast.mp4"],
  "platform": "podcast",
  "language": "en",
  "approve_plan": true,
  "follow_ups": [],
  "timeout_sec": 900,
  "expect": { "ratio": "9:16", "max_duration_sec": 60, "captions": true, "hook_title": true,
              "max_fillers": 1, "max_retakes": 0, "plan_proposed": true, "min_score": 70 }
}]
```

Footage stays outside the repository; keep a stable private set (talking
heads, podcasts, vlogs, tutorials, Arabic/Darija speech) so scores remain
comparable.

Set `library_only` to `true` to import candidate media without assembling a
starting timeline. A case with `editorial_mode` set to `autonomous` can create
its own plan, compare rough cuts and choose one in the isolated project.

## What a run does

`tests/smoke/smoke-agent-eval.cjs` imports the footage in order, opens the Agent
workspace, sends the brief through the composer, approves up to three proposed
plans, then measures the final project:

- a fresh verbatim transcript of the delivered timeline (fillers, retakes,
  pauses, words per minute);
- integrated loudness and true peak measured on the delivered MP4;
- the full editorial critique (`critiqueProject`) and the case expectations.

**Score** = 60 % critique score + 40 % share of expectations passed.

Each case directory contains `result.json` (score, checks, issues, metrics, tool
usage profile, replies, timing), `final-project.json`, `final.png`, plan
screenshots, `final.mp4` and `runtime.log`. The MP4 uses the real editor export
pipeline and preserves the saved project's export settings apart from the MP4
container and H.264 codec. `summary.json` records the movie path, measured
export metadata, score, failed checks and case directory. A failed export is
reported as a case error and the saved project remains available for diagnosis.
When the provider reports token usage, the summary includes total input,
cached input, uncached input and output. Input sums across model requests,
including repeated context. Compare cached and uncached input separately.
For Codex SDK evaluations, `token_phases` also shows token deltas before the
first cut or rough-cut attempt, from that attempt to the first review or
completion attempt, and from there to the agent's reply. The report records
both milestone tool names. These intervals include reasoning, cached context,
and any tool calls interleaved during each interval. The evaluator's own final
MP4 export uses no model tokens. If either milestone is missing or the
provider's cumulative snapshots cannot distinguish the intervals, reported
usage appears under `unattributed`.
If the agent rendered chapter comparisons, `openings/` contains copies of the
available preview MP4s. Results include the two shot sequences, shared
narration, planned cues and chosen variant when available.

The harness exercises live model reasoning. Compare several runs with the same
brief, footage, provider and model. Inspect exported frames around the planned
cues and record where each result first becomes visible. Use the critique and
expectation scores alongside that visual review.
