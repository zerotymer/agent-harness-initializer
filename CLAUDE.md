# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository state

`agent-harness-initializer` is a TypeScript/Ink TUI, run with `npx <release tarball URL>` (`RUN_COMMAND` in `src/version.ts`), that sets up an agent harness in a target project. The product requirements live in `references/SPEC.md` (with `BUNDLE_SPEC.md` and `BACKLOG.md`); implementation is split into the instructions under `instructions/`. Tech decisions are in SPEC §10: Node `>=24.15`, Ink 8 + React 19, TypeScript 6.0 strict ESM (typescript-eslint does not support TS `>=6.1` yet), Vitest, ESLint, Prettier.

## Commands

- `npm run build`: compile `src/` to `dist/` (`tsconfig.build.json`). `dist/cli.js` is the `bin` entry.
- `npm run typecheck`, `npm run lint`, `npm run format` / `npm run format:check`.
- `npm test`: Vitest. Its global setup builds first, because `test/cli.test.ts` runs `dist/cli.js`. Single file: `npx vitest run test/cli.test.ts`; single test: add `-t "<name>"`.
- CI (`.github/workflows/ci.yml`) runs on every push: tests on Linux, macOS and Windows, static checks, and the packed CLI through `npx`. In tests, make fake commands with `test/fake-command.ts` so they also start on Windows.
- Releases: pushing a `v*` tag creates a GitHub release with the package through `.github/workflows/release.yml`; it is not on npm. Steps in `references/RELEASING.md`.
- Try the packaged CLI: `npm pack`, then in an empty directory `npx --yes --package <path>/agent-harness-initializer-<version>.tgz agent-harness-initializer`. It needs a real TTY; without one it prints guidance, exits 1 and writes nothing.

## Architecture

Modules in `src/` follow SPEC §10's separation, and only `apply` may write project files:

- `collect/`: gather settings (agent selection and detection, preset, paths, DB, skills, hooks). Reads only.
- `plan/`: turn settings into planned items (create, append, update, skip, conflict). Reads only.
- `apply/`: execute a reviewed plan, including managed blocks and backups under `.harness/`.
- `external/`: agent install, `npx skills` and hook registration through agent adapters, with argument arrays, never shell strings.
- `app/`: Ink screens. `cli.tsx` refuses to render without a TTY (`terminal.ts`) and relies on Ink to restore the terminal on exit.

Presets (BUNDLE_SPEC) are loaded in `collect/preset/` (JSON Schema via ajv, git fetch without running repository code) and turned into specs by `plan/preset.ts`. `examples/presets-team-a` and `presets-team-b` are two example preset repositories that the tests use as local sources and as git remotes. The default presets (`basic`, `research`; instruction 0017) are this repository's own `harness-registry.json` and `presets/`, shipped in the package and read from `BUNDLED_PRESETS_DIR`. Do not use `{{paths.*}}` of optional paths there: turning the path off would block the plan. The hook script is kept in both presets and must stay identical.

Skills are installed by `external/skills.ts` through `npx skills`, pinned to the version whose contract was checked (`SKILLS_CLI`, SPEC §13). Installed skills are appended to `.harness/history.jsonl` by `apply/history.ts`.

Hook adapters (Claude, Codex, Antigravity; Pi has none) live in `external/hooks.ts`; `plan/hooks.ts` turns selected hooks into a runner, scripts and `json-merge` registrations, and registered hooks are appended to the same history.

Hooks can be changed after the first setup (instruction 0019): `h` on the state screen opens `app/screens/hooks.tsx`. `collect/hook-state.ts` finds the tool's hooks through `harness.lock.json` and reads from the agent's config file whether each is on; `plan/hook-changes.ts` plans turning on, turning off (registration only) and deleting, and edits only the hook lines of the guidance blocks. Installed scripts are never updated. The plan goes through the same review, stored plan and retry, with `purpose: 'hooks'`.

Skills can be changed too (instruction 0020): `s` opens `app/screens/skills.tsx`. `collect/skill-state.ts` compares the lock's `skills` with the skill folders and the CLI's `skills-lock.json`; `plan/skill-changes.ts` plans the settings and guidance lines and leaves skill files to `npx skills`. The CLI's `remove` exits 0 on failure and clears every agent folder, so removal is per skill, backed up first and verified on disk afterwards, and refused when a folder of an agent outside the harness has the name (`otherSkillPaths`). A same-named skill from elsewhere is never overwritten or removed (`traceSkill`, `isForeign`). Purpose `skills`, external kind `skill-removal`. Both managers share `plan/settings-edit.ts`.

Permission rules (instruction 0013) use one common model (`external/permissions.ts`: rules, provisional built-in bundles, Claude and Codex adapters); `plan/permissions.ts` resolves bundles, preset sets and user rules into a Claude `json-merge` and a Codex rules file.

