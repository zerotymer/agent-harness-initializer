import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App.js';
import { HISTORY_FILE } from '../src/apply/history.js';
import {
  resolveExternal,
  runSession,
  startSession,
  writeStoredPlan,
} from '../src/apply/session.js';
import { type StoredPlanCheck, readProjectState } from '../src/collect/project-state.js';
import { inspectDatabase } from '../src/plan/database.js';
import { type ChangeSpec, planChanges } from '../src/plan/plan.js';
import {
  PLAN_FILE,
  type StoredPlan,
  parseStoredPlan,
  unfinishedItems,
} from '../src/plan/stored-plan.js';
import { fakeCommand, platformWith } from './fake-command.js';

/** B-004 (instruction 0014): one test per point where a run can stop. */

const CLI = resolve('dist/cli.js');
const USER_TEXT = '# 내 문서\n';
const HOOK_LINE = { kind: 'hook', id: 'a-hook' };

vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let root: string;
let bin: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ahi-interrupt-'));
  root = join(dir, '중단 project');
  bin = join(dir, 'bin');
  await mkdir(root);
  await mkdir(bin);
  await writeFile(join(root, 'notes.md'), USER_TEXT);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const merge = (key: string): Extract<ChangeSpec, { kind: 'json-merge' }>['merge'] => {
  return (config) => ({ ok: true, value: { ...config, [key]: true }, changed: true });
};

/** Every kind of item, with two blocks and two merges sharing a file. */
const SPECS: readonly ChangeSpec[] = [
  { kind: 'directory', id: 'dir', path: 'd' },
  { kind: 'file', id: 'a', path: 'a.txt', content: 'a\n' },
  {
    kind: 'managed-block',
    id: 'one',
    path: 'notes.md',
    syntax: 'markdown',
    blockId: 'one',
    content: '하나',
  },
  {
    kind: 'managed-block',
    id: 'two',
    path: 'notes.md',
    syntax: 'markdown',
    blockId: 'two',
    content: '둘',
  },
  { kind: 'json-merge', id: 'm1', path: 'settings.json', merge: merge('m1') },
  { kind: 'json-merge', id: 'm2', path: 'settings.json', merge: merge('m2') },
  { kind: 'database', id: 'db', path: 'd/agents.db' },
  { kind: 'file', id: 'z', path: 'z.txt', content: 'z\n' },
];
const IDS = SPECS.map((spec) => spec.id);

const skill = (id: string, source = 'ok/repo') => ({
  id,
  source,
  names: ['one'],
  agents: ['claude' as const],
  scope: 'project' as const,
});

async function start(skills: ReturnType<typeof skill>[] = []): Promise<StoredPlan> {
  return startSession(await planChanges(root, SPECS), {
    applyId: 'first',
    history: new Map([['a', HOOK_LINE]]),
    skills,
  });
}

async function savedPlan(): Promise<StoredPlan> {
  const plan = parseStoredPlan(await readFile(join(root, PLAN_FILE), 'utf8'));
  if ('error' in plan) throw new Error(plan.error);
  return plan;
}

const doneIds = (plan: StoredPlan) =>
  plan.items.filter((item) => item.outcome === 'done').map((item) => item.id);

async function interrupted(): Promise<{ plan: StoredPlan; check: StoredPlanCheck }> {
  const state = await readProjectState(root);
  if (state.kind !== 'interrupted') throw new Error(state.kind);
  return state;
}

/** Files that must not be written again, by mtime. */
async function mtimes(paths: readonly string[]): Promise<number[]> {
  return Promise.all(paths.map(async (path) => (await stat(join(root, path))).mtimeMs));
}

