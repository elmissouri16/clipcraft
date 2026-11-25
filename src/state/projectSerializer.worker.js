self.onmessage = ({ data: { id, project, compact = true, pretty = true } }) => {
  try {
    self.postMessage({ id, value: { ...(compact ? { compact: JSON.stringify(project) } : {}), ...(pretty ? { pretty: JSON.stringify(project, null, 2) } : {}) } });
  } catch (error) { self.postMessage({ id, error: error.message }); }
};
