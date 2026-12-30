# Keating

A personal learning harness: probe current understanding, plan a path, teach one reasoning step at a time, then practice until the ideas come to mind on their own.

Keating is built from [LearnHarness](https://github.com/amosblomqvist/learnharness) by Amos Blomqvist. The learning spine, prompts, session runtime, and knowledge graph come from that project. See [NOTICE](NOTICE) and [UPSTREAM.md](UPSTREAM.md).

## The spine

1. **Probe.** Find the edge of current understanding for the lesson goal. Thinking matters more than the selected answer.
2. **Plan.** Draw the minimal dependency tree from what is already held to the goal.
3. **Teach.** Predict, explain, check. Repair a miss before building on it.
4. **Practice.** Pose recall demands from inactive cues. Hint only as much as needed.
5. **Graph.** Extract propositions and reasoning chains as shared context. The graph records coverage, not mastery.

## Run locally

Use the lockfile.

```sh
npm ci
npm run plugins:setup
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000).

No model key is required to open the UI. Teaching and practice need configured Strong, Cheap, and Vision model slots under Settings.

Desktop development:

```sh
npm run desktop:dev
```

## Data and license

Local development stores sessions, graph records, and settings in `data/`. API keys live in `auth.json`. Both stay on this machine. Model calls still go to the providers you configure.

Keating is free software under the [GNU Affero General Public License v3.0](LICENSE). If you modify it and run it as a network service, AGPL requires you to offer the corresponding source.

## Checks

```sh
npm test
npm run typecheck
npm run lint
```
