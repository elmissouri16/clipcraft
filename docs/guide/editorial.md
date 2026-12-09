# Editorial workflow

For a whole edit, such as a Short from an interview, a tutorial or a product video, CraftAI works like an editor would. It agrees a plan with you, builds each chapter, lets you compare openings, then reviews the encoded result before calling the edit done.

## Review or Autonomous

The **Editing approvals** menu at the top of the CraftAI panel decides who makes the big calls:

| Mode | CraftAI | You |
| --- | --- | --- |
| **Review** (default) | Stops at the proposed plan and at each rough-cut choice. | Approve the plan, choose between cuts, apply beat revisions. |
| **Autonomous** | Approves its own new plan, chooses cuts (explaining any exceptions) and applies revisions. | Watch, interrupt, or undo. CraftAI can't replace a plan you approved or a cut you chose. |

The mode applies to the open project, and to [external agents](external-agents.md) as well. It returns to **Review** whenever you open a project.

## 1. The edit plan

Ask for the edit and say who it's for:

> Turn this interview into a 60-second vertical explainer for people who've never kayaked. Open on the capsize.

CraftAI logs the footage and proposes an **edit plan**. The plan card shows the audience and the promise to them, the hook, and the story as timed beats. Each beat has the cue to hit, how long to hold, the payoff and its source footage. Beats without usable footage are marked **Footage still needed**. The card also lists the cuts, visuals, audio, captions and any questions CraftAI has.

- **Approve plan** saves it to the project and lets CraftAI start.
- **Change…** starts a reply so you can adjust the plan.
- **Dismiss proposal** discards it.

Platforms CraftAI plans for include TikTok, Reels, Shorts, YouTube, podcasts, tutorials, vlogs and ads.

## 2. Editing styles

The collapsible **Editing style** section at the top of the conversation decides how the plan is cut.

- **Use the brief** follows only what you asked for.
- **Action first** is the built-in style: show the key action while the line is spoken, and hold until the viewer can see the result.
- Choose **Save style from this project** to keep the current approved plan's approach as a named style. Edit its **Pacing**, **Captions**, **Framing and shots**, **Graphics** and **Narration and sound** rules with **Edit saved style**, then pick it in any other project.

Styles are saved on this computer, and you can keep up to 40. An approved plan keeps the version of the style you approved, even if you edit the style later.

## 3. Chapters and rough cuts

CraftAI builds the edit chapter by chapter. Each chapter shows its status: **Planned**, **In progress**, **Blocked**, **Ready for review**, **Reviewed** or **Needs review**. **Needs review** appears automatically when something in that range changes. Chapter progress survives timeline Undo.

For an opening or any important chapter, CraftAI can prepare **two rough cuts** that share the same narration:

1. The **Compare cuts** card plays both versions. **Shots and source times** and **Narration and reveals** show exactly what each one does and when.
2. Choose **Choose this cut** on the one you prefer.
3. Put the playhead in an empty range, or at the end of Main, and choose **Apply chosen cut at playhead**. The shots arrive as ordinary editable clips.

## 4. Revise one beat

Ask for a precise change, such as *“Show the gate opening sooner in this beat.”* CraftAI prepares a **Beat revision** with **Before** and **After** previews. It can replace or slide one shot, or set a static scale. Play both and choose **Apply this revision**. The preview expires if the timeline changes in the meantime, and applying it is one Undo step.

## 5. Review and finish

Before an edit is done, CraftAI reviews encoded output, not just stills:

- **Section review** renders up to 30 seconds and checks every planned cue against what's actually on screen and heard. A finishing pass looks at framing and tracked subjects, text overlaps, audio levels and true peak.
- **Chapter joins** are rendered on both sides of a boundary.
- An **edit critique** scores pacing, the hook in the first three seconds, leftover fillers and retakes, caption reading speed and safe area, music under speech, loudness (−18 to −10 LUFS) and transitions.

Native agents can't report the edit as finished until ClipCraft's checks pass. Ask for a finishing pass on any range at any time: *“Check the crop, captions and mix on the last chapter.”*

## Tips

- Give the **source** and the **audience** in the first message. A plan is only as good as its brief.
- Review as you go. Approving the plan and then checking each chapter catches a wrong direction before it spreads through the whole edit.
- Everything stays editable. Trim a cut, retime a caption, or replace a shot yourself, then ask CraftAI to continue from your version.

[Editorial agent internals](../agents/editorial-agent.md) · [Editorial quality roadmap](../agents/editorial-quality-roadmap.md)
