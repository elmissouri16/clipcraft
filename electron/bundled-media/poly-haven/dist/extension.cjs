const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { modelBytes, readBytes } = require('./model.cjs');
const { webPage } = require('./net.cjs');

const API = 'https://api.polyhaven.com';
const THUMBNAILS = 'https://cdn.polyhaven.com';
const SITE = 'https://polyhaven.com';
const CATALOG_TTL = 15 * 60 * 1000;
const PAGE_SIZE = 10;
const LICENSE_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';
const slug = id => typeof id === 'string' && /^[a-z0-9_-]{1,120}$/i.test(id);
const label = text => String(text ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 180);
// Accents are dropped, so "café" finds "cafe". Words in other scripts are kept, not ignored.
const words = text => String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

async function json(route, control) {
  const bytes = await readBytes(API + route, API, 4 * 1024 * 1024, control);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw webPage('Poly Haven'); }
}

function describeModel(id, info) {
  const thumb = typeof info.thumbnail_url === 'string' && info.thumbnail_url.startsWith(THUMBNAILS + '/') ? info.thumbnail_url : '';
  return {
    id,
    title: label(info.name) || id,
    creator: label(Object.keys(info.authors ?? {}).join(', ')),
    ...(thumb ? { thumb } : {}),
    tags: Array.isArray(info.tags) ? info.tags.slice(0, 16).map(label).filter(Boolean) : [],
    landing: SITE + '/a/' + id,
    license: 'cc0',
    licenseName: 'CC0 1.0',
  };
}

function rank(id, info, query) {
  const title = words(info.name || id);
  const tags = [...title, ...words(id), ...words(info.category), ...(Array.isArray(info.tags) ? info.tags.flatMap(words) : [])];
  if (!query.every(term => tags.some(word => word.startsWith(term) || term === word + 's'))) return 0;
  return 1 + 2 * query.filter(term => title.includes(term)).length + (title.join(' ') === query.join(' ') ? 4 : 0);
}

exports.activate = async function activate(context) {
  const cache = path.join(context.extension.storagePath, 'media-cache');
  let catalog, expires = 0;
  async function models(control) {
    if (catalog && Date.now() < expires) return catalog;
    const listing = await json('/assets?type=models', control);
    if (!listing || Array.isArray(listing) || typeof listing !== 'object') throw Error('Poly Haven returned an invalid model catalog.');
    catalog = listing;
    expires = Date.now() + CATALOG_TTL;
    return catalog;
  }
  async function lookup(item, control) {
    const id = item?.id;
    if (!slug(id)) throw Error('Choose a model returned by Poly Haven search.');
    const listing = await models(control);
    if (!Object.hasOwn(listing, id)) throw Error('This model is no longer available from Poly Haven.');
    return describeModel(id, listing[id]);
  }
  await context.services.register('catalog', {
    async describe() {
      return { kinds: ['model'], sourceLinks: true, licenseSummary: 'CC0 1.0 · Models provided by Poly Haven' };
    },
    async search({ q = '', page = 1 }, control) {
      if (typeof q !== 'string' || q.length > 100 || !Number.isSafeInteger(page) || page < 1) throw Error('Enter a search of up to 100 characters and a positive page number.');
      const terms = words(q);
      // The catalog is English only. Ignoring other scripts would return every model as a match.
      if (q.trim() && !terms.some(term => /[a-z0-9]/.test(term))) throw Error('Poly Haven describes its models in English. Search with English words.');
      const listing = await models(control);
      const matches = Object.entries(listing).filter(([id]) => slug(id))
        .map(([id, info]) => ({ id, info, score: rank(id, info, terms) }))
        .filter(row => row.score > 0)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      return { page, total: matches.length, pages: Math.ceil(matches.length / PAGE_SIZE),
        results: matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(({ id, info }) => describeModel(id, info)) };
    },
    async preview({ item }, control) {
      const model = await lookup(item, control);
      if (!model.thumb) throw Error('Poly Haven does not provide a preview for this model.');
      const bytes = await readBytes(model.thumb, THUMBNAILS, 2 * 1024 * 1024, control);
      const file = path.join(cache, createHash('sha256').update(bytes).digest('hex') + '.webp');
      await fs.mkdir(cache, { recursive: true });
      await fs.writeFile(file, bytes, { flag: 'wx', signal: control.signal }).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      return { path: file };
    },
    async download({ item }, control) {
      const model = await lookup(item, control);
      const files = await json('/files/' + model.id, control);
      const bytes = await modelBytes(files, control);
      await fs.mkdir(cache, { recursive: true });
      const directory = await fs.mkdtemp(path.join(cache, 'import-'));
      try {
        const file = path.join(directory, 'model.glb');
        await fs.writeFile(file, bytes, { flag: 'wx', signal: control.signal });
        const artifact = await context.media.import({ path: file, name: model.title + '.glb' });
        return { artifact, credit: {
          providerName: 'Poly Haven', creator: model.creator, title: model.title, landing: model.landing,
          license: model.license, licenseName: model.licenseName, licenseUrl: LICENSE_URL,
          line: [model.title, model.creator, 'Poly Haven', model.licenseName, model.landing].filter(Boolean).join(' · '),
        } };
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    },
    async source({ item }, control) {
      return { url: (await lookup(item, control)).landing };
    },
  });
  await context.ui.registerIntegration({ id: 'media', title: 'Poly Haven', point: 'media.sources', service: 'catalog' });
};
