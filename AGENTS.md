# Keating

Personal learning harness built from LearnHarness. Keep the spine intact unless the owner asks to change it.

## Spine

- Probe current understanding and pin down the goal.
- Plan the minimal dependency tree.
- Teach one reasoning step at a time: predict, explain, check, repair.
- Practice retrieval from inactive cues, with minimal hints.
- Store propositions and reasoning chains as coverage context. Do not treat graph presence as mastery.
- Treat learner thinking as the primary evidence of understanding.

## Where to look

- Teaching theory: `docs/teaching-methodology.md`
- Runtime: `docs/architecture.md`
- Prompts: `src/agent/prompts/`
- Agents: `src/agent/teacher-agent.ts`
- Graph: `src/core/graph.ts`, `src/store/`
- Owner direction and deferred work: `docs/direction.md`

## License

This tree is AGPL-3.0-only because it is derived from LearnHarness. Keep LICENSE and NOTICE with the source.

## Next.js

This project uses a current Next.js with breaking changes from older versions. Read `node_modules/next/dist/docs/` before changing framework code.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
