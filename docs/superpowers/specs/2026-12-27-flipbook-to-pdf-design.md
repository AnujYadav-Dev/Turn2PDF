# Flipbook to Searchable PDF: Design

Date: 2026-12-27
Name: released as Turn2PDF; "Flipbook to PDF" was the working name
Status: approved 2026-12-27; updated with page-load speed options

## 1. Intent

A Chrome extension that turns a flipbook the user is authorized to reproduce into one clean, searchable PDF. The user marks the page area and navigation buttons once, enters a page count, and starts the run.

| Goals | Non-goals (v1) | Failure even if it runs |
|---|---|---|
| Simple guided setup | Fetching source files from the viewer | A page missing or out of order without notice |
| Output faithful to the screen | Getting past logins, paywalls or download blocks | A PDF called searchable when it is not |
| Correct order, no silent gaps | Capturing in a background tab | Lost pages after a crash |
| Local processing | Cloud OCR or sync | Captures leaving the machine |
| Resumable projects | Right-to-left and CJK OCR | Distorted or needlessly downscaled pages |

## 2. Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| Screen capture (`captureVisibleTab`) | Few permissions; sharpness limited by the screen | **Chosen by the user** |
| Debugger-based high-res capture | Can exceed screen resolution; needs debugger permission and shows a banner | Rejected |
| Test both first | Evidence before choosing; extra step | Not needed |

## 3. Constraints

| Constraint | Consequence |
|---|---|
| Only visible pixels are captured | The flipbook tab must stay in front; the run pauses otherwise |
| Capture calls are rate-limited | All captures go through one throttled queue |
| `activeTab` access is temporary | After navigation or restart, the user clicks the extension icon again |
| Manifest V3 forbids remote code | OCR worker, WASM core and libraries are bundled |
| Scripted clicks are untrusted events | Some viewers ignore them; fallbacks are required |

## 4. Architecture

Stack: Manifest V3, TypeScript, Vite, Preact, Tesseract.js, pdf-lib, pdf.js (verification only).

| Module | Responsibility |
|---|---|
| `background/` | Icon click: grants tab access and opens the side panel. No long-running work |
| `panel/` | Side panel UI: dashboard, wizard, progress, completion, settings |
| `runner/` | Capture state machine; runs in the side panel |
| `content/selector` | Resizable selection rectangle drawn over the page |
| `content/picker` | Navigation control picker, in any permitted frame |
| `content/navigator` | Performs next/previous and reports viewport state |
| `capture/` | Throttled capture, crop, stability check, duplicate check |
| `ocr/` | OCR preprocessing and Tesseract worker |
| `pdf/` | PDF assembly and searchability verification |
| `store/` | IndexedDB projects, pages and blobs |

The runner lives in the side panel, not the service worker, because Chrome can stop an idle service worker mid-run. Closing the panel pauses the run; saved pages are unaffected.

### Permissions

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Capture and page tools on the tab the user invoked |
| `sidePanel` | Main interface |
| `storage`, `unlimitedStorage` | Settings and page images |
| `downloads` | Save the PDF |
| Optional host access | Requested for one frame's origin only, when controls are inside a cross-origin frame |

No cookie, history or debugger permission. The extension does not read cookies, form values or tokens.

## 5. Workflow

### Dashboard

Logo and name, New Capture, Resume Capture, recent projects, completed PDFs, settings. A new project asks for a name and a confirmation that the user may reproduce the document. Names are made unique; replacing or deleting a project always asks first.

### Wizard

| Step | Behaviour | Continue when |
|---|---|---|
| 1. Cover Page | Yes/No. If Yes, select, preview, confirm or reselect | Skipped or confirmed |
| 2. Page Area | Draw, move, resize; live dimensions and preview | Confirmed and valid |
| 3. Navigation Controls | Pick Next, then Previous; preview each; test both | Next changes the page and Previous returns, or manual mode is chosen |
| 4. Capture Settings | See below | Values valid |
| 5. Preview | One test capture with OCR sharpness result | User confirms |
| 6. Capture | Progress and controls | Run completes |

Selection tools are drawn in the page and removed before every capture. Coordinates are viewport-relative CSS pixels, saved with viewport size and zoom.

### Settings and defaults

| Setting | Default |
|---|---|
| Starting page number | 1 (used for labels and file names) |
| Total pages | Required; counts book pages, excluding the cover |
| Page view | Single; or spread with an adjustable split line |
| Next presses from cover to starting page | 1 (only with a cover) |
| Page-load speed | Normal. Presets below, or custom values |
| OCR language | English |
| PDF quality | High |

