// Compare CraftAI API, native callbacks and a real local MCP client in one isolated profile.
process.env.FVE_SMOKE_MODE = 'agent-timeline';
require('./test-agent-capabilities-ui.cjs');
