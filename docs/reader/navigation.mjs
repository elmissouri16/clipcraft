// Sidebar groups and pages, in reading order. A third element { collapsed: true } keeps a group
// closed until one of its pages is open. Pages reached only through links are rendered too.
export const sections = [
  ['Get started', [
    ['Overview', 'docs/README.md'],
    ['Install and tour', 'docs/guide/getting-started.md'],
    ['Your first edit', 'docs/guide/first-edit.md'],
  ]],
  ['Edit video', [
    ['Projects and media', 'docs/guide/media-projects.md'],
    ['Project templates', 'docs/guide/templates.md'],
    ['Timeline editing', 'docs/guide/timeline.md'],
    ['Picture and motion', 'docs/guide/picture-motion.md'],
    ['Motion graphics and 3D', 'docs/guide/graphics.md'],
    ['Audio and narration', 'docs/guide/audio.md'],
    ['Titles and captions', 'docs/guide/titles-captions.md'],
    ['Export and delivery', 'docs/guide/export.md'],
  ]],
  ['CraftAI', [
    ['Working with CraftAI', 'docs/guide/craftai.md'],
    ['Editorial workflow', 'docs/guide/editorial.md'],
    ['External agents', 'docs/guide/external-agents.md'],
  ]],
  ['Plugins', [
    ['Install and manage plugins', 'docs/guide/plugins.md'],
    ['Poly Haven 3D models', 'docs/guide/poly-haven.md'],
    ['VoiceStudio voices', 'docs/guide/voicestudio.md'],
  ]],
  ['Reference', [
    ['Settings', 'docs/guide/settings.md'],
    ['Keyboard shortcuts', 'docs/guide/shortcuts.md'],
    ['Troubleshooting', 'docs/guide/troubleshooting.md'],
  ]],
  ['Build plugins', [
    ['Overview', 'docs/sdk/README.md'],
    ['Your first extension', 'packages/plugin-sdk/README.md'],
    ['Create a creative pack', 'docs/sdk/creative-packs.md'],
    ['CLI and packaging', 'docs/sdk/authoring.md'],
    ['Development sessions', 'docs/sdk/reference/development-sessions.md'],
  ]],
  ['API reference', [
    ['Context index', 'docs/sdk/api.md'],
    ['Projects and timeline', 'docs/sdk/project-editing.md'],
    ['Media and export', 'docs/sdk/media-export.md'],
    ['Actions and views', 'docs/sdk/ui.md'],
    ['Commands and services', 'docs/sdk/services-hooks.md'],
    ['Lifecycle and diagnostics', 'docs/sdk/runtime.md'],
    ['Capability keys', 'docs/sdk/capabilities.md'],
    ['Compatibility', 'docs/sdk/reference/compatibility.md'],
  ]],
  ['Contributors', [
    ['Contributor index', 'docs/contributors/README.md'],
    ['Project structure', 'docs/architecture/project-structure.md'],
    ['Design system', 'docs/design/DESIGN-SYSTEM.md'],
    ['Project README', 'README.md'],
  ], { collapsed: true }],
];

// Folders left out of the site. Links into them open the Markdown file in the checkout instead.
export const exclude = ['docs/history/'];

// The landing page (the first page above): hero picture, video and buttons.
export const home = {
  eyebrow: 'Desktop video editor · CraftAI · Plugin SDK',
  image: 'screenshots/editor.png',
  imageAlt: 'The ClipCraft editor with a four-shot project, titles, a 3D graphic and music on the timeline',
  video: '',
  actions: [['Get started', 'guide/getting-started.md', 'primary'], ['Build a plugin', 'sdk/README.md', 'secondary']],
};
