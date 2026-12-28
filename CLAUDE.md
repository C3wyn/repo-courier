## Development

Read `docs/agents/development.md` before planning, building, reviewing or releasing a change, and before briefing a subagent. It holds the skill for each step, the subagent brief, acceptance and the guardrails.

A ticket is done only when the docs match it: new terms in `GLOSSARY.md`, hard-to-reverse decisions in `docs/adr/`, changed behaviour in `README.md`.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default roles, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
