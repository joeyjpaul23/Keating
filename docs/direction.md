# Keating development log

## 2026-12-25 • Deep comprehension

The goal is independent reconstruction, a grasp of assumptions and limits, and transfer to unfamiliar situations. Measure the boundary during probing. Let the learner choose a separate review depth for each lesson. Begin review with recall and repair only what needs it. Evidence lives in timestamped sessions. Graph membership means coverage.

The first implementation uses the existing prober assessment, plan and transcript. The teacher is instructed to label the measured boundary and starting point separately and verify transfer. This is prompt guidance. It does not enforce a completion gate. Saved prompt overrides may supersede bundled changes.

## Study workspace

Run `npm run desktop:install` for the Mac app, which then updates itself from this checkout ([details](desktop-release.md#your-own-mac-app-updated-from-this-checkout)). Run `npm run desktop:dev` for the development shell, or `npm run dev` for localhost. Configure models on the Mac. Work in this branch uses the same local Next development server for the desktop and paired tablet. The packaged Electron server has its own authentication and does not accept iPad pairing through this script.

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
- Companion mode — run `npm run board:pair` on the Mac. Open Board, choose Pair iPad, enter the terminal code and scan the QR. The board-only relay uses unencrypted HTTP/WebSocket on port 4872. Use only on trusted Wi-Fi. Keep the host board mounted. The tablet retries dropped connections while the host remains up and merges what was drawn on either side when it returns. Reloading the tablet page before it reconnects loses its unsent marks. A relay started before the agent board vocabulary must be restarted, because the page now loads one more file. The relay ends on host disconnect or Ctrl+C. Message size is capped at 16 MiB.

### Data and verification

Study files live under the configured data directory in study/. Back up the entire data directory, including chats and graph, together. Older browser classes, references and IndexedDB boards migrate on first use where no server copy exists. Local board storage remains a fallback. A stale write is rejected. The board then fetches the newer copy, merges by item and saves again. Class and reference lists do not merge, so preserve conflicting work there before reloading. Removing a chat or reference does not delete archived files. Absolute paths in older prompts may need updating after moving computers.

### Knowledge graph semantic hierarchy

Propositions carry an optional 4-level conceptual taxonomy (`domain`, `discipline`, `topic`, `conceptGroup`) above the proposition's short headword (`name`) and full statement. The extractor assigns canonical textbook terminology describing the subject matter itself, never course codes or lecture numbers, and is shown the paths already in the graph so sources reuse them. Zooming smoothly transitions through all 5 levels (Domain → Discipline → Topic → Concept group → Proposition), with a top-left zoom-level bar and a dual **Hierarchy** drawer (**Concepts** vs **Classes**). Academic context (`Semester › Class › Session`, read from saved classes) stays separate from semantic taxonomy so concepts learned across multiple courses link to the same underlying node. Legacy untagged nodes fall back cleanly to birth-session clusters and can be categorized inline from any node's detail card (`PUT /api/graph/nodes/[id]/taxonomy`).

Physical Pencil and Safari testing and live tutoring still require the owner's device and model connection. Check a confident misconception, a fresh transfer problem, and recall after a delay.

### Agent board vocabulary

The teacher and the practice agent can use the session board. The prober and free sessions cannot. There is no freehand tool: every mark is a label, shape, arrow, set of axes with curves, or picture.

- `board_look` returns a picture with coordinates along its edges, the rows of handwriting, and the ids of figures and images.
- `board_draw` places a structured figure below everything on the board, or at given coordinates. It refuses to cover existing work unless told to overlap. `replaces` revises one of the agent's own figures.
- `board_ask` places a prompt over a dashed work area holding a partial figure. The learner draws on it and attaches the result to the question or problem posed in the same reply. The attached picture includes the whole work area.
- `board_point` boxes, underlines or points at a region or item, with a callout placed on clear paper.
- `board_clear` removes the agent's own marks.

Every agent mark carries `author: "agent"` and a group id. Items without an author are the learner's. Agents write through `src/store/board.ts`, which accepts only additions and removals of agent marks, so no tool call can change what the learner drew. The learner can move or clear the tutor's marks. The eraser skips them, and Clear tutor marks removes them all at once.

An agent write announces `board-changed`. An open board fetches the file and merges it by item id with whatever is being drawn, including the undo history, and scrolls to the new marks only when no one has written for a few seconds. A closed board shows a dot on its button. It never opens by itself. A card in the lecture opens the board at the marks. The Mac passes agent marks on to a paired iPad through the companion relay. The merge and label rules are one file, `public/board/board-model.js`, shared by the page, the tablet and the server.

Labels take inline LaTeX with Greek, operators, scripts, fractions, roots and vectors. Environments such as matrices are refused with a message to the model. When to use the board is prompt guidance in `teacher/57-board.md` and `practice/20-board.md`, and saved prompt overrides may supersede it. Still to check with the owner's device and model: how well a live tutor locates a step in real handwriting, and drawing on a scaffold with Pencil.

### Interface

Home is the knowledge graph. The sidebar lists classes by semester, a class opens its lectures, and opening a lecture closes the sidebar. The lecture names its class in the top bar as the way back. Chrome and titles use Helvetica Neue, teaching prose uses Source Sans 3, and code uses JetBrains Mono. Lecture text keeps a 46rem column unless Appearance sets a width; questions may still widen. The board sits beside the lecture above 1000px and covers it below that. One board panel serves the composer, question and problem docks. Attachments are always drawn on white, whatever the theme. No glows: the current plan step has a second outline. Graph domains each get a distinct matte color for their nodes and names; links between domains stay neutral.

### Graph layout

The owner has trypophobia: the earlier graph, thousands of packed dots inside blurred blobs, was hard to look at. The rule since 2026-12-26 is to keep the node structure and avoid clustered dots, rings, holes and blotchy group outlines, at every zoom and with a full graph.

`components/graph-map.ts` places nodes by subject. Each domain and discipline is a plain area on a neutral ground, grouped by position, headings, space and one color per domain. Areas that share reasoning are packed close together. One level leads at a time: discipline nodes from afar, then topic nodes, then every proposition with its name and its arrows, so few nodes are on screen at once. Pointing at a node or area brings its links forward. Clicking an area moves in. The layout is computed in the browser from the taxonomy and never writes the saved positions, so it reflows when a category grows.

Graph display settings › Layout › Radial spreads everything out from one starting node (`components/graph-radial.ts`). Domains, then disciplines, then topics branch outward on straight spokes in every direction, each with a slice sized by what it holds. It has no outline: an eye-shaped one was tried and dropped, because what matters to the owner is the radiating and generous spacing. Shared reasoning between disciplines and topics shows on hover, so the branches stay readable.

Layout › Physics is the live physics view with its region and physics controls, colored by subject.

Layout › Original is the LearnHarness view as it was at the fork. `components/graph-canvas-original.ts` is that renderer copied unchanged, so leave it alone. It groups by session or file, and `components/graph-original.ts` settles its positions the original way and keeps them in the browser, apart from the shared ledger.

Keep the LearnHarness history, NOTICE and AGPL-3.0-only license. Never commit account credentials or study data.
