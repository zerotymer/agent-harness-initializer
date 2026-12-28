import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App.js';
import { buildInitialization } from '../src/app/initialize.js';
import type { Services } from '../src/app/services.js';
import { HISTORY_FILE } from '../src/apply/history.js';
import { runSession, startSession, writeStoredPlan } from '../src/apply/session.js';
import { type HookState, readHookState } from '../src/collect/hook-state.js';
import { type LoadedPreset, loadPreset, readRegistry } from '../src/collect/preset/repository.js';
import { readProjectState } from '../src/collect/project-state.js';
import type { AgentId } from '../src/external/agents.js';
import { HOOK_ADAPTERS, scriptInUse } from '../src/external/hooks.js';
import { type HookTarget, hookChanges } from '../src/plan/hook-changes.js';
import { planChanges, resolveConflict } from '../src/plan/plan.js';
import { type RecordedSource, presetDefaults } from '../src/plan/preset.js';
import { PLAN_FILE, parseStoredPlan } from '../src/plan/stored-plan.js';
import { BUNDLED_PRESETS_DIR } from '../src/version.js';

/** B-003 (instruction 0019): hooks after the first setup. */

vi.setConfig({ testTimeout: 30_000 });

const RUN = 'hooks/agent-harness-initializer';
const AGENTS: readonly AgentId[] = ['claude', 'antigravity', 'codex'];

let dir: string;
let root: string;
let repo: string;

const hook = (id: string, agent: string, event: string) => ({
  id,
  agent,
  event,
  source: 'hooks/say.mjs',
  selected: false,
});

const HOOKS = [
  hook('one-claude', 'claude', 'SessionStart'),
  hook('two-claude', 'claude', 'SessionStart'),
  hook('one-codex', 'codex', 'Stop'),
  hook('one-agy', 'antigravity', 'PreToolUse'),
];

async function writeRepo(hooks: readonly object[] = HOOKS, code = "console.log('hi');\n") {
  await mkdir(join(repo, 'p', 'hooks'), { recursive: true });
  await writeFile(
    join(repo, 'harness-registry.json'),
    JSON.stringify({
      schemaVersion: 1,
      presets: [{ id: 'p', name: 'P', description: 'd', manifest: 'p/harness-preset.json' }],
    }),
  );
  await writeFile(
    join(repo, 'p', 'harness-preset.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'p',
      version: '1.0.0',
      name: 'P',
      description: 'd',
      license: 'MIT',
      agents: [...AGENTS],
      defaults: { paths: { instructions: '작업 지시' }, database: false },
      skills: [],
      hooks,
      files: [],
      guidance: [],
      referenceLinks: [],
    }),
  );
  await writeFile(join(repo, 'p', 'hooks', 'say.mjs'), code);
}

async function load(from = repo, id = 'p'): Promise<LoadedPreset> {
  const entry = (await readRegistry(from)).find((item) => item.id === id);
  if (entry === undefined) throw new Error('no preset');
  return loadPreset(from, entry);
}

async function initialize(
  hooks: readonly string[],
  options: { preset?: LoadedPreset; source?: RecordedSource; agents?: readonly AgentId[] } = {},
): Promise<void> {
  const preset = options.preset ?? (await load());
  const build = await buildInitialization(root, {
    preset,
    source: options.source ?? { type: 'local' },
    ...presetDefaults(preset),
    agents: options.agents ?? AGENTS,
    hooks,
    skills: [],
  });
  const plan = await planChanges(root, build.specs);
  const stored = await startSession(plan, { applyId: 'first', history: build.history });
  expect((await runSession(root, stored)).complete).toBe(true);
}

const read = (path: string) => readFile(join(root, path), 'utf8');
const json = async (path: string) => JSON.parse(await read(path)) as Record<string, unknown>;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(join(root, path));
    return true;
  } catch {
    return false;
  }
}

async function hookState(): Promise<HookState> {
  const state = await readHookState(root, await json('harness.json'));
  if ('error' in state) throw new Error(state.error);
  return state;
}

const current = async () =>
  Object.fromEntries((await hookState()).hooks.map((item) => [item.id, item.registered]));

async function plan(targets: Readonly<Record<string, HookTarget>>, preset?: LoadedPreset) {
  const changes = await hookChanges(
    root,
    await hookState(),
    preset,
    new Map(Object.entries(targets)),
  );
  return { changes, plan: await planChanges(root, changes.specs) };
}

