# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository state

`agent-harness-initializer` (README: "agent harness initializer") currently contains no application code, build system or tests: only the instruction/backlog workflow below. There are no build, lint or test commands yet; add them here once a toolchain exists.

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
