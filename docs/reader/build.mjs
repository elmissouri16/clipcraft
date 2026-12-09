import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';
import Prism from 'prismjs';
import 'prismjs/components/prism-typescript.js';
import 'prismjs/components/prism-json.js';
import 'prismjs/components/prism-bash.js';
import { sections, home as homeMeta, exclude } from './navigation.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(here, 'dist');
// Prism aliases share a grammar. Use the same name in the header for ts and typescript.
const languageNames = new Map([
  [Prism.languages.typescript, 'TypeScript'],
  [Prism.languages.javascript, 'JavaScript'],
  [Prism.languages.json, 'JSON'],
  [Prism.languages.bash, 'Shell'],
  [Prism.languages.html, 'HTML'],
  [Prism.languages.css, 'CSS'],
]);
const markdown = new MarkdownIt({
  html: true,
  highlight(source, language) {
    const grammar = Prism.languages[language];
    return languageNames.has(grammar) ? Prism.highlight(source, grammar, language) : '';
  },
});
const escape = markdown.utils.escapeHtml;
const nav = sections.flatMap(([group, items]) => items.map(([label, page]) => ({ group, label, page })));
const home = nav[0].page;
const pending = new Set(nav.map(item => item.page));
const documents = new Map();
const htmlPath = source => source.replace(/\.md$/i, '.html');
const localUrl = (from, to) => path.relative(path.dirname(from), to).split(path.sep).map(encodeURIComponent).join('/');
const outputFor = page => path.join(out, htmlPath(page));
const pageHref = (from, target) => localUrl(outputFor(from), outputFor(target));

