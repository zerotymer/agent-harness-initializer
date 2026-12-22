import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_FILE } from '../src/apply/history.js';
import {
  UnconfirmedExternalError,
  resolveExternal,
  runSession,
  startSession,
  writeStoredPlan,
} from '../src/apply/session.js';
import { type LoadedPreset, loadPreset, readRegistry } from '../src/collect/preset/repository.js';
import { readProjectState } from '../src/collect/project-state.js';
import type { Platform } from '../src/external/process.js';
import { guidanceSpecs } from '../src/plan/guidance.js';
import { hookRegistrationId } from '../src/plan/hooks.js';
import { type ChangeSpec, planChanges } from '../src/plan/plan.js';
import {
  type PresetChoice,
  presetDefaults,
  presetSpecs,
  settingsSpecs,
} from '../src/plan/preset.js';
import { PLAN_FILE, type StoredPlan, parseStoredPlan } from '../src/plan/stored-plan.js';
import { structureSpecs } from '../src/plan/structure.js';
import { fakeCommand, platformWith } from './fake-command.js';

const TEAM_A = join(import.meta.dirname, '../examples/presets-team-a');

let dir: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ahi-rerun-'));
  root = join(dir, '재실행 project');
  await mkdir(root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function loadBasic(): Promise<LoadedPreset> {
  const entry = (await readRegistry(TEAM_A)).find((item) => item.id === 'basic');
  if (entry === undefined) throw new Error('no basic preset');
  return loadPreset(TEAM_A, entry);
}

/** All specs of a full initialization, as the TUI will build them. */
async function fullSpecs(): Promise<{ specs: ChangeSpec[]; choice: PresetChoice }> {
  const preset = await loadBasic();
  const defaults = presetDefaults(preset);
  const choice: PresetChoice = {
    preset,
    ...defaults,
    agents: ['claude', 'codex'],
    permissions: { bundles: ['no-destructive'], sets: [], custom: [] },
  };
  const specs = [
    ...(await structureSpecs(root, choice.selection, { database: choice.database })),
    ...guidanceSpecs({
      selection: choice.selection,
      database: choice.database,
      agents: choice.agents,
    }),
    ...presetSpecs(choice),
  ];
  return { specs: [...specs, ...settingsSpecs(choice, { type: 'local' }, specs)], choice };
}

/** Every file under the project with its hash, to prove a rerun changes nothing. */
async function snapshot(base = root): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const data = await readFile(path);
        const mtime = (await stat(path)).mtimeMs;
        result[relative(base, path).split(sep).join('/')] =
          `${createHash('sha256').update(data).digest('hex')}@${String(mtime)}`;
      }
    }
  };
  await walk(base);
  return result;
}

async function initialize(): Promise<StoredPlan> {
  const { specs } = await fullSpecs();
  const plan = await planChanges(root, specs);
  const stored = await startSession(plan, { applyId: 'first' });
  const { complete, stored: after } = await runSession(root, stored);
  expect(complete).toBe(true);
  return after;
}

