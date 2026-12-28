# Development Workflow

How a change goes from idea to release, and how work is handed to subagents. Talk to the user in German; UI texts, README, glossary and ADRs are German too.

## From idea to release

Enter at the first step the change needs. A bug starts at **Build** with `diagnosing-bugs`.

| Step | Skill | Done when |
|---|---|---|
| Decide | `grill-with-docs` (user-only) | Every open decision is answered by the user; terms and ADRs are written down |
| Specify | `to-spec` (user-only) | The user has confirmed the spec and the test seam |
| Slice | `to-tickets` (user-only) | The user has approved the tickets and their blocking edges |
| Build | `tdd` | One ticket is implemented and meets **Definition of done** |
| Accept | `code-review` | The main session has verified the ticket itself (see **Acceptance**) |
| Release | none | The user has agreed to this version, and the published assets match the tested build |

`grill-me` runs the same interview as `grill-with-docs` but writes nothing down. After using it, run `domain-modeling` before `to-spec`.

For a user-only skill, name the slash command (`/mattpocock-skills:<skill>`) and let the user type it.

## Definition of done

- Typecheck, all tests and the production build pass (`npm` in PowerShell; vitest has failed to start from Git Bash).
- Behaviour is tested through the public entry of the sync core. Anything only a real device can show is listed under `## Comments` in the ticket as a manual test.
- Docs match the change:
  - new or sharpened term → `GLOSSARY.md`
  - decision that is hard to reverse, surprising and a real trade-off → `docs/adr/`
  - changed user-visible behaviour → `README.md`
  - changed requirement → the spec
- Only criteria with evidence are ticked in the ticket.
- The work is one local commit of deliberately staged files.

## Handing a ticket to a subagent

The main session plans, briefs, accepts and releases. Subagents build. Use them when the user asks for it, on the model the user names (so far Sonnet).

Run one building agent at a time, because they share this working tree. Parallel builders each need their own git worktree. Start a ticket only when all its blockers are accepted.

A subagent starts without this conversation, so the brief carries everything:

1. **Goal**: the ticket path, the absolute project path, and the commit it builds on.
2. **Reading list**: `CLAUDE.md`, this file, `GLOSSARY.md`, the ADRs it touches, the spec, the ticket, the relevant code.
3. **Boundary**: which neighbouring tickets own the functions it must leave out.
4. **Decisions and traps**: what the user decided since the spec, findings from earlier acceptances, data-loss risks to test.
5. **Guardrails**: the section below, by reference.
6. **Report**: what was built, new interfaces, commands with results, open criteria, deviations, uncertainties, commit hash.

New wishes for a running agent go to that agent as a message, together with any files the main session is editing meanwhile.

## Acceptance

A subagent report is a claim. Before the next ticket starts, the main session:

1. runs typecheck, tests and build itself,
2. reads the diff, above all every path that overwrites, deletes or uploads user files,
3. checks each ticket criterion and the docs against **Definition of done**,
4. sends defects back to the same agent, which still has the context.

Accepted: set the ticket to `Status: resolved`. Tickets waiting for a device test stay open with the missing test named.

## Guardrails

- **Publishing** (push, release, new repo, visibility) belongs to the main session, after the user agrees to that specific step. Subagents commit locally.
- **This repo is public.** Code, tests, docs and commit messages use invented names. Real names, e-mail addresses and the user's private repos stay out. Commits keep the repo's configured noreply address.
- **Tokens** are entered by the user in Obsidian only. Tests use fake ones.
- **`.scratch/` is git-ignored on purpose** and exists only on this machine. Keep it out of commits, and back it up before any operation that rewrites history or cleans the working tree.
- **`testrepo/` is a separate git repo** with test data. Change it only for a device test.
- Sync is first tested against the test repo, and against the user's real repo only after the stage 2 device test.
