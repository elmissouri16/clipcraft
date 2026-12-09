# Preview the documentation

From the ClipCraft repository root, install the reader’s pinned dependencies and build the local HTML.

```sh
npm ci --prefix docs/reader
npm run --prefix docs/reader build
```

Open `docs/reader/dist/docs/README.html` in a browser. The guide, SDK tutorials and API reference share a sidebar, a light and dark theme, and local search (press **⌘K**, **Ctrl+K** or **/**). Source links and media resolve within this checkout. The build needs no running application or web server.

Edit the original Markdown to change an article. Add primary pages to `navigation.mjs` and rebuild after changes. The reader also renders Markdown reached through links from those pages. The landing page's hero picture and buttons are set by `home` in the same file. Folders listed in `exclude` (currently `docs/history/`) are not built or searched, and links into them open the Markdown file in the checkout.

GitHub alert syntax (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`) renders as a callout in both places. On the landing page, tables whose first column links to a guide become cards.