| Preset | Delay after navigation | Screen must stay steady | Longest wait |
|---|---|---|---|
| Fast | 0.5 s | 0.6 s | 10 s |
| Normal | 1 s | 1.2 s | 20 s |
| Slow | 3 s | 2 s | 45 s |
| Very slow | 6 s | 3 s | 90 s |

### Reaching the start

- Without a cover, the user opens the starting page and confirms it in Preview.
- With a cover, the user configures the cover first, then moves to the starting page.
- At run start, the extension presses Previous the configured number of times to reach the cover. It compares the screen with the confirmed cover preview.
- If the cover does not match, the run stops and asks the user to open it. It then moves forward to the starting page.

### Spreads

In spread view each screen gives two pages, left then right. If the total is odd, the last right-hand half is dropped. The Preview shows both halves.

## 6. Capture loop

1. Check that the tab is in front and that viewport size and zoom match the saved setup.
2. Wait the configured delay.
3. Wait until the screen has changed, visible images have loaded, and the crop stays steady for the set time. Give up at the longest wait.
4. Validate: correct dimensions, not a single flat colour, not a duplicate.
5. Save page image and progress in one database transaction.
6. Navigate, then confirm that the screen changed.

| Situation | Response |
|---|---|
| Screen never settles | Pause: Retry, Capture anyway, Stop |
| Screen unchanged after Next | Keep waiting until the longest wait. Never press again automatically, because a slow page would be skipped |
| Still identical | Pause: Wait longer, Press again, I turned it myself, Keep as genuine duplicate, Stop |
| Flat-colour page | Ask whether it is a genuine blank page |
| Blocked or black capture | Stop and explain; no workaround is attempted |

Cancel keeps the project and its saved pages. Deleting them is a separate confirmed action.

### Navigation methods, in order

1. Click the saved element, found by selector and checked against its label and position.
2. Click the saved point, for controls drawn on a canvas.
3. Send an arrow key.
4. Manual: the user turns the page and presses Capture.

The method that works in step 3 of the wizard is saved. The runner does not switch methods mid-run without asking. Setups can be reused for the same origin and are always revalidated.

## 7. Images and OCR

| Topic | Decision |
|---|---|
| Stored image | Lossless PNG at captured resolution |
| Rotation | User corrects in 90° steps in Preview; applied to all pages |
| Contrast | Greyscale, contrast and upscaling on a temporary OCR copy only |
| PDF image | Original appearance; no contrast change |
| Languages | English bundled. Hindi, French, German and Spanish download after consent |
| Download content | Language files only; captures are never sent |

### Sharpness check

Preview runs OCR and measures median word height in captured pixels. Low recognition confidence also lowers the rating. Small text is enlarged for OCR only.

| Median height | Result |
|---|---|
| 14 px or more | Good |
| 9 to 13 px | Warning: use full screen, zoom in the viewer, or single-page view |
| Below 9 px | Strong warning; the user must explicitly accept |

A page with no text, such as a picture, reports "no text found" and suggests testing another page.

## 8. PDF

| Topic | Decision |
|---|---|
| Page size | Proportional to the crop; no margins |
| Order | Cover, then page index; checked for gaps before assembly |
| Quality | Best: PNG. High: JPEG 95. Small: JPEG 80 |
| Text layer | Invisible text per word, scaled to its box, with one embedded glyphless font that covers every script |
| Output | Saved through Chrome downloads; a copy is kept in the project for Preview and Open |

### Verification

The finished PDF is reopened with pdf.js. Page count and page sizes are checked, and extracted text is compared with OCR text page by page.

| Result | Label |
|---|---|
| Every page with OCR text matches | Searchable |
| Some pages fail OCR or do not match | Partly searchable, with page numbers |
| None match | Not searchable |

Pages without text are listed separately and do not count as failures.

## 9. Data

| Record | Fields |
|---|---|
| Project | id, name, origin, status, rights confirmation, cover, area, navigation, settings, completed count, PDF record, dates |
| Page | project id, index, label, image blob, hash, capture status, OCR status, words with boxes |
| PDF record | blob, size, verification result, download id and path |

Project status: `draft`, `ready`, `capturing`, `paused`, `processing`, `complete`. On startup, any `capturing` or `processing` project becomes `paused`.

## 10. Errors and recovery

| Error | Recovery offered |
|---|---|
| Page fails to load | Reload and resume |
| Navigation fails | Retry, repick, manual |
| Viewport or zoom changed | Restore the size, or reselect the area |
| Tab hidden or closed | Return to or reopen the tab, confirm position, resume |
| Panel or browser closed | Resume from the dashboard |
| Page access expired | Click the extension icon once |
| Missing page | Listed before PDF assembly; recapture |
| OCR failure | Retry, or continue with the page marked not searchable |
| Low storage | Estimated before the run and checked during it; pause before failure |