async function change(
  targets: Readonly<Record<string, HookTarget>>,
  preset?: LoadedPreset,
): Promise<void> {
  const built = await plan(targets, preset);
  const stored = await startSession(built.plan, {
    applyId: 'second',
    history: built.changes.history,
    purpose: 'hooks',
  });
  expect((await runSession(root, stored)).complete).toBe(true);
}

async function conflicts(): Promise<number> {
  const state = await readProjectState(root);
  if (state.kind !== 'initialized') throw new Error(state.kind);
  return state.verification.conflicts;
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ahi-hook-changes-')));
  root = join(dir, '내 프로젝트 dir');
  repo = join(dir, 'repo');
  await mkdir(root);
  await mkdir(repo);
  await writeRepo();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('unregister', () => {
  it.each(AGENTS)('undoes register and keeps everything else (%s)', (agent) => {
    const adapter = HOOK_ADAPTERS[agent];
    if (adapter === undefined) throw new Error('no adapter');
    for (const event of adapter.events) {
      for (const before of [
        {},
        { other: 1, hooks: { Stop: [{ hooks: [{ command: 'mine' }] }] } },
      ]) {
        const first = adapter.register(before, event, 'a');
        if (!first.ok) throw new Error(first.reason);
        const second = adapter.register(first.value, event, 'b');
        if (!second.ok) throw new Error(second.reason);
        expect(adapter.unregister(second.value, 'b')).toEqual({
          ok: true,
          value: first.value,
          changed: true,
        });
        expect(adapter.unregister(first.value, 'a')).toMatchObject({ value: before });
        expect(adapter.unregister(before, 'a')).toMatchObject({ changed: false });
      }
    }
  });

  it('keeps a user handler that shares the group or the hook name', () => {
    const claude = HOOK_ADAPTERS.claude;
    const agy = HOOK_ADAPTERS.antigravity;
    if (claude === undefined || agy === undefined) throw new Error('no adapter');
    const mine = { type: 'command', command: 'mine' };
    const own = claude.register({}, 'Stop', 'a');
    if (!own.ok) throw new Error(own.reason);
    const config = structuredClone(own.value) as {
      hooks: { Stop: { matcher?: string; hooks: object[] }[] };
    };
    config.hooks.Stop[0]?.hooks.push(mine);
    expect(claude.unregister(config, 'a')).toMatchObject({
      value: { hooks: { Stop: [{ hooks: [mine] }] } },
    });
    const name = 'agent-harness-initializer-a';
    const named = {
      [name]: { Stop: [{ type: 'command', command: agy.command('a') }], PreInvocation: [mine] },
    };
    expect(agy.unregister(named, 'a')).toMatchObject({
      value: { [name]: { PreInvocation: [mine] } },
    });
    expect(claude.unregister({ hooks: [] }, 'a').ok).toBe(false);
  });

  it('sees a script another command still uses, also by a similar ID', () => {
    const codex = HOOK_ADAPTERS.codex;
    if (codex === undefined) throw new Error('no adapter');
    const uses = (command: string) =>
      scriptInUse({ hooks: { Stop: [{ hooks: [{ command }] }] } }, codex, 'a');
    expect(uses(`node .codex/${RUN}/run.mjs a && echo`)).toBe(true);
    expect(uses(`node .codex/${RUN}/a.mjs`)).toBe(true);
    expect(uses(`node .codex/${RUN}/run.mjs a-b`)).toBe(false);
  });
});

describe('hook changes', () => {
  it('adds hooks for every agent, runs them, and removing restores the project', async () => {
    await mkdir(join(root, '.claude'));
    const mine = {
      model: 'x',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] },
    };
    await writeFile(join(root, '.claude/settings.json'), `${JSON.stringify(mine, null, 2)}\n`);
    await initialize([]);
    const files = ['CLAUDE.md', 'AGENTS.md', 'harness.json', 'harness.lock.json'];
    const before = await Promise.all(files.map(read));

    await change(
      { 'one-claude': 'on', 'two-claude': 'on', 'one-codex': 'on', 'one-agy': 'on' },
      await load(),
    );
    expect(await current()).toEqual({
      'one-claude': true,
      'two-claude': true,
      'one-codex': true,
      'one-agy': true,
    });
    expect(await conflicts()).toBe(0);
    expect((await json('harness.json')).hooks).toHaveLength(4);
    expect(await read('CLAUDE.md')).toContain('## 설치한 hooks\n\n- one-claude (SessionStart)');
    const ran = spawnSync(process.execPath, [join(root, '.claude', RUN, 'run.mjs'), 'one-claude']);
    expect(ran.stdout.toString()).toBe('hi\n');

    await change({
      'one-claude': 'delete',
      'two-claude': 'delete',
      'one-codex': 'delete',
      'one-agy': 'delete',
    });
    expect((await hookState()).hooks).toEqual([]);
    for (const agent of ['.claude', '.codex', '.agents']) {
      expect(await exists(`${agent}/${RUN}/run.mjs`)).toBe(false);
    }
    expect(await json('.claude/settings.json')).toEqual(mine);
    expect(await Promise.all(files.map(read))).toEqual(before);
    expect(await conflicts()).toBe(0);
  });

  it('removes one hook without the preset and keeps the other one and the runner', async () => {
    await initialize(['one-claude', 'two-claude', 'one-codex']);
    await rm(repo, { recursive: true });
    const codex = await read('.codex/hooks.json');
    await change({ 'one-claude': 'delete' });
    expect(await current()).toEqual({ 'two-claude': true, 'one-codex': true });
    expect(await exists(`.claude/${RUN}/one-claude.mjs`)).toBe(false);
    expect(await read('.codex/hooks.json')).toBe(codex);
    const ran = spawnSync(process.execPath, [join(root, '.claude', RUN, 'run.mjs'), 'two-claude']);
    expect(ran.stdout.toString()).toBe('hi\n');
    expect(await read('CLAUDE.md')).not.toContain('one-claude');
    expect(await read('CLAUDE.md')).toContain('two-claude');
    expect((await json('harness.json')).hooks).toEqual(['two-claude', 'one-codex']);
    expect(await conflicts()).toBe(0);

    const history = (await read(HISTORY_FILE)).trim().split('\n');
    expect(JSON.parse(history.at(-1) ?? '')).toMatchObject({
      kind: 'hook-removed',
      id: 'one-claude',
      deleted: true,
    });
    expect(await exists(`.harness/backups`)).toBe(true);
  });

  it('turns a hook off and on again without touching its script or duplicating it', async () => {
    await initialize(['one-claude']);
    const script = `.claude/${RUN}/one-claude.mjs`;
    const settings = await read('.claude/settings.json');
    await change({ 'one-claude': 'off' });
    expect(await current()).toEqual({ 'one-claude': false });
    expect(await exists(script)).toBe(true);
    expect(await read('CLAUDE.md')).not.toContain('one-claude');
    expect(await conflicts()).toBe(0);

    // The preset moved on: what is installed is not updated.
    await writeRepo(HOOKS, "console.log('new');\n");
    await change({ 'one-claude': 'on' }, await load());
    expect(await read(script)).toBe("console.log('hi');\n");
    expect(await read('.claude/settings.json')).toBe(settings);
    expect(await conflicts()).toBe(0);

    // Already on: nothing to do.
    const again = await hookChanges(
      root,
      await hookState(),
      await load(),
      new Map([['one-claude', 'on']]),
    );
    expect(again.previews).toEqual([]);

    // Deleting one that is off is still recorded.
    await change({ 'one-claude': 'off' });
    await change({ 'one-claude': 'delete' });
    const last = (await read(HISTORY_FILE)).trim().split('\n').at(-1) ?? '';
    expect(JSON.parse(last)).toMatchObject({ kind: 'hook-removed', deleted: true });
  });

  it('asks before deleting an edited script, and skipping keeps it', async () => {
    await initialize(['one-claude', 'two-claude']);
    const script = `.claude/${RUN}/one-claude.mjs`;
    await writeFile(join(root, script), '// mine\n');
    const built = await plan({ 'one-claude': 'delete' });
    const conflict = built.plan.changes.find((item) => item.action === 'conflict');
    expect(conflict).toMatchObject({ path: script, overwritable: true });
    const stored = await startSession(
      resolveConflict(built.plan, 'hook-delete-one-claude', 'skip'),
      {
        applyId: 'second',
      },
    );
    expect((await runSession(root, stored)).complete).toBe(true);
    expect(await read(script)).toBe('// mine\n');
    expect(await current()).toEqual({ 'two-claude': true });
    expect(await conflicts()).toBe(0);
  });

  it('keeps a script and runner that another registration uses', async () => {
    await initialize(['one-codex']);
    const config = (await json('.codex/hooks.json')) as { hooks: Record<string, unknown> };
    config.hooks.SessionStart = [
      { hooks: [{ type: 'command', command: `node .codex/${RUN}/run.mjs one-codex | tee log` }] },
    ];
    await writeFile(join(root, '.codex/hooks.json'), JSON.stringify(config));
    await change({ 'one-codex': 'delete' });
    expect(await exists(`.codex/${RUN}/one-codex.mjs`)).toBe(true);
    expect(await exists(`.codex/${RUN}/run.mjs`)).toBe(true);
    expect(await read('.codex/hooks.json')).toContain('tee log');
    expect(await current()).toEqual({ 'one-codex': false });
  });

  it('keeps user text in guidance files and reports an edited block as before', async () => {
    await initialize(['one-claude']);
    const text = (await read('CLAUDE.md')).replace('## 지시서', '## 지시서\n\n내가 쓴 줄');
    await writeFile(join(root, 'CLAUDE.md'), `# 위\n\n${text}\n아래\n`);
    expect(await conflicts()).toBe(1);
    await change({ 'one-claude': 'off' });
    const after = await read('CLAUDE.md');
    for (const kept of ['# 위', '내가 쓴 줄', '아래']) expect(after).toContain(kept);
    expect(after).not.toContain('one-claude');
    expect(await conflicts()).toBe(1);
  });

  it('never follows a lock that points a removal at another file', async () => {
    await initialize(['one-claude']);
    const lock = (await json('harness.lock.json')) as { generated: { id: string; path: string }[] };
    const entry = lock.generated.find((item) => item.id === 'hook-script-one-claude');
    if (entry === undefined) throw new Error('no entry');
    entry.path = 'README.md';
    await writeFile(join(root, 'harness.lock.json'), JSON.stringify(lock));
    expect((await hookState()).hooks).toEqual([]);
    await rm(join(root, 'harness.lock.json'));
    expect(await readHookState(root, await json('harness.json'))).toHaveProperty('error');
  });

  it('locks an agent whose config file cannot be read', async () => {
    await initialize(['one-claude', 'one-codex']);
    await writeFile(join(root, '.claude/settings.json'), '{ // comment\n}');
    const state = await hookState();
    expect([...state.configErrors.keys()]).toEqual(['claude']);
  });

  it('continues a deletion that was stopped, also when the file is already gone', async () => {
    await initialize(['one-claude']);
    const built = await plan({ 'one-claude': 'delete' });
    const stored = await startSession(built.plan, {
      applyId: 'second',
      history: built.changes.history,
      purpose: 'hooks',
    });
    const controller = new AbortController();
    await runSession(root, stored, {
      signal: controller.signal,
      onItem: (item) => {
        if (item.id === 'hook-delete-one-claude') controller.abort();
      },
    });
    const saved = parseStoredPlan(await read(PLAN_FILE));
    if ('error' in saved) throw new Error(saved.error);
    // As if the process died after deleting but before saving.
    await writeStoredPlan(root, {
      ...saved,
      items: saved.items.map((item) =>
        item.id === 'hook-delete-one-claude' ? { ...item, outcome: 'pending' } : item,
      ),
    });
    const state = await readProjectState(root);
    if (state.kind !== 'interrupted') throw new Error(state.kind);
    expect(state.check.alreadyApplied.map((item) => item.id)).toEqual(['hook-delete-one-claude']);
    expect(state.check.retry.every((item) => item.ready)).toBe(true);
    expect((await runSession(root, state.plan)).complete).toBe(true);
    expect((await hookState()).hooks).toEqual([]);
    expect(await conflicts()).toBe(0);
  });
});

