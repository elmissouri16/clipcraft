# Localization: one dictionary per language, every UI string through t()

ClipCraft's interface is available in English, French, Spanish and Arabic. The user picks the language in
Settings > General > Language (System language, English, Français, Español, العربية); the choice is saved in
settings and applies when ClipCraft restarts, because the language is settled once before anything
renders and never changes while the app runs.

## Where the text lives

- `shared/i18n/en.json`, `fr.json`, `es.json`, `ar.json`: flat objects, key to text. English is the
  source; the others carry every key English has. A missing key falls back to English, then to the key.
- `src/i18n/index.js` (renderer) and `electron/system/i18n.cjs` (main process) read the same
  files. `src/i18n/boot.js` is the first import of `src/main.jsx`, so module-level tables may call
  `t()` directly.

## Conventions

- **Keys** are `<area>.<slug>`: a short area per surface (`home`, `settings`, `timeline`,
  `inspector`, `pilot`, `export`, `main` …) and a lower-case snake slug of the English text,
  at most ~40 characters. Reuse an existing key when the English text is identical.
- **Placeholders** are `{name}`: `t('home.version', { version })` with `"Version {version}"`. Never
  build a sentence by concatenating translated fragments; put the whole sentence in one key.
- **Plurals** use `tn(key, count)` with an object value: `"library.items": { "one": "{count} item",
  "other": "{count} items" }`. French and Spanish use the same forms; Intl.PluralRules picks.
  Arabic has `one`, `two`, `few`, `many` and `other` (and may add `zero`); its `one` and `two` forms may
  leave `{count}` out, because the word already says the number. A form a language leaves out uses `other`.
- **Inline markup** uses `rich(key, params, tags)` with `<b>`, `<i>`, `<code>`, `<kbd>`, `<br/>`
  or a custom tag mapped to a function: `rich('x.y', {}, { a: (s) => <button …>{s}</button> })`.
- **Dates and numbers** go through `formatDate`, `formatDateTime`, `formatNumber` so they follow
  the language. Arabic uses Latin digits, like the timecodes and number fields around them.
- **Not translated:** brand and product names (ClipCraft, CraftAI, Gemini, Codex …), model ids,
  URLs, file names and extensions, CSS classes, data attributes, keyboard key names, anything sent
  to a model (tool names, descriptions, prompts, tool results) and developer-only console text.
- **Wording:** plain, short, sentence case, active voice. No em dashes anywhere, in any language:
  use a period, a comma, a colon or parentheses instead. The ellipsis character (…) is fine.
  Short labels (buttons, aria labels, menu items, titles) keep their established English text;
  polish only sentences and hints.
- **Catalog names** (filters, effects, transitions, text templates, animations, blend modes, mask
  shapes, crop ratios, LUTs, playback quality, collections) are data the agent tools match on and
  projects persist, so the tables keep their English names and the UI shows
  `catalogName(kind, item)` / `catalogLabel(kind, text)` from `src/i18n/catalog.js`, which look up
  `catalog.<kind>.<slug>` and fall back to the English name. `node scripts/i18n-catalog-keys.cjs`
  regenerates those keys from the tables.
- **Main-process messages** that the UI shows (dialog titles and buttons, save/open/export errors)
  use `electron/system/i18n.cjs`'s `t()` with `main.*` keys. Messages that an agent tool also
  reads stay English, since they are data for the model.

## Right-to-left languages

`setLanguage` puts `lang` and `dir` on the document, and the layout follows from CSS alone:

- **Interface layout uses logical properties**: `margin-inline-start`, `inset-inline-end`,
  `text-align: start`, `border-start-start-radius`. Write `left` and `right` only for something that
  must not mirror. In JSX, inline styles follow the same rule.
- **Left to right in every language**: the timeline, the stage, the transport, sliders, curves, scopes,
  meters and crop or trim strips. They compute positions from `clientX` or draw a scale. The "Text
  direction" section at the end of `src/styles/styles.css` lists them once with `direction: ltr`; add a
  new one there. Logical properties resolve with the element's own direction, so an element with
  `direction: ltr` keeps physical margins and offsets. Menus and dialogs inside these areas are
  interface again and are listed next to them.
- **Code that works with pointer or window coordinates** asks `isRTL()`: splitters, context menus,
  popover anchors and arrow keys in a grid. Nothing else should need it.
- **Icons that point along the reading direction** (chevrons, back and forward arrows, side panels) are
  mirrored in the same CSS section. Media, time, undo and redo icons are not.
- **User text** (names, titles, captions, paths, chat) can be of either direction in any interface
  language. Give its element `unicode-bidi: plaintext` through the list in the same section, or wrap it in
  `<bdi>` when it shares a line or a block with interface text. Do not use `dir="auto"` on an element that
  also carries layout: it changes the direction that logical properties resolve with. Show a file name
  through `fileText(name)`, so the digits of "فيديو 2024.mp4" stay with the extension.
- **Values in a sentence** need nothing from the caller: in Arabic, `t()` isolates a parameter such as a
  file name and keeps a number in front of its unit ("4 GB").
- **Canvas text** inherits the page direction. Code that draws at measured positions sets
  `ctx.direction` itself.
- **The main process** uses the same rules, and its menus and dialogs come from the same dictionary. When
  macOS itself runs right to left, the window buttons are on the right whatever language ClipCraft uses;
  `data-window-buttons` on the document tells the top bar.

## Adding a language

Add `shared/i18n/<id>.json` with every key, then the id to `DICTS` and `LANGUAGES` in
`src/i18n/index.js` and to `DICTS` and `LANGUAGE_IDS` in `electron/system/i18n.cjs`. For a right-to-left
language, extend `isRTL` in `src/i18n/index.js`.

## Tooling

- `node scripts/i18n-wrap.cjs [--apply] [--report file] [files]` wraps the unambiguous plain strings
  of JSX files (a text node alone in its element, and title / aria-label / placeholder / alt /
  aria-description / label attributes) and lists everything else for a hand pass. With `--check`
  it exits non-zero while plain strings remain. It appends new keys to `en.json`.
- `tests/unit/system/test-i18n.mjs` checks the layer and the dictionaries: every language has every
  key, placeholders match across languages, no em dashes, plural objects are complete, and the
  translations are not copies. It also covers direction, isolation and digits in Arabic.
- `tests/unit/system/test-i18n-coverage.cjs` runs the extraction script in `--check` mode: no plain
  UI string may sit outside `t()` in the renderer's JSX.
- `tests/unit/system/test-language-ui.cjs` launches the real app in French and in Arabic (or only in
  `FVE_UI_LANGUAGE=es`) and checks that Home, the Settings rail, the Language page and About render in
  that language with no English left on the controls it inspects. It also checks the direction: which side
  the library, inspector and settings rail are on, that time runs left to right, and that a splitter
  follows the pointer and the arrow keys.
- `scripts/i18n-merge-parts.cjs` folds `shared/i18n/parts/*.en.json` (keys a hand pass added) into
  `en.json`.
