# Keating development log

## 2026-12-25 • Deep comprehension

The goal is independent reconstruction, a grasp of assumptions and limits, and transfer to unfamiliar situations. Measure the boundary during probing. Let the learner choose a separate review depth for each lesson. Begin review with recall and repair only what needs it. Evidence lives in timestamped sessions. Graph membership means coverage.

The first implementation uses the existing prober assessment, plan and transcript. The teacher is instructed to label the measured boundary and starting point separately and verify transfer. This is prompt guidance. It does not enforce a completion gate. Saved prompt overrides may supersede bundled changes.

## Study workspace

Run `npm run desktop:dev` for the development shell, or `npm run dev` for localhost. Configure models on the Mac. Work in this branch uses the same local Next development server for the desktop and paired tablet. The packaged Electron server has its own authentication and does not accept iPad pairing through this script.

### Teaching and review

Choose a review depth before opening a lesson. The probe card shows measuredBoundary and teachingStart when returned. Discuss or revise the proposed start during plan approval. Those fields are optional for older sessions. The tutor checks reconstruction, limits and transfer. These are model instructions, not a hard completion gate. Existing custom prompt overrides can supersede the bundled instructions.

Review shows tutor observations and self-assessments separately. An open session imports a correctly formatted evidence line from a completed assistant message once per message ID. Missing evidence stays unknown. Check the evidence against the original work. A due link prepares a new practice draft. The scheduling heuristic gives assisted or unresolved attempts one day and independent attempts three. Successful independent recall after the due date doubles the prior interval up to 30 days. Matching uses case-insensitive topic names and never modifies graph claims.

### Sources

In New Session open Class & sources. Choose a semester and class or leave the class blank for independent study. Import selected files, a folder or a public HTTPS link. Save class & sources to keep the list independently of starting a lesson. Local paths and identifiers enter the opening prompt. File-access restrictions still apply. Retrieved contents may be sent to the configured model. Do not import secrets.

- Text, Markdown, CSV, VTT, SRT and saved HTML are readable text. Web import extracts static page text, without logging into sites or running page scripts.
- DOCX, PPTX and EPUB text extraction requires unzip. Complex layouts, equations and images may be lost. Use a PDF for visual fidelity. Image files and PDFs remain intact for vision and page reading.
- YouTube imports use yt-dlp for available English captions. They do not download video. Audio and video files use uv with faster-whisper and the base model locally. Initial use requires package and model downloads. Large files may exceed the existing Next proxy limit of about 26 MiB. Split these into chapters.
- Class sessions prefer the instructor's approach. Outside additions should be marked. Check the reported import count and errors before starting.

### References and board

Select transcript text then click References. Alt-click a rendered equation or figure to capture it. Preview accepts a source UUID with optional page, a claim ID, or a timestamped YouTube link. Use the forms `source UUID 12` or `claim NODE_ID`. Pin a preview to keep it visible. Cite inserts a quote in the ordinary composer. Tutor markers use bold Markdown around `source UUID PAGE`, `video VIDEO_ID SECONDS`, `claim NODE_ID` or `ref UUID`. Preview depends on the renderer and on valid identifiers.

Board uses a fixed 1100-unit width and extends downward. Mouse and Pencil draw at constant thickness. Touch navigates. Lasso switches to Move. Clear acts on the selection or asks before clearing the board. Insert an image or a PDF page. Attach changes captures the bounding area of recent objects. Region overrides that crop. A snapshot is archived at attachment time even if the draft is later canceled. Check the thumbnail before sending. Open responses accept an image alone. Choice questions still require a choice.

### iPad

- Full learning UI — start the local development app, then run `npm run ipad` on a trusted private network with OpenSSL available. Scan the single-use QR. The server creates a temporary self-signed TLS certificate. Verify the SHA-256 fingerprint displayed on the Mac against the certificate before proceeding. If you cannot verify it, stop. Do not share the QR. Pairing grants access to the study records and can spend model credits. Provider and key management remain on the Mac. The gateway expires after four hours or stops with Ctrl+C. Use one device at a time for editing a given board in this mode.
- Companion mode — run `npm run board:pair` on the Mac. Open Board, choose Pair iPad, enter the terminal code and scan the QR. The board-only relay uses unencrypted HTTP/WebSocket on port 4872. Use only on trusted Wi-Fi. Keep the host board mounted. The tablet retries dropped connections while the host remains up. Changes made offline may be lost on reconnect. The relay ends on host disconnect or Ctrl+C. Message size is capped at 16 MiB.

### Data and verification

Study files live under the configured data directory in study/. Back up the entire data directory, including chats and graph, together. Older browser classes, references and IndexedDB boards migrate on first use where no server copy exists. Local board storage remains a fallback. A stale write is rejected. Preserve conflicting work before reloading. Removing a chat or reference does not delete archived files. Absolute paths in older prompts may need updating after moving computers.

Physical Pencil and Safari testing and live tutoring still require the owner's device and model connection. Check a confident misconception, a fresh transfer problem, and recall after a delay. The homepage, broader visual redesign and agent drawing commands remain separate work.

Keep the LearnHarness history, NOTICE and AGPL-3.0-only license. Never commit account credentials or study data.