On resume, the extension shows the last saved page and asks the user to open the next one. It cannot reliably know the viewer's position after a reload.

## 11. Interface

Minimal: indigo primary, slate secondary, neutral backgrounds, green/amber/red for status. Rounded cards, subtle shadows, one icon set. Light, dark and system themes; dialogs follow the active theme. The step indicator marks completed, current and pending steps. Keyboard operable, visible focus, reduced-motion support.

- **Progress:** current and total pages, percentage, completed pages, estimated time left, status, Pause, Resume, Cancel.
- **Completion:** pages captured, OCR result, PDF size, location, Preview, Open, Start New Project.

## 12. Testing

| Level | Coverage |
|---|---|
| Unit | Crop maths, spread split, duplicate check, state transitions, page order, text placement |
| Browser | Local sample flipbooks: basic, canvas, cross-origin frame, spread, slow animation, broken Next, blank and duplicate pages |
| Recovery | Close the panel, tab and browser mid-run; resume |
| Output | Known text searched in the PDF; checked in Chrome and one other reader |
| Manual | Real icon click and access expiry; final run on the user's authorized flipbook |

Automated browser tests use a test-only build with broader host access, because automation cannot click the toolbar icon. The release build does not include that access.

## 13. Phases

| # | Deliverable | Passes when |
|---|---|---|
| 1 | This document | User approves |
| 2 | Dashboard, wizard, themes | All screens work in both themes |
| 3 | Area selector, control picker | Works in frames and after resize |
| 4 | Capture and progress | 20 sample pages in order, no duplicates |
| 5 | OCR and sharpness check | Text matches the known sample |
| 6 | PDF and verification | Search and selection work |
| 7 | Project management, recovery | Resumes after tab and browser closure |
| 8 | Full test | Passes on the authorized flipbook |

## 14. Open risks

| Risk | Handling |
|---|---|
| Real viewer behaviour is unknown | Check the user's flipbook before phase 3 |
| Opening the panel by icon click must also grant tab access | Prove at the start of phase 2 |
| Tesseract worker loading in the extension | Prove at the start of phase 5 |
| Very large books may exhaust memory during assembly | Test 300 pages in phase 6; warn above the proven limit |

## 15. Left to the builder

File layout inside modules, component structure, hash algorithm, exact spacing and icons, wording of messages.

## 16. Version 1.1

Approved by the user on 2026-12-27. Where this section differs from the ones above, this section applies.

| Feature | Behaviour |
|---|---|
| Finish capture | Offered when the page does not change, looks empty, or Next is disabled, and while paused. The last saved page is shown before confirming. The page count is corrected and the PDF is a normal one |
| Finish after this page | Saves the page on its way, then asks for the same confirmation |
| Open-ended capture | No page count; ends only when the user finishes |
| Last spread | The user says whether the book ends on the left or right page |
| Page mode | Single Page or Two-Page Spread, chosen with the page area. A wide area in Single Page mode shows a hint |
| Fold | Found from unprinted columns near the middle; used until the user moves the split |
| Reading order | Automatic page layout, then joined columns are separated. Tables with few words per cell stay together |
| Paragraphs | From spacing, indents, short last lines and text size. Kept in the text export |
| Split saved pages | Turns wide pages into two, without capturing again |
| Delete page | Later pages move up. Each page remembers its half, so recapture stays correct |
| Change and rebuild | New language or quality from the saved pages |
| Sound, keep awake, early reading | On by default; each can be turned off. Keep awake uses the `power` permission |
| Doubtful text | Confidence below 75, or more than 20% weak words |
| Backup | One local file with images, text, PDF and setup. Every value is checked on restore, and a new project is created |

## 17. Version 1.2: Word output

| Topic | Decision |
|---|---|
| Choice | PDF (default) or Word (DOCX), in Settings and in Change and rebuild. A finished book can be saved in the other format without capturing again |
| PDF record | Always built, also for Word projects, so Preview and Save PDF keep working |
| Text | Paragraphs in reading order; words split at line ends are joined |
| Headings | Up to three lines of text at least 1.4 times the usual height; 1.9 times gives the top level |
| Pictures | Larger areas that differ from the paper and hold no recognized text. Placed before the next text below them |
| Cover and pages without text | Kept as a full picture. Confirmed blank pages stay blank |
| Page size | A4. Every book page starts on a new page |
| Verification | The file is reopened; every page's letters must match the recognized words, and every picture must be present |
| Not rebuilt | Columns, fonts, colours, tables, bold and italic |
