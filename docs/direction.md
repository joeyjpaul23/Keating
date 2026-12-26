# Keating development log

## 2026-12-25 • Deep comprehension

The goal is independent reconstruction, a grasp of assumptions and limits, and transfer to unfamiliar situations. Measure the boundary during probing. Let the learner choose a separate review depth for each lesson. Begin review with recall and repair only what needs it. Evidence lives in timestamped sessions. Graph membership means coverage.

The first implementation uses the existing prober assessment, plan and transcript. The teacher is instructed to label the measured boundary and starting point separately and verify transfer. This is prompt guidance. It does not enforce a completion gate. Saved prompt overrides may supersede bundled changes.

## Trying the first build

- Use `npm run desktop:dev` for the existing Electron development shell. Model configuration is still required for actual lessons.
- In New Session choose review depth. Under Class & sources enter a semester, class and source paths, links or notes. They travel with the opening message to the configured model. Saved classes are grouped by semester on this device after session creation. Leave the class blank for independent study.
- In an existing session open Board. Pen or mouse draws at fixed width. Touch navigates. The page is 1100 units wide and extends downward. Lasso switches to Move. Clear affects the selection or asks before clearing everything. Insert accepts an image or one PDF page. Attach changes captures the bounding area of edited objects. Region overrides that crop. Check the thumbnail before sending. The submitted PNG travels through the native image channel. Open responses accept an image alone. Choice questions still need a choice.
- The editable canvas is in IndexedDB. Session attachments are separate. Browser and desktop storage are separate. Saved classes and references use localStorage. Removing a chat does not purge these device-local copies.
- On trusted private Wi-Fi only, run `npm run board:pair` on the Mac. Open the board, choose Pair iPad, enter the terminal code and scan the QR with the iPad. The separate HTTP/WebSocket process listens on port 4872 and serves only board assets and paired board state. Traffic is unencrypted. Keep the host board mounted. Stop with Ctrl+C. Closing the host connection ends pairing. Concurrent conflicting edits may require Undo. Large boards are limited by a 16 MiB message cap.
- Select chat text and click References. Hover to preview or tap to pin. Cite inserts a quote in the ordinary composer. Saved excerpts persist on this device.

## Remaining work

1. Test deep comprehension in live lessons, including correct answers with flawed reasoning, delayed recall, and transfer. Add structured evidence and distinct measured/start fields with explicit user review.
2. Validate Pencil, touch, pairing and reconnect across real devices. Add protected full-session iPad access without exposing the desktop server. Keep desktop as the primary app.
3. Move class membership, boards and references into portable local storage. Support a source library for textbooks, PDF, slides, websites, YouTube, Markdown, text, images, handwritten notes, recordings and folders. Preserve instructors' methods and label outside material.
4. Extend references to exact equations, figures, board versions, PDF pages, video timestamps, graph claims and cross-session passages. Add tutor-created links and in-place navigation.
5. Defer the homepage, full visual redesign and agent board commands until the owner revisits them.

Keep the LearnHarness history, NOTICE and AGPL-3.0-only license. Never commit account credentials or study data.
