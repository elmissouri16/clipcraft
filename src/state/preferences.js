import preferenceKeys from '../../shared/rendererPreferences.json' with { type: 'json' };

const sharedKeys = new Set(preferenceKeys);

// Import local preferences once per key. Existing shared values win when switching app versions.
export async function loadPreferences() {
  const api = globalThis.window?.api;
  if (!api?.rendererPreferencesLoad) return;
  try {
    const legacy = {};
    for (const key of sharedKeys) {
      const value = globalThis.localStorage.getItem(key);
      if (value !== null) legacy[key] = value;
    }
    const shared = await api.rendererPreferencesLoad(legacy);
    for (const key of sharedKeys) {
      if (typeof shared?.[key] === 'string') globalThis.localStorage.setItem(key, shared[key]);
    }
  } catch { /* Keep the current renderer's preference values if shared storage is unavailable. */ }
}

export const preferenceStorage = {
  getItem(key) {
    return globalThis.localStorage.getItem(key);
  },
  setItem(key, value) {
    if (sharedKeys.has(key) && globalThis.window?.api?.rendererPreferenceSave) {
      window.api.rendererPreferenceSave(key, value);
    }
    globalThis.localStorage.setItem(key, value);
  },
};