Reruns (instruction 0011) read the state every time: `collect/project-state.ts` tells fresh, interrupted (unfinished `.harness/plan.json`), initialized (read-only verification against the lock's `files`, `generated` and `blocks`) and broken apart. `plan/stored-plan.ts` is the saved plan; `apply/session.ts` applies it, records each outcome as soon as the item finishes and retries only unfinished items. A write that a killed run did not record is recognized by its content (`settleApplied`). `test/interrupt.test.tsx` (instruction 0014) covers every stopping point, killing the real `dist/cli.js`.

The TUI flow (instruction 0012) lives in `app/`. `App.tsx` is the step machine (state screens, agents and install, source and preset, paths and DB, skills, hooks, permissions, review, apply, result), and each screen is in `app/screens/`. `app/initialize.ts` turns the choices into specs, previews, skill requests and history lines without React. Side effects go through `app/services.ts`, so `test/app.test.tsx` drives the whole flow with ink-testing-library using fake agent detection and a fake `npx`. Ctrl+C is handled by the app (`exitOnCtrlC: false`): before applying it cancels, and while applying it stops before the next item. SIGTERM and SIGHUP reach the same path through the `shutdown` signal from `cli.tsx`. A string the app exits with, such as the manual install command, is printed after the TUI is gone.


- The workflow was scaffolded once by agent-harness-tui, which has since been removed. Nothing regenerates or checks these files any more: this document, `CLAUDE_ko.md`, `.gitignore` and the `instructions/agent-db.*` scripts are all edited by hand.
- `CLAUDE.md` and `CLAUDE_ko.md` are an English/Korean pair: when you change one, make the same change in the other.
- `instructions/agent-db.sh` and `agent-db.ps1` do the same thing for bash and PowerShell; keep them in step. Every command first runs `reconcile`, which rebuilds completion status in `agent.db` from `completed.log`; use `instruction-complete <uuid> <summary>` to append a log line rather than writing it by hand, and `timestamp` for the log's datetime format.
- `paseo.json` is an empty Paseo workspace config (`{}`).

## Paths

- `instructions/`: active work instructions.
- `instructions/.completed/<UUID>.md`: completed instructions.
- `instructions/completed.log`: completion log, append-only.
- `references/`: reference documents.
- `.skills/<id>/`: canonical skill packages. Read `SKILL.md` there when its topic comes up; listing a path here does not make an agent discover it automatically.
- `.output/`: generated output. One-way: never read it back as input. Not tracked by Git.
- `instructions/agent.db`: backlog (`backlog` table) and instruction status (`instructions` table), not tracked by Git. Manage it with `bash instructions/agent-db.sh <command>` or `pwsh -File instructions/agent-db.ps1 <command>` (run without arguments for the command list; needs the `sqlite3` CLI). `instructions/completed.log` stays the source of truth for completed instructions: the scripts only append to it and sync the database from it. Set `AGENT_DB_ACTOR` to record who made a change. Do not change the schema.

## Instructions

- One instruction per file: `instructions/NNNN_short-name.md`, where `NNNN` is a 4-digit sequence starting at `0001`.
- Instructions are Markdown written in Korean only and are never translated. English/Korean pairs apply only to references, skills and guidance documents.
- The header holds a fixed UUID and a status (`TODO`, `IN_PROGRESS`, `DONE`):

  ```markdown
  # 0001 — <title>

  > UUID: <uuid>
  > Status: TODO
  ```

- UUIDs must be unique across independent working copies. `NNNN` and the log's line order are local order only, not a global number or timeline across branches.
- An instruction is complete only when the user explicitly says so; an agent's reply or the end of a session never counts. On completion set `DONE`, move the file to `instructions/.completed/<UUID>.md`, and append one line to `instructions/completed.log`.
- Log line format: `UUID | summary | datetime with offset`, e.g. `2026-11-16 14:00:00 +0900`.
- Never truncate, rewrite, reorder or renumber the log. On a merge conflict, show it to the user instead of silently dropping history.

## Git

- Track `instructions/` (with `instructions/.completed/` and `instructions/completed.log`), `references/`, `.skills/` and the root guidance files.
- Ignore `.output/`, `.claude/skills/` and `instructions/agent.db`, `instructions/agent.db-wal`, `instructions/agent.db-shm`, `instructions/agent.db-journal`. Never put credentials in tracked files.

## Skills

- Claude Code discovers skills in `.claude/skills/<id>/`. Edit the canonical copy in `.skills/<id>/`, then copy it to `.claude/skills/<id>/` yourself: nothing syncs them automatically any more. The copies are not tracked by Git.
- None selected yet.

This guidance states policy. It does not enforce file system or command permissions by itself.
