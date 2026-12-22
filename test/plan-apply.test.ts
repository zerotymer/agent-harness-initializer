import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UnresolvedConflictError, applyPlan } from '../src/apply/apply.js';
import { type ChangeSpec, planChanges, resolveConflict } from '../src/plan/plan.js';

const dirs: string[] = [];

/** Project roots contain spaces and Korean on purpose (SPEC §11-10). */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'ahi 프로젝트 '));
  dirs.push(root);
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        files[`${relative(root, absolute)}/`] = '';
        walk(absolute);
      } else {
        files[relative(root, absolute)] = readFileSync(absolute, 'utf8');
      }
    }
  };
  walk(root);
  return files;
}

const gitignore = (content: string): ChangeSpec => ({
  kind: 'managed-block',
  id: 'gitignore',
  path: '.gitignore',
  syntax: 'hash',
  content,
});

describe('planChanges', () => {
  it('reads the project but writes nothing', async () => {
    const root = project();
    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    const before = snapshot(root);

    const plan = await planChanges(root, [
      { kind: 'directory', id: 'instructions', path: 'instructions' },
      { kind: 'file', id: 'log', path: 'instructions/completed.log', content: '' },
      gitignore('/.output/'),
    ]);

    expect(plan.changes.map((c) => c.action)).toEqual(['create', 'create', 'append']);
    expect(snapshot(root)).toEqual(before);
  });

  it('skips what already matches', async () => {
    const root = project();
    mkdirSync(join(root, 'references'));
    writeFileSync(join(root, 'a.txt'), 'same');

    const plan = await planChanges(root, [
      { kind: 'directory', id: 'references', path: 'references' },
      { kind: 'file', id: 'a', path: 'a.txt', content: 'same' },
    ]);

    expect(plan.changes.map((c) => c.action)).toEqual(['skip', 'skip']);
  });

  it('marks unsafe or unreadable targets as conflicts that can only be skipped', async () => {
    const root = project();
    const outside = mkdtempSync(join(tmpdir(), 'ahi-outside-'));
    dirs.push(outside);
    symlinkSync(outside, join(root, 'linked'), 'dir');
    writeFileSync(join(root, 'binary.md'), Buffer.from([0xff, 0xfe, 0x00]));
    writeFileSync(join(root, 'bad.md'), '<!-- BEGIN agent-harness-initializer:x -->\n');

    const plan = await planChanges(root, [
      { kind: 'file', id: 'escape', path: '../x', content: '' },
      { kind: 'file', id: 'link', path: 'linked/x', content: '' },
      { kind: 'managed-block', id: 'bin', path: 'binary.md', syntax: 'markdown', content: '' },
      {
        kind: 'managed-block',
        id: 'bad',
        path: 'bad.md',
        syntax: 'markdown',
        blockId: 'x',
        content: '',
      },
    ]);

    for (const change of plan.changes) {
      expect(change).toMatchObject({ action: 'conflict', overwritable: false });
      expect(change.reason).toBeTruthy();
    }
    expect(() => resolveConflict(plan, 'link', 'overwrite')).toThrow();
  });

  it('plans several blocks in one file in order', async () => {
    const root = project();
    const plan = await planChanges(root, [
      {
        kind: 'managed-block',
        id: 'common',
        path: 'AGENTS.md',
        syntax: 'markdown',
        blockId: 'common',
        content: 'A',
      },
      {
        kind: 'managed-block',
        id: 'codex',
        path: 'AGENTS.md',
        syntax: 'markdown',
        blockId: 'codex',
        content: 'B',
      },
    ]);
    expect(plan.changes.map((c) => c.action)).toEqual(['create', 'append']);

    const result = await applyPlan(plan);
    expect(result.complete).toBe(true);
    const text = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    expect(text).toContain('common -->\nA\n');
    expect(text).toContain('codex -->\nB\n');
  });

  it('rejects specs that fight over one path', async () => {
    const root = project();
    await expect(
      planChanges(root, [
        { kind: 'file', id: 'a', path: 'x.md', content: '' },
        { kind: 'managed-block', id: 'b', path: 'x.md', syntax: 'markdown', content: '' },
      ]),
    ).rejects.toThrow();
    await expect(
      planChanges(root, [gitignore('a'), { ...gitignore('b'), id: 'gitignore-2' }]),
    ).rejects.toThrow();
  });
});