describe('project state', () => {
  it('is fresh before anything was applied', async () => {
    expect(await readProjectState(root)).toEqual({ kind: 'fresh' });
  });

  it('is initialized after a complete run and verifies clean (SPEC §11-5)', async () => {
    await initialize();
    const state = await readProjectState(root);
    expect(state.kind).toBe('initialized');
    if (state.kind !== 'initialized') return;
    expect(state.localState).toBe(true);
    expect(state.verification.lock).toBe('present');
    expect(state.verification.conflicts).toBe(0);
    expect(state.verification.database).toBe('present');
    // Preset files, tool-owned files and managed blocks are all covered.
    const files = state.verification.files.map((file) => file.path);
    expect(files).toContain('.scripts/task-helper.mjs');
    expect(files).toContain('.codex/rules/agent-harness-initializer.rules');
    const blocks = state.verification.blocks.map((block) => `${block.path}#${block.id}`);
    expect(blocks).toContain('CLAUDE.md#claude-md-common');
    expect(blocks.some((block) => block.startsWith('instructions/README.md#'))).toBe(true);
    expect(blocks.some((block) => block.startsWith('.gitignore#'))).toBe(true);
  });

  it('changes nothing on disk when reading an initialized project', async () => {
    await initialize();
    const before = await snapshot();
    await readProjectState(root);
    await readProjectState(root);
    expect(await snapshot()).toEqual(before);
  });

  it('reports edited files and blocks as conflicts without repairing them', async () => {
    await initialize();
    await writeFile(join(root, '.scripts/task-helper.mjs'), '// edited\n');
    const claude = await readFile(join(root, 'CLAUDE.md'), 'utf8');
    await writeFile(
      join(root, 'CLAUDE.md'),
      claude.replace(
        '<!-- END agent-harness-initializer:guidance -->',
        '추가\n<!-- END agent-harness-initializer:guidance -->',
      ),
    );
    await rm(join(root, '.codex/rules/agent-harness-initializer.rules'));
    const before = await snapshot();
    const state = await readProjectState(root);
    if (state.kind !== 'initialized') throw new Error(state.kind);
    const status = (path: string) =>
      [...state.verification.files, ...state.verification.blocks]
        .filter((item) => item.path === path)
        .map((item) => item.status);
    expect(status('.scripts/task-helper.mjs')).toEqual(['modified']);
    expect(status('.codex/rules/agent-harness-initializer.rules')).toEqual(['missing']);
    expect(status('CLAUDE.md')).toContain('modified');
    expect(state.verification.conflicts).toBe(3);
    expect(await snapshot()).toEqual(before);
  });

  it('treats a clone without .harness/ as initialized and read-only', async () => {
    await initialize();
    await rm(join(root, '.harness'), { recursive: true });
    await rm(join(root, 'instructions/agents.db'));
    const before = await snapshot();
    const state = await readProjectState(root);
    expect(state).toMatchObject({
      kind: 'initialized',
      localState: false,
      verification: { conflicts: 0, database: 'absent' },
    });
    expect(await snapshot()).toEqual(before);
  });

  it('reports damaged settings or plan files instead of guessing', async () => {
    await writeFile(join(root, 'harness.json'), '{ nope');
    expect(await readProjectState(root)).toMatchObject({ kind: 'broken', file: 'harness.json' });
    await mkdir(join(root, '.harness'));
    await writeFile(join(root, PLAN_FILE), '[]');
    expect(await readProjectState(root)).toMatchObject({ kind: 'broken', file: PLAN_FILE });
  });
});

describe('retry from the stored plan (SPEC §11-9)', () => {
  // Windows has no directory modes to make a write fail; interrupt.test.tsx (3) covers it there.
  it.skipIf(process.platform === 'win32')(
    'stops at a failure, then retries only the unfinished items',
    async () => {
      const { specs } = await fullSpecs();
      const plan = await planChanges(root, specs);
      const stored = await startSession(plan, { applyId: 'first' });

      // Make one write fail midway: a read-only directory under the project.
      await mkdir(join(root, '.codex/rules'), { recursive: true });
      await chmod(join(root, '.codex/rules'), 0o500);
      const first = await runSession(root, stored);
      expect(first.complete).toBe(false);
      const failed = first.stored.items.filter((item) => item.outcome === 'failed');
      expect(failed).toHaveLength(1);
      const doneFirst = first.stored.items
        .filter((item) => item.outcome === 'done')
        .map((i) => i.id);
      expect(doneFirst.length).toBeGreaterThan(0);

      const state = await readProjectState(root);
      expect(state.kind).toBe('interrupted');
      if (state.kind !== 'interrupted') return;
      expect(state.check.retry.every((item) => item.ready)).toBe(true);
      expect(state.check.changedSinceDone).toEqual([]);

      // Done items are not run again: their files keep their mtime.
      const doneFiles = first.stored.items
        .filter((item) => item.outcome === 'done' && item.kind === 'file')
        .map((item) => item.path);
      const before = await snapshot();
      await chmod(join(root, '.codex/rules'), 0o700);
      const retried: string[] = [];
      const second = await runSession(root, state.plan, {
        onItem: (result) => retried.push(result.id),
      });
      expect(second.complete).toBe(true);
      expect(retried.some((id) => doneFirst.includes(id))).toBe(false);
      const after = await snapshot();
      for (const path of doneFiles) expect(after[path], path).toBe(before[path]);

      expect((await readProjectState(root)).kind).toBe('initialized');
    },
  );

  it('keeps an unfinished item when its file changed after the plan, and shows why', async () => {
    const { specs } = await fullSpecs();
    const plan = await planChanges(root, specs);
    const stored = await startSession(plan, { applyId: 'first' });
    const controller = new AbortController();
    let count = 0;
    const first = await runSession(root, stored, {
      signal: controller.signal,
      onItem: () => {
        count += 1;
        if (count === 3) controller.abort();
      },
    });
    expect(first.complete).toBe(false);
    // The user creates a file the plan was going to create.
    await writeFile(join(root, 'harness.json'), '{"mine": true}\n');
    const state = await readProjectState(root);
    if (state.kind !== 'interrupted') throw new Error(state.kind);
    expect(state.check.retry.find((item) => item.path === 'harness.json')?.ready).toBe(false);
    const second = await runSession(root, state.plan);
    expect(second.complete).toBe(false);
    expect(second.stored.items.find((item) => item.path === 'harness.json')?.error).toMatch(
      /바뀌었습니다/,
    );
    expect(await readFile(join(root, 'harness.json'), 'utf8')).toBe('{"mine": true}\n');
  });

  it('records history when a retried hook registration finishes', async () => {
    const { specs } = await fullSpecs();
    const plan = await planChanges(root, specs);
    const id = hookRegistrationId('example');
    const stored = await startSession(
      {
        ...plan,
        changes: [
          ...plan.changes,
          {
            spec: { kind: 'file', id, path: 'extra.txt', content: 'x' },
            path: 'extra.txt',
            action: 'create',
            baseline: null,
            next: 'x',
            overwritable: false,
          },
        ],
      },
      { applyId: 'first', history: new Map([[id, { kind: 'hook', id: 'example' }]]) },
    );
    await runSession(root, stored);
    const lines = (await readFile(join(root, HISTORY_FILE), 'utf8')).trim().split('\n');
    expect(lines.map((line) => JSON.parse(line) as { id: string })).toContainEqual(
      expect.objectContaining({ kind: 'hook', id: 'example' }),
    );
  });
});

