# Flipbook to Searchable PDF Implementation Plan

**Goal:** Chrome extension that captures an authorized flipbook and saves one verified, searchable PDF.
**Architecture:** Side panel holds the UI and the capture runner. An injected content script selects areas and presses controls. IndexedDB holds all state.
**Tech stack:** Manifest V3, TypeScript, Vite, Preact, Tesseract.js, pdf-lib, pdf.js, Vitest, Playwright.
**Spec:** `docs/superpowers/specs/2026-12-27-flipbook-to-pdf-design.md`
**Execution:** inline, in one session.

## Global constraints

- No remote code, no cookie, history or debugger permission.
- Captures never leave the machine. Only language data may be downloaded, after consent.
- Never skip, duplicate or reorder a page without the user's decision.
- Next is never pressed twice automatically: a slow page would then be skipped.

## Review focus

| Condition | Expected | Test |
|---|---|---|
| Page loads slowly after Next | Wait; no second press | `runner.test.ts` slow page |
| Loading screen is blank and static | Keep waiting | `runner.test.ts` blank first |
| Two pages differ only in page number | Seen as different | `image.test.ts` small change |
| Odd page count in spread view | Extra half dropped | `runner.test.ts` odd spread |
| Page with no text | Listed, not a failure | `pdf.test.ts` no text |

## Tasks

| # | Files | Produces | Proof |
|---|---|---|---|
| 1 | `scripts/build.mjs`, `static/manifest.json`, `src/types.ts` | Release build and test build | Both builds load |
| 2 | `src/capture/image.ts`, `geometry.ts` | `diffPixels`, `isFlat`, `cropRect`, `splitSpread` | Unit tests |
| 3 | `src/store/db.ts` | Projects, pages, PDFs, setups | Unit tests |
| 4 | `src/content/*` | Area selector, control picker, navigator | Browser tests, incl. frames |
| 5 | `src/runner/runner.ts`, `src/capture/tab.ts` | `runCapture(project, deps)` | Fake flipbook unit tests; browser tests |
| 6 | `src/ocr/*` | `recognizePage`, sharpness rating | Browser test on known text |
| 7 | `src/pdf/*` | `buildPdf`, `verifyPdf` | Unit tests; browser test |
| 8 | `src/panel/*` | Dashboard, wizard, progress, completion | Browser test; screenshots in both themes |

## Additions approved by the user

| Feature | Behaviour |
|---|---|
| Page-load speed | Fast, Normal, Slow, Very slow, Custom: delay, steady time, longest wait |
| Smart wait | Waits for the change, for images to finish, and for a steady screen |
| Page review | Thumbnails of every page, flags, and recapture of a single page |
| Saved site setups | Reuse area and buttons on the same site |
| Text export | Save recognized text as a `.txt` file |
| Partial PDF | Build a PDF from the pages captured so far, only on request |
