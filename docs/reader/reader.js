const searchButton = document.querySelector('.search');
const dialog = document.querySelector('dialog');
const search = dialog.querySelector('input');
const results = document.querySelector('#results');
const menu = document.querySelector('.menu');
const sidebar = document.querySelector('#sidebar');
const themeButton = document.querySelector('.theme');
const home = new URL(document.body.dataset.index, document.baseURI);

if (!/Mac|iPhone|iPad/.test(navigator.platform)) searchButton.querySelector('kbd').textContent = 'Ctrl K';

function showResults() {
  const query = search.value.toLowerCase().trim();
  const terms = query.split(/\s+/);
  const matches = [];
  for (const page of window.docsIndex) {
    if (!query || page.title.toLowerCase().includes(query)) {
      matches.push({ label: page.title, detail: page.group, href: page.path, priority: 0 });
    }
    if (!query) continue;
    for (const heading of page.headings) {
      const titleMatch = heading.label.toLowerCase().includes(query);
      const body = (heading.text || '').toLowerCase();
      if (titleMatch || terms.every(term => body.includes(term))) {
        matches.push({ label: heading.label, detail: page.title, href: page.path+'#'+heading.id, priority: titleMatch ? 1 : 2 });
      }
    }
  }
  results.replaceChildren();
  for (const match of matches.sort((a,b)=>a.priority-b.priority).slice(0,30)) {
    const item = document.createElement('a');
    item.href = new URL(match.href, home).href;
    const label = document.createElement('span');
    label.textContent = match.label;
    const detail = document.createElement('small');
    detail.textContent = match.detail;
    item.append(label, detail);
    results.append(item);
  }
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'No matching guide or section.';
    results.append(empty);
  }
}
function openSearch() {
  search.value = '';
  showResults();
  dialog.showModal();
  search.focus();
}
function setMenu(open) {
  sidebar.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
}
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('clipcraft-docs-theme', theme); } catch {}
}
themeButton.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
menu.addEventListener('click', () => setMenu(!sidebar.classList.contains('open')));
document.querySelector('main').addEventListener('click', () => setMenu(false));
searchButton.addEventListener('click', openSearch);
search.addEventListener('input', showResults);
search.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown') { event.preventDefault(); results.querySelector('a')?.focus(); }
  if (event.key === 'Enter') results.querySelector('a')?.click();
});
results.addEventListener('keydown', event => {
  const links = [...results.querySelectorAll('a')];
  const at = links.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' && at >= 0) { event.preventDefault(); links[Math.min(at + 1, links.length - 1)].focus(); }
  if (event.key === 'ArrowUp' && at >= 0) { event.preventDefault(); (at === 0 ? search : links[at - 1]).focus(); }
});
dialog.querySelector('.close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
dialog.addEventListener('close', () => searchButton.focus());
results.addEventListener('click', event => {
  if (event.target.closest('a')) dialog.close();
});
document.addEventListener('keydown', event => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  const shortcut = (event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey);
  if (!dialog.open && (shortcut || (event.key === '/' && !typing && !event.ctrlKey && !event.altKey && !event.metaKey))) {
    event.preventDefault();
    openSearch();
  }
  if (event.key === 'Escape') setMenu(false);
});
document.querySelectorAll('[data-copy]').forEach(button => {
  button.addEventListener('click', async () => {
    const code = button.closest('.sample').querySelector('code');
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = 'Code selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1800);
  });
});
// Highlight the section being read in the "On this page" list.
const tocLinks = [...document.querySelectorAll('aside nav a')];
if (tocLinks.length && 'IntersectionObserver' in window) {
  const byId = new Map(tocLinks.map(link => [decodeURIComponent(link.hash.slice(1)), link]));
  const visible = new Set();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) entry.isIntersecting ? visible.add(entry.target.id) : visible.delete(entry.target.id);
    const headings = [...byId.keys()];
    const active = headings.find(id => visible.has(id));
    if (!active) return;
    tocLinks.forEach(link => link.classList.toggle('active', link === byId.get(active)));
  }, { rootMargin: '-72px 0px -65% 0px' });
  for (const id of byId.keys()) {
    const heading = document.getElementById(id);
    if (heading) observer.observe(heading);
  }
}
// Keep the current page in view in a long sidebar.
const currentLink = sidebar.querySelector('[aria-current]');
if (currentLink && currentLink.offsetTop > sidebar.clientHeight * 0.7) {
  sidebar.scrollTop = currentLink.offsetTop - sidebar.clientHeight / 2;
}