describe('applyPlan', () => {
  it('creates directories, files and blocks under a path with spaces and Korean', async () => {
    const root = project();
    const plan = await planChanges(root, [
      { kind: 'directory', id: 'refs', path: '참고 문서' },
      { kind: 'file', id: 'keep', path: '참고 문서/.gitkeep', content: '' },
      gitignore('/.output/'),
    ]);

    const result = await applyPlan(plan);

    expect(result.complete).toBe(true);
    expect(result.items.map((i) => i.outcome)).toEqual(['done', 'done', 'done']);
    expect(existsSync(join(root, '참고 문서/.gitkeep'))).toBe(true);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('/.output/');
  });

  it('does not start while a conflict is unresolved, so cancelling changes nothing', async () => {
    const root = project();
    writeFileSync(join(root, 'README.md'), 'mine');
    const before = snapshot(root);
    const plan = await planChanges(root, [
      { kind: 'directory', id: 'dir', path: 'new-dir' },
      { kind: 'file', id: 'readme', path: 'README.md', content: 'theirs' },
    ]);

    await expect(applyPlan(plan)).rejects.toBeInstanceOf(UnresolvedConflictError);
    expect(snapshot(root)).toEqual(before);
  });

  it('shows the change, backs up the original and keeps its mode when overwriting', async () => {
    const root = project();
    writeFileSync(join(root, 'run.sh'), 'old');
    chmodSync(join(root, 'run.sh'), 0o755);
    const plan = await planChanges(root, [
      { kind: 'file', id: 'run', path: 'run.sh', content: 'new' },
    ]);
    expect(plan.changes[0]).toMatchObject({ action: 'conflict', current: 'old', next: 'new' });

    const result = await applyPlan(resolveConflict(plan, 'run', 'overwrite'), {
      applyId: 'test-apply',
    });

    expect(result.items[0]).toMatchObject({
      outcome: 'done',
      backup: '.harness/backups/test-apply/run.sh',
    });
    expect(readFileSync(join(root, 'run.sh'), 'utf8')).toBe('new');
    expect(readFileSync(join(root, '.harness/backups/test-apply/run.sh'), 'utf8')).toBe('old');
    // Windows keeps no executable bit.
    if (process.platform !== 'win32') {
      expect(statSync(join(root, 'run.sh')).mode & 0o777).toBe(0o755);
    }
  });

  it('leaves a skipped conflict untouched', async () => {
    const root = project();
    writeFileSync(join(root, 'README.md'), 'mine');
    const plan = await planChanges(root, [
      { kind: 'file', id: 'r', path: 'README.md', content: 'x' },
    ]);

    const result = await applyPlan(resolveConflict(plan, 'r', 'skip'));

    expect(result.items[0]?.outcome).toBe('skipped');
    expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe('mine');
    expect(existsSync(join(root, '.harness'))).toBe(false);
  });

  it('fails an item whose file changed after planning and leaves the rest pending', async () => {
    const root = project();
    writeFileSync(join(root, '.gitignore'), 'a\n');
    const plan = await planChanges(root, [
      gitignore('/.output/'),
      { kind: 'directory', id: 'later', path: 'later' },
    ]);
    writeFileSync(join(root, '.gitignore'), 'edited meanwhile\n');

    const result = await applyPlan(plan);

    expect(result.complete).toBe(false);
    expect(result.items.map((i) => i.outcome)).toEqual(['failed', 'pending']);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('edited meanwhile\n');
    expect(existsSync(join(root, 'later'))).toBe(false);
  });

  it('stops before the next item when aborted and reports what finished', async () => {
    const root = project();
    const controller = new AbortController();
    const plan = await planChanges(root, [
      { kind: 'directory', id: 'one', path: 'one' },
      { kind: 'directory', id: 'two', path: 'two' },
    ]);

    const result = await applyPlan(plan, {
      signal: controller.signal,
      onItem: () => {
        controller.abort();
      },
    });

    expect(result.items.map((i) => i.outcome)).toEqual(['done', 'pending']);
    expect(existsSync(join(root, 'one'))).toBe(true);
    expect(existsSync(join(root, 'two'))).toBe(false);
  });
});
