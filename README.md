<h1><img src="static/icons/128.png" alt="" width="48" align="absmiddle"> Turn2PDF</h1>

Turn2PDF is a free, open-source Chrome extension. Mark the page area and the Next button once. It turns the pages, captures them, reads the text and builds one searchable PDF or an editable Word file.

It is made for flipbooks. Slide decks and other online viewers that show one page or spread at a time may also work.

![Four Turn2PDF screens: home, preview, capture and finish](docs/images/screens.png)

## Features

| Feature | Details |
|---|---|
| Searchable PDF | Text is recognized, then checked in the finished file |
| Editable Word file | Choose **Word (DOCX)** instead of PDF, or save one later from the same pages |
| Single pages or two-page spreads | Each side of a spread becomes its own page |
| Page-load speeds | From fast sites to very slow ones, or your own timing |
| No page count needed | Capture until you press Finish |
| Resume | Pages are saved one by one; continue after closing the browser |
| Page review | Recapture or delete a page; see pages with doubtful text |
| Languages | English included; Hindi, French, German and Spanish download when chosen |
| Backup | Move a project to another computer as one file |

## Install

You need [Node.js](https://nodejs.org) 22 or newer and Chrome 120 or newer.

1. Download this repository and open a terminal in its folder.
2. Run `npm install`, then `npm run build`.
3. Open `chrome://extensions` and turn on **Developer mode**.
4. Choose **Load unpacked** and select the `dist` folder.
5. Pin **Turn2PDF** to the toolbar.

To update, build again and press **Reload** on `chrome://extensions`. Removing the extension deletes your saved projects.

## Use

1. Open the document, then click the Turn2PDF icon.
2. Follow the steps: cover, page area, buttons, settings, preview.
3. Start the capture. Keep that tab in front and do not resize the window.

If pages load slowly, choose **Slow**, **Very slow** or **Custom** under "How fast do pages load?".

## Common jobs

| You want to | Do this |
|---|---|
| Capture two facing pages | Page area step: **Two-Page Spread**, then select both pages |
| Capture without a page count | Settings step: **I don't know the page count** |
| Stop at the last page | **This Is the Last Page – Finish Capture**, or **Finish after this page** while it runs |
| Continue a finished book | **Capture more pages** |
| Repair a spread captured as single pages | **Split pages in two** |
| Remove a page | **Review pages**, open the page, **Delete** |
| Get an editable document | Settings step: **Word (DOCX)**, or **Save as Word** on a finished book |
| Change format, language or quality | **Change and rebuild** |
| Improve text order in an older book | **Change and rebuild**, then **Read all text again** |
| Move a book to another computer | **Back up project**, then **Restore a backup** there |

An unfinished book restored from a backup goes through setup again, because window sizes differ. Its pages are kept.

## Privacy and permissions

Pages, text and PDFs stay on your computer. The only download is a language file from `cdn.jsdelivr.net`, after you agree. Nothing you capture is uploaded.

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Capture the tab where you click the icon, and turn its pages |
| `sidePanel` | Show the extension beside the page |
| `storage`, `unlimitedStorage` | Keep projects and page images |
| `downloads` | Save PDFs, Word files, text and backups |
| `power` | Keep the computer awake during a capture |
| Site access (optional) | Asked only when the document sits in a frame from another site |

## Permitted use

Capture only documents you own or have permission to copy. Turn2PDF does not get around logins, paywalls, download restrictions or capture blocks. You are responsible for following copyright law and each site's terms.

## Limits

- Sharpness depends on your screen. A larger page on screen gives better text.
- Some viewers ignore controls pressed by an extension. Use "I will turn the pages myself".
- Word files keep text, headings and pictures. Columns, fonts, colours and tables are not rebuilt, and recognized text can contain mistakes.
- A backup file contains the page images and text. Share it only with people who may read the document.

## Development

| Command | Purpose |
|---|---|
| `npm run typecheck` | Check types |
| `npm test` | Test logic, storage and PDF building |
| `npm run build:test`, then `npm run test:e2e` | Full runs on sample flipbooks |
| `npm run build`, then `node tests/e2e/toolbar.mjs` | Test the release build with a real toolbar click |

Browser tests need Chromium: `npx playwright install chromium`. The Hindi test downloads a language file. The `dist-test` build has access to all sites, so use it only for tests.

The design is described in [docs](docs/superpowers/specs/2026-12-27-flipbook-to-pdf-design.md).

## License

[MIT](LICENSE). Turn2PDF uses these libraries under their own licenses:

| Library | License |
|---|---|
| [Tesseract.js](https://github.com/naptha/tesseract.js) | Apache-2.0 |
| [PDF.js](https://github.com/mozilla/pdf.js) | Apache-2.0 |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | MIT |
| [Preact](https://github.com/preactjs/preact) | MIT |
| [fflate](https://github.com/101arrowz/fflate) | MIT |