async function historyLines(): Promise<Record<string, unknown>[]> {
  const text = await readFile(join(root, HISTORY_FILE), 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const hookLines = async () => (await historyLines()).filter((line) => line.id === HOOK_LINE.id);

async function leftovers(): Promise<string[]> {
  const names = await readdir(root, { recursive: true });
  return names.filter((name) => name.includes('.ahi-'));
}

/** Every item's result is in place exactly once and nothing is left over. */
async function expectFinished(): Promise<void> {
  expect(unfinishedItems(await savedPlan())).toEqual([]);
  expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('a\n');
  expect(await readFile(join(root, 'z.txt'), 'utf8')).toBe('z\n');
  const notes = await readFile(join(root, 'notes.md'), 'utf8');
  expect(notes.startsWith(USER_TEXT)).toBe(true);
  expect(notes.split('하나')).toHaveLength(2);
  expect(notes.split('둘')).toHaveLength(2);
  expect(JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))).toEqual({
    m1: true,
    m2: true,
  });
  expect(inspectDatabase(join(root, 'd/agents.db'))).toEqual({ compatible: true });
  expect(await hookLines()).toHaveLength(1);
  expect(await leftovers()).toEqual([]);
}

/** Stops the session with an abort once the given item is finished. */
async function abortAfter(id: string, stored: StoredPlan) {
  const controller = new AbortController();
  return runSession(root, stored, {
    signal: controller.signal,
    onItem: (result) => {
      if (result.id === id) controller.abort();
    },
  });
}

/**
 * Loaded into the real CLI: makes pipes look like a terminal, and kills the
 * process around the write named by AHI_KILL ("before:<file>", "after:<file>").
 */
