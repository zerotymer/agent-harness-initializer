import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkNoSymlinks, findPathOverlaps, normalizeRelativePath } from '../src/plan/paths.js';

describe('normalizeRelativePath', () => {
  it.each([
    ['references', 'references'],
    ['.output', '.output'],
    ['docs/참고 문서', 'docs/참고 문서'],
    ['instructions/', 'instructions'],
  ])('accepts %s', (input, expected) => {
    expect(normalizeRelativePath(input)).toEqual({ ok: true, path: expected });
  });

  it.each([
    '',
    '   ',
    '/abs',
    'C:/x',
    'a\\b',
    '..',
    'a/../b',
    './a',
    'a//b',
    'a*b',
    'a[1]',
    'a?b',
    'con',
    'aux.txt',
    'name.',
    'name ',
    '.git',
    '.GIT/hooks',
    'tab\there',
  ])('rejects %j', (input) => {
    expect(normalizeRelativePath(input).ok).toBe(false);
  });
});

describe('findPathOverlaps', () => {
  it('reports identical paths regardless of case', () => {
    expect(findPathOverlaps(['refs', 'REFS'])).toEqual([{ a: 'refs', b: 'REFS', kind: 'same' }]);
  });

  it('reports nested paths but not shared prefixes', () => {
    expect(findPathOverlaps(['out', 'out/x', 'output'])).toEqual([
      { a: 'out', b: 'out/x', kind: 'nested' },
    ]);
  });
});

describe('checkNoSymlinks', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('rejects a path that goes through a link out of the project', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ahi 경로 '));
    const outside = mkdtempSync(join(tmpdir(), 'ahi-outside-'));
    dirs.push(root, outside);
    symlinkSync(outside, join(root, 'linked'), 'dir');

    expect((await checkNoSymlinks(root, 'linked/file.txt')).ok).toBe(false);
  });

  it('accepts existing and missing plain paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ahi 경로 '));
    dirs.push(root);
    mkdirSync(join(root, 'a'));

    expect(await checkNoSymlinks(root, 'a/b/c')).toEqual({ ok: true, path: 'a/b/c' });
  });
});
