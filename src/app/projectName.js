// The name a project has until somebody names it.
export const UNNAMED = 'Untitled';

// "/Users/me/My first video.clipcraft.json" → "My first video"
export const projectNameFromFile = (file) => String(file || '').split(/[\\/]/).pop()
  .replace(/\.json$/i, '').replace(/\.clipcraft$/i, '').trim().slice(0, 120);