function linkTo(raw, page) {
  if (!raw || /^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(raw)) return raw;
  const [, name, fragment] = raw.match(/^([^?#]*)(.*)$/);
  const absolute = path.resolve(root, path.dirname(page), decodeURIComponent(name));
  const rel = path.relative(root, absolute);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return raw;
  let source = absolute;
  if (fs.existsSync(source) && fs.statSync(source).isDirectory() && fs.existsSync(path.join(source, 'README.md'))) {
    source = path.join(source, 'README.md');
  }
  const excluded = exclude.some(folder => path.relative(root, source).split(path.sep).join('/').startsWith(folder));
  if (/\.md$/i.test(source) && fs.existsSync(source) && !excluded) {
    const target = path.relative(root, source);
    pending.add(target);
    return pageHref(page, target) + fragment;
  }
  return localUrl(outputFor(page), source) + fragment;
}
for (const [rule, attr] of [['link_open', 'href'], ['image', 'src']]) {
  const render = markdown.renderer.rules[rule];
  markdown.renderer.rules[rule] = (tokens, i, opts, env, renderer) => {
    const token = tokens[i];
    token.attrSet(attr, linkTo(token.attrGet(attr), env.page));
    if (rule === 'image') token.attrSet('loading', 'lazy');
    return render ? render(tokens, i, opts, env, renderer) : renderer.renderToken(tokens, i, opts);
  };
}
// Preserve the small subset of HTML used by the GitHub README and legacy anchors.
// All other authored markup is displayed as text.
const htmlAttributes = {
  a: ['id', 'name', 'href'], img: ['src', 'alt', 'width', 'height'],
  details: [], summary: [], strong: [], em: [], kbd: [], br: [], p: ['align'], sup: [], sub: [],
  picture: [], source: ['srcset', 'media'],
};
function renderHtml(source, page) {
  const pieces = source.split(/(<!--[\s\S]*?-->|<\/?[a-z][^>]*>)/gi);
  return pieces.map(piece => {
    if (piece.startsWith('<!--')) return '';
    const tag = /^<(\/?)([a-z]+)\b([^>]*)>$/i.exec(piece);
    if (!tag || !Object.hasOwn(htmlAttributes, tag[2])) return escape(piece);
    const [, closing, name, raw] = tag;
    if (closing) return '</' + name + '>';
    const attributes = [];
    for (const match of raw.matchAll(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const attr = match[1];
      if (!htmlAttributes[name].includes(attr)) continue;
      let value = match[2] ?? match[3];
      if (attr === 'href' || attr === 'src' || attr === 'srcset') {
        if (!markdown.validateLink(value)) continue;
        value = linkTo(value, page);
      }
      attributes.push(` ${attr}="${escape(value)}"`);
    }
    return '<' + name + attributes.join('') + '>';
  }).join('');
}
for (const rule of ['html_inline', 'html_block']) {
  markdown.renderer.rules[rule] = (tokens, i, opts, env) => renderHtml(tokens[i].content, env.page);
}

// GitHub alert syntax (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION]) renders
// as a callout here and on GitHub, so one source reads well in both places.
const alertKinds = { NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution' };
markdown.core.ruler.after('inline', 'alerts', state => {
  const stack = [];
  for (let i = 0; i < state.tokens.length; i++) {
    const token = state.tokens[i];
    if (token.type === 'blockquote_open') {
      const inline = state.tokens[i + 2];
      const match = inline?.type === 'inline' && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/.exec(inline.content);
      stack.push(match ? match[1] : null);
      if (!match) continue;
      token.meta = { alert: match[1] };
      inline.content = inline.content.slice(match[0].length);
      const first = inline.children[0];
      if (first?.type === 'text') first.content = first.content.replace(/^\[!\w+\][ \t]*/, '');
      if (inline.children[1]?.type === 'softbreak' && !first?.content) inline.children.splice(0, 2);
    } else if (token.type === 'blockquote_close') {
      const kind = stack.pop();
      if (kind) token.meta = { alert: kind };
    }
  }
});
markdown.renderer.rules.blockquote_open = (tokens, i, opts, env, renderer) => {
  const kind = tokens[i].meta?.alert;
  if (!kind) return renderer.renderToken(tokens, i, opts);
  return `<div class="callout callout-${kind.toLowerCase()}" role="note"><p class="callout-title">${alertKinds[kind]}</p>\n`;
};
markdown.renderer.rules.blockquote_close = (tokens, i, opts, env, renderer) =>
  tokens[i].meta?.alert ? '</div>\n' : renderer.renderToken(tokens, i, opts);

markdown.renderer.rules.heading_close = (tokens, i, opts, env, renderer) => {
  const open = tokens[i - 2];
  const id = open?.attrGet('id');
  const anchor = id && (open.tag === 'h2' || open.tag === 'h3') ? `<a class="anchor" href="#${escape(id)}" aria-label="Link to this section">#</a>` : '';
  return anchor + renderer.renderToken(tokens, i, opts);
};
const fence = markdown.renderer.rules.fence;
markdown.renderer.rules.fence = (tokens, i, opts, env, renderer) => {
  const language = tokens[i].info.trim().split(/\s/)[0] || 'text';
  const label = languageNames.get(Prism.languages[language]) ?? (language === 'text' ? 'Plain text' : language);
  return `<div class="sample"><div class="codebar"><span>${escape(label)}</span><button type="button" data-copy>Copy</button></div>${fence(tokens, i, opts, env, renderer)}</div>`;
};
markdown.renderer.rules.table_open = (tokens, start) => {
  let columns = 0;
  let isFirstCell = false;
  let hasCodeLabel = false;
  for (let i = start + 1; tokens[i].type !== 'table_close'; i++) {
    const token = tokens[i];
    if (token.type === 'th_open') columns++;
    if (token.type === 'td_open') isFirstCell = tokens[i - 1].type === 'tr_open';
    if (isFirstCell && token.children?.[0]?.type === 'code_inline') hasCodeLabel = true;
  }
  const kind = columns === 2 && hasCodeLabel ? ' class="reference-table"' : '';
  return '<div class="table-scroll"><table' + kind + '>';
};
markdown.renderer.rules.table_close = () => '</table></div>\n';

function lastUpdated(page) {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cs', '--', page], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function readPage(page) {
  const env = { page };
  const tokens = markdown.parse(fs.readFileSync(path.join(root, page), 'utf8'), env);
  const seen = new Set();
  const headings = [];
  let section;
  for (const [i, token] of tokens.entries()) {
    if (section && token.type === 'inline' && tokens[i-1]?.type !== 'heading_open') {
      section.text += ' ' + token.children.map(child => child.content).join('');
    }
    if (token.type !== 'heading_open') continue;
    const label = tokens[i+1].children.map(child => child.content).join('');
    const base = label.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s/g, '-');
    let id = base;
    for (let n = 1; seen.has(id); n++) id = base + '-' + n;
    seen.add(id);
    token.attrSet('id', id);
    const heading = { level: token.tag, label, id };
    if (token.tag === 'h2') {
      section = heading;
      section.text = '';
    }
    headings.push(heading);
  }
  const title = headings.find(h => h.level === 'h1')?.label || path.basename(page, '.md');
  const firstParagraph = tokens.findIndex(token => token.type === 'paragraph_open');
  const intro = firstParagraph >= 0 ? tokens[firstParagraph+1].content : '';
  const body = markdown.renderer.render(tokens, markdown.options, env);
  const words = body.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  return { title, headings, intro, body, minutes: Math.max(1, Math.round(words / 230)), updated: lastUpdated(page) };
}
for (const page of pending) documents.set(page, readPage(page));
const hLink = (href, label, more = '') => `<a href="${escape(href)}"${more}>${escape(label)}</a>`;
function sidebar(page) {
  // A group marked collapsed in navigation.mjs opens only while one of its pages is shown.
  return sections.map(([title, items, options = {}]) => {
    const current = items.some(([, target]) => target === page);
    return `<details${current || !options.collapsed ? ' open' : ''}><summary>${escape(title)}</summary>${items.map(([label, target]) =>
      hLink(pageHref(page, target), label, page === target ? ' aria-current="page"' : '')).join('')}</details>`;
  }).join('');
}
// The landing page: a hero with the product picture and calls to action, then every
// table whose first column links to a guide becomes a grid of cards.
function landing(page, doc) {
  const shot = escape(linkTo(homeMeta.image, page));
  const movie = homeMeta.video ? escape(linkTo(homeMeta.video, page)) : '';
  const actions = homeMeta.actions.map(([label, target, kind]) =>
    `<a class="button ${kind}" href="${escape(linkTo(target, page))}">${escape(label)}</a>`).join('');
  const media = movie
    ? `<video controls playsinline preload="none" poster="${shot}" aria-label="${escape(homeMeta.imageAlt)}"><source src="${movie}" type="video/mp4"></video>`
    : `<img src="${shot}" alt="${escape(homeMeta.imageAlt)}">`;
  const hero = `<section class="hero"><div class="hero-copy"><p class="eyebrow">${escape(homeMeta.eyebrow)}</p><h1>${escape(doc.title)}</h1><p>${markdown.renderInline(doc.intro)}</p><div class="actions">${actions}</div></div><figure>${media}</figure></section>`;
  return doc.body.replace(/<h1[^>]*>[\s\S]*?<\/h1>\s*<p>[\s\S]*?<\/p>/, () => hero)
    .replaceAll('<div class="table-scroll"><table>', '<div class="routes-table"><table>');
}
function adjacent(page) {
  const position = nav.findIndex(item => item.page === page);
  if (position < 0) return '';
  return `<nav class="turn" aria-label="Adjacent guides">${[[nav[position-1],'Previous', 'prev'],[nav[position+1],'Next', 'next']].filter(([item])=>item).map(([item, label, kind])=>
    `<a class="${kind}" href="${pageHref(page, item.page)}"><small>${label}</small><strong>${escape(item.label)}</strong></a>`).join('')}</nav>`;
}
const themeScript = `<script>(()=>{try{const t=localStorage.getItem('clipcraft-docs-theme');document.documentElement.dataset.theme=t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch{document.documentElement.dataset.theme='light'}})()</script>`;
const sun = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/></svg>';
const moon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.2 14.6A8.4 8.4 0 0 1 9.4 3.8a8.4 8.4 0 1 0 10.8 10.8Z"/></svg>';
const searchIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';
function layout(page, doc) {
  const assets = name => localUrl(outputFor(page), path.join(out, name));
  const group = nav.find(item => item.page === page)?.group || 'Reference';
  const toc = doc.headings.filter(h => h.level === 'h2').map(h => hLink('#'+h.id, h.label)).join('');
  const logo = linkTo(path.relative(path.dirname(page), 'public/logo.svg'), page);
  const isHome = page === home;
  const meta = isHome ? '' : `<p class="page-meta"><span>${doc.minutes} min read</span>${doc.updated ? `<span>Updated ${escape(doc.updated)}</span>` : ''}</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">${themeScript}<title>${escape(doc.title)} · ClipCraft Docs</title><meta name="description" content="${escape(doc.intro.replace(/[*_`[\]]/g, '').slice(0, 180))}"><link rel="icon" href="${logo}"><link rel="stylesheet" href="${assets('theme.css')}"><script defer src="${assets('search-index.js')}"></script><script defer src="${assets('reader.js')}"></script></head>
<body class="${isHome ? 'home' : 'guide'}" data-index="${assets('docs/README.html')}"><a class="skip" href="#article">Skip to content</a><header><a class="brand" href="${pageHref(page, home)}"><img alt="" src="${logo}"><b>ClipCraft</b><span>Docs</span></a><button class="search" type="button">${searchIcon}<span>Search docs</span><kbd>⌘K</kbd></button><button class="theme" type="button" aria-label="Switch color theme">${sun}${moon}</button><button class="menu" aria-expanded="false" aria-controls="sidebar" aria-label="Browse guides"><span></span></button></header>
<div class="shell"><nav id="sidebar" aria-label="Documentation">${sidebar(page)}</nav><main id="article" tabindex="-1">${isHome ? '' : `<div class="crumb">${hLink(pageHref(page, home), 'Docs')}<span>›</span>${escape(group)}</div>`}<article>${isHome ? landing(page, doc) : doc.body}</article>${meta}${adjacent(page)}<footer><span>ClipCraft documentation · MIT licensed code</span><span>Built from the Markdown in this checkout</span></footer></main>${isHome ? '' : `<aside>${toc ? '<h2>On this page</h2><nav aria-label="On this page">' + toc + '</nav>' : ''}</aside>`}</div>
<dialog aria-labelledby="search-title"><div class="dialog-head">${searchIcon}<h2 id="search-title" class="visually-hidden">Search documentation</h2><input type="search" aria-label="Search guides and sections" placeholder="Search guides and sections" autocomplete="off"><button class="close" aria-label="Close search">Esc</button></div><div id="results" aria-live="polite"></div></dialog></body></html>`;
}
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const file of ['theme.css','reader.js']) fs.copyFileSync(path.join(here,file),path.join(out,file));
const index = [];
for (const [page, doc] of documents) {
  const target = outputFor(page);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, layout(page, doc));
  index.push({ title:doc.title, path:pageHref(home,page), headings:doc.headings.filter(h=>h.level==='h2'), group:nav.find(item=>item.page===page)?.group || 'Reference' });
}
fs.writeFileSync(path.join(out,'search-index.js'), 'window.docsIndex = '+JSON.stringify(index)+';\n');
console.log(`Built ${documents.size} pages. Open ${outputFor(home)}`);
