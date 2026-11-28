const fs = require('node:fs/promises');
const path = require('node:path');
const { collectPackDependencies } = require('../../shared/pluginDependencies.mjs');
const { t } = require('../system/i18n.cjs');

const plain = value => typeof value === 'string' ? value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\r\n?/g, '\n').trim() : '';
const singleLine = value => plain(value).replace(/\s+/g, ' ');
const link = value => {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* the source did not record a link */ }
  return '';
};
const field = (label, value) => value ? `${t(label)}: ${value}` : '';
const license = value => field('credits.license', value || t('credits.license_not_recorded'));

function mediaEntries(media) {
  const records = new Map();
  const missing = new Set(media.map(item => item.path));
  for (const item of media) {
    const credit = item.credit;
    if (!credit) continue;
    const terms = plain(credit.licenseName) || [plain(credit.license), plain(credit.licenseVersion)].filter(Boolean).join(' ');
    const body = [
      field('keymap.file', item.path),
      field('credits.creator', singleLine(credit.creator)),
      field('credits.creator_link', link(credit.creatorUrl)),
      field('settings.provider', singleLine(credit.providerName)),
      field('clip.source', link(credit.landing)),
      license(terms),
      field('credits.license_link', link(credit.licenseUrl)),
      field('credits.attribution', plain(credit.line) || plain(credit.attribution)),
    ].filter(Boolean).join('\n');
    if (!records.has(body)) records.set(body, singleLine(credit.title) || singleLine(item.name));
    // The entry already shows the recorded terms or that the record has none.
    missing.delete(item.path);
  }
  return { entries: [...records].map(([body, title]) => [title, body].filter(Boolean).join('\n')), missing };
}

function lutReferences(project) {
  const imported = new Map();
  const bundled = new Set();
  const addFilter = filter => {
    if (typeof filter === 'string' && filter.startsWith('lut:')) bundled.add(filter.slice(4));
  };
  for (const clip of [...project.videoClips, ...(project.overlayClips || [])]) {
    const lut = clip.grade?.lut;
    if (typeof lut?.ref?.path === 'string') imported.set(lut.ref.path, lut.name);
    if (typeof lut?.ref?.bundled === 'string') bundled.add(lut.ref.bundled);
    addFilter(clip.filter);
  }
  for (const clip of project.effectClips || []) {
    if (typeof clip.fx === 'string' && clip.fx.startsWith('filter:')) addFilter(clip.fx.slice(7));
  }
  return { imported, bundled };
}

// LUT distributors can store their own terms in a .cube comment. Read just the header.
async function cubeNotice(file, fallbackTitle, relative) {
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer);
    const header = buffer.toString('utf8', 0, bytesRead).split(/\r?\n/);
    const title = header.find(line => /^TITLE\s+"/.test(line))?.match(/^TITLE\s+"([^"]+)"/)?.[1];
    const credit = header.find(line => /^\s*#\s*(?:Generated|Created) by\s+/i.test(line))?.replace(/^\s*#\s*(?:Generated|Created) by\s+/i, '');
    const terms = header.find(line => /^\s*#\s*License:/i.test(line))?.replace(/^\s*#\s*License:\s*/i, '');
    return [singleLine(title) || singleLine(fallbackTitle) || path.basename(file), field('keymap.file', relative), field('credits.creator', singleLine(credit)), license(plain(terms))].filter(Boolean).join('\n');
  } finally {
    await handle.close();
  }
}

async function dependencyEntries(project, directory, listPacks, signal) {
  const entries = [];
  const { imported, bundled } = lutReferences(project);
  for (const [file, title] of imported) {
    signal.throwIfAborted();
    // Bundle preparation already copied this asset and rewrote its project reference.
    if (/^media\/[^/\\]+\.cube$/i.test(file)) entries.push(await cubeNotice(path.join(directory, file), title, file));
  }
  for (const file of bundled) {
    signal.throwIfAborted();
    if (!/^[\w.-]+\.cube$/i.test(file)) continue;
    try { entries.push(await cubeNotice(path.join(__dirname, '../../shared/luts', file), file)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; entries.push(`${file}\n${license()}`); }
  }
  const references = collectPackDependencies(project).references.filter(ref => ref.kind === 'lut' || ref.kind === 'font');
  if (references.length) {
    const packs = new Map((await listPacks()).filter(row => !row.error && row.manifest).map(row => [row.key, row.manifest]));
    for (const ref of references) {
      const pack = packs.get(ref.digest);
      const item = pack?.contributes[ref.kind === 'lut' ? 'luts' : 'fonts']?.find(asset => asset.id === ref.id);
      entries.push([singleLine(item?.name || ref.name), field('settings.provider', singleLine(pack ? `${pack.name} ${pack.version}` : ref.pluginId)),
        field('credits.creator', singleLine(pack?.publisher)), license(plain(item?.license))].filter(Boolean).join('\n'));
    }
  }
  return entries;
}

async function bundleLicenses(project, { directory, listPacks, signal }) {
  const { entries, missing } = mediaEntries(project.media);
  const dependencies = await dependencyEntries(project, directory, listPacks, signal);
  const sections = [t('credits.project_licenses'), field('inspector.project', singleLine(project.name)), t('credits.recorded_license_information')];
  if (entries.length) sections.push(t('credits.media_credits'), ...entries);
  if (dependencies.length) sections.push(t('credits.editor_asset_licenses'), ...dependencies);
  if (missing.size) sections.push(`${t('credits.media_without_recorded_license')}\n${[...missing].join('\n')}`);
  return sections.filter(Boolean).join('\n\n') + '\n';
}

module.exports = { bundleLicenses };
