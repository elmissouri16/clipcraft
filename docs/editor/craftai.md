# Working with CraftAI

CraftAI can work on the current project and leave its clips, captions and graphics editable. Start by deciding what part of the source an agent should review and what change you want it to make.

## Connect an assistant

Open **Settings → AI assistant**. Choose a native Codex, Claude or OpenCode runtime, an API provider, a local Ollama connection or a compatible endpoint. Test the connection and save. Native agents use their own sign-in. In the editor, choose the **Agent** workspace for chat alongside the preview and timeline.

To drive ClipCraft from another agent application, use **Settings → External agents** and approve the connection. The external agent can inspect the open project and call editor tools. One agent controls the editor at a time. [External MCP setup](../agents/external-mcp.md)

![The Agent workspace with the assistant connection prompt on the left, the Orbit shot in the player and the Form Studies timeline below.](../screenshots/craftpilot.png)

## Make a transcript-based cut

Attach a source clip or add its time range from the timeline context menu. Ask for a specific editorial decision.

> Find the first complete answer about the river crossing. Show me the source range and its transcript before placing it on the timeline.

Review the proposed source times and preview. Ask the agent to place the selected passage, then play across the cut in the editor. **Source time** measures from the beginning of the original file. **Timeline time** measures from the beginning of your edit. A trimmed shot can have very different values for the two.

For a long interview, the agent can index portions of the source and reuse completed analysis. Check which ranges it inspected before treating a suggestion as the best passage in the entire recording. [Source discovery](../agents/source-discovery.md)

## Compare two narrated openings

> Use Action first for this opening. Keep the same narration in both options. Show the key action while the line is spoken, and hold until I can see the result.

Review the planned cues and source ranges in the **Edit plan** card. In **Review** mode, approve the plan, play both rough cuts and choose the one to apply. Set the playhead in an empty range or at the end of the main track to place it. To use the same style in another project, ask for **Action first** in the new brief. [Editorial plans and review](../agents/editorial-agent.md)

Open **Editing style** in the Agent panel to save the current approved plan as
a named style. Edit the pacing, captions, picture, graphics and sound rules,
then select that style when making a new plan in another project. Approved
plans keep the version you originally approved.

To revise one part of a cut, ask for a specific change such as “Show the gate
opening sooner in this beat.” Play the **Beat revision** comparison and choose
**Apply this revision**. Ask for a finishing pass on the same range to check
the crop, captions and mix using the encoded preview.

## Direct and review changes

- Give the agent selected clips, a range, a reference image or a video when the request depends on a particular subject or cut.
- Ask for a plan before a larger edit. Review tool activity and the affected timeline ranges. Play dialogue and motion yourself when timing matters. Frame inspection samples stills.
- Generate scene images with a compatible native Codex image setup, or ask for an editable chart or lower third. Use the **Graphic** inspector for later revisions. [Motion graphics](../design/motion-graphics.md)
- Use Undo to reverse a grouped agent edit. Saved chat sessions and tool activity are kept alongside the project. [Project files](../architecture/project-file.md)

[Native agent tools](../agents/native-agent-tools.md) · [Editorial plans and review](../agents/editorial-agent.md)