// --- screens ----------------------------------------------------------------

type Rendered = ReturnType<typeof render>;
const ENTER = '\r';
const ESC = '\u001B';

async function until(app: Rendered, text: string): Promise<string> {
  const start = Date.now();
  for (;;) {
    const frame = app.lastFrame() ?? '';
    if (frame.includes(text)) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return frame;
    }
    if (Date.now() - start > 5000) throw new Error(`"${text}"가 없습니다:\n${frame}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function keys(app: Rendered, ...sequence: string[]): Promise<void> {
  for (const key of sequence) {
    app.stdin.write(key);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

describe('hook screens', () => {
  it('adds a hook of a default preset offline, then deletes it', async () => {
    const preset = await load(BUNDLED_PRESETS_DIR, 'basic');
    await initialize([], { preset, source: { type: 'builtin' }, agents: ['claude', 'codex'] });
    const services: Partial<Services> = {
      fetchGitRepository: () => Promise.reject(new Error('no network expected')),
    };
    const app = render(<App cwd={root} services={services} />);
    await until(app, 'h hook 관리');
    await keys(app, 'h');
    expect(await until(app, '[설치 안 됨] open-instructions-claude')).not.toContain('다른 버전');
    await keys(app, ENTER);
    await until(app, '바꾼 항목이 없습니다.');
    await keys(app, ' ');
    await until(app, '→ 추가');
    await keys(app, ENTER);
    await until(app, '변경 계획 검토');
    // Back keeps the choice, and nothing was written.
    await keys(app, ESC);
    await until(app, '→ 추가');
    expect((await hookState()).hooks).toEqual([]);
    await keys(app, ENTER);
    await until(app, 'Enter를 누르면 적용합니다');
    await keys(app, ENTER);
    expect(await until(app, 'hook 변경을 마쳤습니다.')).toContain('폴더를 신뢰해야');
    app.unmount();
    expect(await current()).toEqual({ 'open-instructions-claude': true });

    const again = render(<App cwd={root} services={services} />);
    expect(await until(again, 'h hook 관리')).toContain('lock과 일치합니다.');
    await keys(again, 'h');
    await until(again, '[켜짐] open-instructions-claude');
    await keys(again, 'd');
    await until(again, '→ 삭제');
    await keys(again, ENTER);
    expect(await until(again, '변경 계획 검토')).toContain('[삭제]');
    await keys(again, ENTER);
    expect(await until(again, 'hook 변경을 마쳤습니다.')).not.toContain('폴더를 신뢰해야');
    again.unmount();
    expect((await hookState()).hooks).toEqual([]);
  });

  it('asks for the folder of a local preset, or manages without it', async () => {
    await initialize(['one-claude']);
    await cp(repo, join(dir, '다른 위치'), { recursive: true });
    const app = render(<App cwd={root} />);
    await until(app, 'h hook 관리');
    await keys(app, 'h');
    await until(app, '폴더 위치는 저장되어 있지 않습니다');
    await keys(app, 'r');
    const without = await until(app, '[켜짐] one-claude');
    expect(without).not.toContain('two-claude');
    await keys(app, ESC);
    await until(app, 'h hook 관리');
    await keys(app, 'h');
    await until(app, '폴더 위치는 저장되어 있지 않습니다');
    await keys(app, ENTER);
    await until(app, 'preset 저장소 폴더');
    await keys(app, join(dir, '없음'), ENTER);
    await until(app, '파일이 없습니다');
    await keys(app, ENTER);
    await until(app, 'preset 저장소 폴더');
    await keys(app, join(dir, '다른 위치'), ENTER);
    expect(await until(app, '[설치 안 됨] two-claude')).toContain('[켜짐] one-claude');
    app.unmount();
  });

  it('fetches a git preset at the recorded commit only when asked', async () => {
    const commit = 'a'.repeat(40);
    const url = 'https://example.com/team/presets.git';
    await initialize([], { source: { type: 'git', url, ref: 'main', commit } });
    const calls: unknown[] = [];
    let cleaned = 0;
    const services: Partial<Services> = {
      fetchGitRepository: (...args) => {
        calls.push(args);
        return Promise.resolve({
          dir: repo,
          commit,
          cleanup: () => {
            cleaned += 1;
            return Promise.resolve();
          },
        });
      },
    };
    const app = render(<App cwd={root} services={services} />);
    await until(app, 'h hook 관리');
    await keys(app, 'h');
    await until(app, url);
    expect(calls).toEqual([]);
    await keys(app, ENTER);
    await until(app, '[설치 안 됨] one-claude');
    expect(calls).toEqual([[url, commit]]);
    expect(cleaned).toBe(1);
    app.unmount();
  });
});