const PRELOAD = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
process.env.AHI_CLI_PID = String(process.pid);
process.stdin.isTTY = true;
process.stdin.setRawMode = () => process.stdin;
process.stdout.isTTY = true;
process.stdout.columns = 200;
process.stdout.rows = 60;
const [when, target] = (process.env.AHI_KILL ?? ':').split(':');
const slow = Number(process.env.AHI_SLOW ?? '0');
const die = () => { process.kill(process.pid, 'SIGKILL'); return new Promise(() => {}); };
const wrap = (name, pathOf) => {
  const original = fs.promises[name];
  fs.promises[name] = async (...args) => {
    const path = String(pathOf(args));
    const hit = target !== '' && path.endsWith(target);
    if (slow > 0 && !path.endsWith('plan.json')) await new Promise((r) => setTimeout(r, slow));
    if (hit && when === 'before') await die();
    const result = await original(...args);
    if (hit && when === 'after') await die();
    return result;
  };
};
wrap('rename', (args) => args[1]);
wrap('appendFile', (args) => args[0]);
syncBuiltinESMExports();
`;

interface CliExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly output: string;
}

/** Windows has no signals: a killed process just ends with a non-zero code. */
function expectKilled(exit: CliExit): void {
  if (process.platform === 'win32') expect(exit.code, exit.output).not.toBe(0);
  else expect(exit.signal, exit.output).toBe('SIGKILL');
}

/** Runs dist/cli.js on the stored plan, presses Enter to retry and waits for it to end. */
async function retryWithCli(
  env: Record<string, string>,
  signal?: { readonly name: NodeJS.Signals; readonly after: string; readonly times?: number },
): Promise<CliExit> {
  const preload = join(dir, 'preload.mjs');
  await writeFile(preload, PRELOAD);
  const base = { ...process.env };
  // Ink draws only the last frame when it thinks it runs in CI.
  for (const name of ['CI', 'CONTINUOUS_INTEGRATION', 'BUILD_NUMBER', 'RUN_ID']) {
    Reflect.deleteProperty(base, name);
  }
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, CLI], {
    cwd: root,
    env: { ...base, PATH: [bin, dirname(process.execPath)].join(delimiter), ...env },
    stdio: 'pipe',
  });
  let output = '';
  let entered = false;
  let signalled = false;
  const read = (data: Buffer) => {
    output += data.toString('utf8');
    if (!entered && output.includes('Enter 미완료 항목 재시도')) {
      entered = true;
      // Input handlers attach in effects after the frame is drawn.
      setTimeout(() => child.stdin.write('\r'), 100);
    }
    if (signal !== undefined && !signalled && output.includes(signal.after)) {
      signalled = true;
      for (let i = 0; i < (signal.times ?? 1); i += 1) {
        setTimeout(() => child.kill(signal.name), i * 20);
      }
    }
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  child.stdin.on('error', () => undefined);
  return new Promise((done, fail) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error(`CLI가 끝나지 않았습니다:\n${output}`));
    }, 15_000);
    child.once('close', (code, name) => {
      clearTimeout(timer);
      done({ code, signal: name, output });
    });
  });
}

const fakeNpx = (body: string) => fakeCommand(bin, 'npx', body);
const NPX_OK = `
const args = process.argv.slice(2);
const names = args.flatMap((a, i) => (a === '--skill' ? [args[i + 1]] : []));
console.log(JSON.stringify(names.map((name) => ({ name, status: 'installed', agents: ['Claude Code'] }))));
`;
const platform = () => platformWith(bin);

async function screen(text: string): Promise<string> {
  const app = render(<App cwd={root} />);
  try {
    await vi.waitFor(() => {
      expect(app.lastFrame()).toContain(text);
    }, 5000);
    return app.lastFrame() ?? '';
  } finally {
    app.unmount();
  }
}

describe('stopping between local items', () => {
  it('1: right after the plan was saved, everything is still to do', async () => {
    await start();
    const { plan, check } = await interrupted();
    expect(check.retry.map((item) => item.id)).toEqual(IDS);
    expect(check.retry.every((item) => item.ready)).toBe(true);
    expect(check.alreadyApplied).toEqual([]);
    expect((await runSession(root, plan)).complete).toBe(true);
    await expectFinished();
  });

  it('2: an abort saves every finished item and the retry leaves them alone', async () => {
    const first = await abortAfter('a', await start());
    expect(first.complete).toBe(false);
    const { plan, check } = await interrupted();
    expect(doneIds(plan)).toEqual(['dir', 'a']);
    expect(check.retry.every((item) => item.ready)).toBe(true);
    const before = await mtimes(['a.txt']);
    const ran: string[] = [];
    await runSession(root, plan, { onItem: (item) => ran.push(item.id) });
    expect(ran).toEqual(IDS.slice(2));
    expect(await mtimes(['a.txt'])).toEqual(before);
    await expectFinished();
  });

  it('saves the plan before reporting each item', async () => {
    const seen: string[][] = [];
    const reads: Promise<void>[] = [];
    await runSession(root, await start(), {
      onItem: (result) => {
        reads.push(
          savedPlan().then((plan) => {
            seen.push(doneIds(plan).includes(result.id) ? [] : [result.id]);
          }),
        );
      },
    });
    await Promise.all(reads);
    expect(seen.flat()).toEqual([]);
  });

  it('3: a failed write is retried alone with what follows it', async () => {
    const stored = await start();
    // A directory in place of the file makes this one item fail.
    await mkdir(join(root, 'settings.json'));
    const first = await runSession(root, stored);
    expect(first.stored.items.find((item) => item.id === 'm1')?.outcome).toBe('failed');
    const { plan, check } = await interrupted();
    expect(check.retry.filter((item) => !item.ready).map((item) => item.id)).toEqual(['m1']);
    await rm(join(root, 'settings.json'), { recursive: true });
    const before = await mtimes(['a.txt', 'notes.md']);
    const ran: string[] = [];
    await runSession(root, plan, { onItem: (item) => ran.push(item.id) });
    expect(ran).toEqual(['m1', 'm2', 'db', 'z']);
    expect(await mtimes(['a.txt', 'notes.md'])).toEqual(before);
    await expectFinished();
  });

  it('5: stops between two changes to one file and keeps the original backup', async () => {
    await abortAfter('one', await start());
    const { plan, check } = await interrupted();
    expect(doneIds(plan)).toEqual(['dir', 'a', 'one']);
    expect(check.retry.every((item) => item.ready)).toBe(true);
    expect(check.changedSinceDone).toEqual([]);
    await runSession(root, plan);
    await expectFinished();
  });
});

describe('4: SIGKILL while applying (real process)', () => {
  const cases: [kill: string, applied: string[], left: string[]][] = [
    // Written, but the plan was not saved: recognized by content.
    ['after:a.txt', ['a'], ['one', 'two', 'm1', 'm2', 'db', 'z']],
    // History written, plan not saved: the line is not repeated.
    ['after:history.jsonl', ['a'], ['one', 'two', 'm1', 'm2', 'db', 'z']],
    // Between two changes to one file (scenario 5).
    ['after:notes.md', ['one'], ['two', 'm1', 'm2', 'db', 'z']],
    ['after:settings.json', ['m1'], ['m2', 'db', 'z']],
    ['after:agents.db', ['db'], ['z']],
    // The last item: only the record is missing.
    ['after:z.txt', ['z'], []],
    // Only the temporary file was written.
    ['before:a.txt', [], ['a', 'one', 'two', 'm1', 'm2', 'db', 'z']],
    ['before:agents.db', [], ['db', 'z']],
  ];

  for (const [kill, applied, left] of cases) {
    it(`finishes after dying ${kill}`, async () => {
      await start();
      const died = await retryWithCli({ AHI_KILL: kill });
      expectKilled(died);
      if (kill.startsWith('before:')) expect(await leftovers()).toHaveLength(1);

      const { plan, check } = await interrupted();
      expect(check.alreadyApplied.map((item) => item.id)).toEqual(applied);
      expect(check.retry.map((item) => item.id)).toEqual(left);
      expect(check.retry.every((item) => item.ready)).toBe(true);
      const kept = [...new Set(check.alreadyApplied.map((item) => item.path))].filter(
        (path) => !check.retry.some((item) => item.path === path),
      );
      const before = await mtimes(kept);
      const ran: string[] = [];
      const result = await runSession(root, plan, { onItem: (item) => ran.push(item.id) });
      expect(result.complete).toBe(true);
      expect(ran).toEqual(left);
      expect(await mtimes(kept)).toEqual(before);
      await expectFinished();
    });
  }

  it('shows what was already applied before retrying', async () => {
    await start();
    await retryWithCli({ AHI_KILL: 'after:a.txt' });
    const frame = await screen('중단 직전에 이미 적용된 항목');
    expect(frame).toContain('- a.txt (a)');
    expect(frame).toContain('재시도할 로컬 항목 6개');
    expect(frame).not.toContain('파일이 바뀌어');
  });
});

describe('external installs', () => {
  it('6: stops before the first install; the retry runs only installs', async () => {
    await fakeNpx(NPX_OK);
    const first = await abortAfter('z', await start([skill('s')]));
    expect(first.local.complete).toBe(true);
    expect(first.complete).toBe(false);
    const { plan, check } = await interrupted();
    expect(check.retry).toEqual([]);
    expect(plan.external.map((item) => item.status)).toEqual(['pending']);
    const ran: string[] = [];
    const result = await runSession(root, plan, {
      skills: { platform: platform() },
      onItem: (item) => ran.push(item.id),
    });
    expect(result.complete).toBe(true);
    expect(ran).toEqual([]);
    await expectFinished();
  });

  it('7: SIGKILL during an install asks the user, then follows the answer', async () => {
    await fakeNpx(`process.kill(Number(process.env.AHI_CLI_PID), 'SIGKILL');`);
    await start([skill('s'), skill('later')]);
    const died = await retryWithCli({});
    expectKilled(died);
    const { plan, check } = await interrupted();
    expect(check.unknownExternal).toEqual(['s']);
    expect(check.retry).toEqual([]);
    await expect(runSession(root, plan)).rejects.toThrow('결과를 확인하지 않은');
    expect(await screen('결과를 확인해 알려주세요')).toContain('skill s');

    await fakeNpx(NPX_OK);
    for (const [decision, expected] of [
      ['installed', ['later']],
      ['retry', ['s', 'later']],
    ] as const) {
      const ran: string[] = [];
      const result = await runSession(root, resolveExternal(plan, 's', decision), {
        skills: { platform: platform() },
        onExternal: (item) => ran.push(item.id),
      });
      expect(ran).toEqual(expected);
      expect(result.complete).toBe(true);
    }
  });

  it('8: retries only the failed install and records each success once', async () => {
    await fakeNpx(`if (process.argv.includes('bad/repo')) process.exit(1);${NPX_OK}`);
    const stored = await start([skill('good'), skill('bad', 'bad/repo')]);
    await runSession(root, stored, { skills: { platform: platform() } });
    const { plan } = await interrupted();
    expect(plan.external.map((item) => item.status)).toEqual(['installed', 'failed']);
    await fakeNpx(NPX_OK);
    const ran: string[] = [];
    const result = await runSession(root, plan, {
      skills: { platform: platform() },
      onExternal: (item) => ran.push(item.id),
    });
    expect(ran).toEqual(['bad']);
    expect(result.complete).toBe(true);
    const skills = (await historyLines()).filter((line) => line.kind === 'skill');
    expect(skills.map((line) => line.id)).toEqual(['good', 'bad']);
  });
});

// Windows ends a process on these signals without telling it.
describe.skipIf(process.platform === 'win32')('9: SIGTERM and SIGHUP (real process)', () => {
  it.each([
    ['SIGTERM', 143, 1],
    ['SIGHUP', 129, 1],
    ['SIGTERM', 143, 3],
  ] as const)(
    '%s stops before the next item and saves the plan (exit %i, sent %i time(s))',
    async (name, code, times) => {
      await start();
      const exit = await retryWithCli({ AHI_SLOW: '150' }, { name, after: '[완료] a.txt', times });
      expect(exit.signal, exit.output).toBe(null);
      expect(exit.code).toBe(code);
      expect(exit.output).toContain('적용을 중단했습니다');
      const { plan, check } = await interrupted();
      expect(doneIds(plan)).toContain('a');
      expect(doneIds(plan)).not.toContain('z');
      // Stopped between items: nothing half-recorded.
      expect(check.alreadyApplied).toEqual([]);
      expect(check.retry.every((item) => item.ready)).toBe(true);
      expect(await leftovers()).toEqual([]);
      expect((await runSession(root, plan)).complete).toBe(true);
      await expectFinished();
    },
  );

  it('cancels without writing when nothing is being applied', async () => {
    await start();
    const before = await readFile(join(root, PLAN_FILE), 'utf8');
    const exit = await retryWithCli({}, { name: 'SIGTERM', after: '이전 적용이 끝나지' });
    expect(exit.code).toBe(143);
    expect(await readFile(join(root, PLAN_FILE), 'utf8')).toBe(before);
    expect(await readdir(root)).toEqual(['.harness', 'notes.md']);
  });
});

describe('10: the user changed files after the stop', () => {
  const ready = (check: StoredPlanCheck, id: string) =>
    check.retry.find((item) => item.id === id)?.ready;

  it('does not overwrite a file created, edited or deleted where an item is unfinished', async () => {
    const cases: [stopAfter: string, id: string, path: string, text: string | null][] = [
      ['a', 'z', 'z.txt', '내 파일\n'],
      ['a', 'one', 'notes.md', '# 고친 문서\n'],
      ['a', 'one', 'notes.md', null],
      ['one', 'two', 'notes.md', '# 고친 문서\n'],
      ['m2', 'db', 'd/agents.db', 'DB가 아님'],
    ];
    for (const [stopAfter, id, path, text] of cases) {
      await rm(root, { recursive: true });
      await mkdir(root);
      await writeFile(join(root, 'notes.md'), USER_TEXT);
      await abortAfter(stopAfter, await start());
      if (text === null) await rm(join(root, path));
      else await writeFile(join(root, path), text);

      const { plan, check } = await interrupted();
      expect(ready(check, id), `${id} ${String(text)}`).toBe(false);
      expect(check.alreadyApplied).toEqual([]);
      const result = await runSession(root, plan);
      expect(result.stored.items.find((item) => item.id === id)?.error).toMatch(/바뀌었습니다/);
      const now = await readFile(join(root, path), 'utf8').catch(() => null);
      expect(now).toBe(text);
    }
    expect(await screen('이전 적용이 끝나지 않았습니다')).toContain('계획 이후 파일이 바뀌어');
  });

  it('shows finished files that were edited or deleted and leaves them', async () => {
    await abortAfter('m2', await start());
    await writeFile(join(root, 'a.txt'), '고침\n');
    await rm(join(root, 'settings.json'));
    const { plan, check } = await interrupted();
    expect(check.changedSinceDone.map((item) => item.path)).toEqual(['a.txt', 'settings.json']);
    expect(await screen('완료 후 바뀐 파일')).toContain('- a.txt (a)');
    expect((await runSession(root, plan)).complete).toBe(true);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('고침\n');
    await expect(stat(join(root, 'settings.json'))).rejects.toThrow();
  });
});

describe('11: a plan that cannot be used', () => {
  it.each([
    ['damaged', '{"schemaVersion": 1,', 'JSON으로 읽을 수 없습니다'],
    ['from another version', '{"schemaVersion": 99}', 'schemaVersion 99, 지원 버전 1'],
  ])('shows why when it is %s and changes nothing', async (_name, text, reason) => {
    await start();
    await writeFile(join(root, PLAN_FILE), text);
    expect(await readProjectState(root)).toMatchObject({ kind: 'broken', file: PLAN_FILE });
    expect(await screen('설정 파일을 읽을 수 없어')).toContain(reason);
    expect(await readFile(join(root, PLAN_FILE), 'utf8')).toBe(text);
    expect(await readdir(root)).toEqual(['.harness', 'notes.md']);
  });
});

describe('12: a retry that is stopped again', () => {
  it('keeps one backup per apply and records history once', async () => {
    await abortAfter('one', await start());
    const second = await abortAfter('two', (await interrupted()).plan);
    expect(second.complete).toBe(false);
    expect((await runSession(root, (await interrupted()).plan)).complete).toBe(true);
    await expectFinished();

    const backups = join(root, '.harness/backups');
    const texts = await Promise.all(
      (await readdir(backups)).map((id) =>
        readFile(join(backups, id, 'notes.md'), 'utf8').catch(() => undefined),
      ),
    );
    const kept = texts.filter((text) => text !== undefined);
    expect(kept).toHaveLength(2);
    expect(kept).toContain(USER_TEXT);
    expect(kept.some((text) => text.includes('하나') && !text.includes('둘'))).toBe(true);
  });

  it('does not glue a history line to one that was cut off', async () => {
    const stored = await start();
    await writeFile(join(root, HISTORY_FILE), '{"time":"2026-');
    await runSession(root, stored);
    const lines = (await readFile(join(root, HISTORY_FILE), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] ?? '')).toMatchObject(HOOK_LINE);
  });

  it('settles a whole file whose earlier results were never saved', async () => {
    // As an older build left it: everything written, nothing recorded.
    const stored = await start();
    await runSession(root, stored);
    await writeStoredPlan(root, stored);
    await rm(join(root, HISTORY_FILE));
    const { plan, check } = await interrupted();
    expect(check.alreadyApplied).toHaveLength(IDS.length - 1);
    expect(check.retry.map((item) => item.id)).toEqual(['dir']);
    expect((await runSession(root, plan)).complete).toBe(true);
    await expectFinished();
  });
});