describe('external installs in the stored plan', () => {
  let platform: Platform;
  beforeEach(async () => {
    const bin = join(dir, 'bin');
    await mkdir(bin);
    // A stand-in npx: "fail/repo" fails, anything else installs its --skill names.
    await fakeCommand(
      bin,
      'npx',
      `
const args = process.argv.slice(2);
const names = args.flatMap((a, i) => (a === '--skill' ? [args[i + 1]] : []));
if (args[3] === 'fail/repo') { console.error('boom'); process.exit(1); }
console.log(JSON.stringify(names.map((name) => ({ name, status: 'installed', agents: ['Claude Code'] }))));
`,
    );
    platform = platformWith(bin);
  });

  const request = (id: string, source: string) => ({
    id,
    source,
    names: ['one'],
    agents: ['claude' as const],
    scope: 'project' as const,
  });

  it('runs skills after local items and retries only the failed one', async () => {
    const plan = await planChanges(root, [{ kind: 'directory', id: 'd', path: 'd' }]);
    const stored = await startSession(plan, {
      applyId: 'first',
      skills: [request('ok', 'ok/repo'), request('bad', 'fail/repo')],
    });
    const first = await runSession(root, stored, { skills: { platform } });
    expect(first.complete).toBe(false);
    expect(first.stored.external.map((item) => item.status)).toEqual(['installed', 'failed']);
    expect((await readProjectState(root)).kind).toBe('interrupted');

    const ran: string[] = [];
    const retry = await runSession(root, first.stored, {
      skills: { platform },
      onExternal: (item) => ran.push(item.id),
    });
    expect(ran).toEqual(['bad']);
    expect(retry.complete).toBe(false);
    // The user gives it up explicitly; the plan is then complete.
    const given = resolveExternal(retry.stored, 'bad', 'skip');
    await writeStoredPlan(root, given);
    expect(await readProjectState(root)).toEqual({ kind: 'fresh' });
  });

  it('asks before retrying an install whose result is unknown', async () => {
    const plan = await planChanges(root, []);
    const stored = await startSession(plan, {
      applyId: 'first',
      skills: [request('ok', 'ok/repo')],
    });
    // The process died while the install was running.
    const dying: StoredPlan = {
      ...stored,
      external: stored.external.map((item) => ({ ...item, status: 'running' })),
    };
    await writeStoredPlan(root, dying);
    const state = await readProjectState(root);
    if (state.kind !== 'interrupted') throw new Error(state.kind);
    expect(state.check.unknownExternal).toEqual(['ok']);
    await expect(runSession(root, state.plan, { skills: { platform } })).rejects.toThrow(
      UnconfirmedExternalError,
    );
    const confirmed = resolveExternal(state.plan, 'ok', 'installed');
    const result = await runSession(root, confirmed, { skills: { platform } });
    expect(result.complete).toBe(true);
  });

  it('saves the plan as JSON that parses back', async () => {
    const plan = await planChanges(root, [{ kind: 'file', id: 'f', path: 'a.txt', content: 'a' }]);
    await startSession(plan, { applyId: 'first', skills: [request('ok', 'ok/repo')] });
    const parsed = parseStoredPlan(await readFile(join(root, PLAN_FILE), 'utf8'));
    expect(parsed).toMatchObject({ applyId: 'first', items: [{ id: 'f', outcome: 'pending' }] });
  });
});
