# Review guidelines

For AI reviewers (the Claude Code `reviewer` subagent) and for people. Keep it short: a long review brief dilutes the rules that matter.

## What to review
What the request names. With nothing named, the current change:
- `git fetch origin`, then `git diff --merge-base origin/main` shows everything since the branch left GitHub's main: committed, staged and unstaged. Use `origin/main`, because a local `main` is often behind and then fills the diff with work that is already merged.
- `git status --short` lists new files as `??`. No diff shows them, so read each one.

For an area or the whole repo there is no diff: read the source files of that part in full, with their tests, and end with the files you did not read, so gaps are visible.

## Report
- Only issues that matter: bugs, security problems, data loss, behavior the change claims but doesn't deliver, and new behavior without a test. Label each **P0** (must fix before merge) or **P1** (should fix before merge).
- Each finding gives the file and line, the situation in which it goes wrong, and a suggested fix. Follow the code path to the end before reporting it, and say whether you reproduced it or only read it. Scripts that reproduce one go in the system's temp folder, not the repo.
- At most three P2 nits, and only when they hurt readability. If the change is sound, say so in one line instead of looking for something to report.

## Skip
- Anything CI enforces: formatting, lint, doc structure, tracked-file rules.
- Generated files, lockfiles and `docs/scratch/`.
- Style preferences that [docs/CODE_STYLE.md](docs/CODE_STYLE.md) doesn't state.

## Always check
- Tests: new behavior has a test that fails without the change, and no test or check was weakened, skipped or deleted to get green.
- Secrets and machine details: none in code, logs, docs or fixtures ([docs/SECURITY.md](docs/SECURITY.md)).
- Docs: changed behavior is reflected in the doc the [AGENTS.md](AGENTS.md) map points to.
- Agent and CI config: changes to `.github/workflows/`, `.claude/`, `.githooks/` or `scripts/agent-hooks/` are flagged for a human reviewer, and must never let untrusted text (issues, PR descriptions, comments) reach an agent that holds secrets.

## Re-reviews
Report only new findings and whether earlier ones were fixed. Don't repeat resolved points.
