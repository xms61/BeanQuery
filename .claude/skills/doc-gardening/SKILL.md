---
name: doc-gardening
description: Bring the docs and agent instructions back in line with the code - re-verify stale docs, fix drift, file debt, close finished plans. Use before a release, after a large change, or when asked to garden the docs.
---

# Doc gardening

The doc rules are in [docs/KNOWLEDGE_BASE.md](../../../docs/KNOWLEDGE_BASE.md); this is the procedure.

1. Run `pnpm check:docs`. Its warnings are the first work: re-verify each stale doc, and fill or remove each template placeholder. It calls a doc stale only when its status is `verified`, so also list every doc by age and start with the oldest: `git grep -h -o "^last-verified: 20.*" -- "*.md" | sort | uniq -c` for the dates, `git grep -l "^last-verified: <date>"` for the files.
2. For each doc in the AGENTS.md map, and for `prompts/`, REVIEW.md and `.claude/agents/`, which the map or the doc check leaves out, compare what it claims (commands, paths, names, rules, the code map in ARCHITECTURE.md) with the code.
   - The doc is wrong and the code is right: fix the doc and set `last-verified` to today's UTC date.
   - The code looks wrong: add a row to the [tech-debt tracker](../../../docs/exec-plans/tech-debt-tracker.md). A gardening pass doesn't change behavior.
   - The doc can't be fixed now: set its status to `stub` so nobody relies on it.
3. Check that the instructions still earn their place. AGENTS.md stays under 100 lines. Remove rules that no longer prevent a real mistake, workarounds for an older model's limits, and skills or hooks nobody uses.
4. Run the [drive-app](../drive-app/SKILL.md) skill over every feature in its map. A recipe that no longer matches the app while the app works is drift: fix the feature file. An app that no longer does what the map says is a bug: report it, don't rewrite the map around it.
5. Move finished exec plans to `docs/exec-plans/completed/`, and delete tech-debt rows that are paid off.
6. Run `pnpm verify`. Open one PR per area, titled `docs(<area>): <summary>`.
