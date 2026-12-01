import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import { inspectGit } from '../src/collect/git.js';
import { planChanges } from '../src/plan/plan.js';
import {
  DEFAULT_PATHS,
  type PathSelection,
  type StructureOptions,
  gitignoreRules,
  structureSpecs,
  validateSelection,
} from '../src/plan/structure.js';

const dirs: string[] = [];

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'ahi 구조 '));
  dirs.push(root);
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function initRepo(root: string): void {
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'test');
}

async function setup(
  root: string,
  selection: PathSelection,
  options: StructureOptions = {},
): Promise<void> {
  const checked = validateSelection(selection);
  if (!checked.ok) throw new Error(checked.errors.join('\n'));
  const plan = await planChanges(root, await structureSpecs(root, checked.selection, options));
  const result = await applyPlan(plan);
  expect(result.complete).toBe(true);
}

const ALL: PathSelection = DEFAULT_PATHS;

describe('validateSelection', () => {
  it('requires instructions and normalizes the rest', () => {
    expect(validateSelection({ instructions: 'tasks/', output: 'out' })).toEqual({
      ok: true,
      selection: {
        instructions: 'tasks',
        references: undefined,
        output: 'out',
        scripts: undefined,
      },
    });
    expect(validateSelection({ instructions: '' }).ok).toBe(false);
  });

  it('rejects identical or nested paths, including the reserved .harness', () => {
    const same = validateSelection({ instructions: 'docs', references: 'DOCS' });
    const nested = validateSelection({ instructions: 'work', output: 'work/out' });
    const harness = validateSelection({ instructions: 'x', scripts: '.harness/s' });
    for (const check of [same, nested, harness]) {
      expect(check.ok).toBe(false);
    }
  });
});

describe('gitignoreRules', () => {
  it('matches SPEC §4 for the default paths', () => {
    expect(gitignoreRules(ALL)).toBe(
      [
        '/instructions/*',
        '!/instructions/README.md',
        '!/instructions/completed.log',
        '!/instructions/.completed/',
        '!/instructions/.completed/**',
        '/.output/',
        '/.harness/',
      ].join('\n'),
    );
  });
});

describe('structure (§11-2, 17, 18)', () => {
  it('creates the default structure with .gitkeep in empty directories', async () => {
    const root = project();
    await setup(root, ALL);

    for (const path of [
      'instructions/README.md',
      'instructions/completed.log',
      'instructions/.completed/.gitkeep',
      'references/.gitkeep',
      '.output',
      '.scripts/.gitkeep',
      '.gitignore',
    ]) {
      expect(existsSync(join(root, path)), path).toBe(true);
    }
    expect(readFileSync(join(root, 'instructions/completed.log'), 'utf8')).toBe('');
    expect(readdirSync(join(root, '.output'))).toEqual([]);
    expect(existsSync(join(root, 'harness.json'))).toBe(false);
  });

  it('follows renamed paths and leaves out what is turned off', async () => {
    const root = project();
    await setup(root, { instructions: '작업 지시', output: '결과물' });

    const ignore = readFileSync(join(root, '.gitignore'), 'utf8');
    expect(ignore).toContain('/작업 지시/*\n');
    expect(ignore).toContain('!/작업 지시/.completed/**\n');
    expect(ignore).toContain('/결과물/\n');
    expect(ignore).not.toContain('instructions');
    expect(ignore).not.toContain('.output');
    expect(existsSync(join(root, 'references'))).toBe(false);
    expect(existsSync(join(root, '.scripts'))).toBe(false);

    const readme = readFileSync(join(root, '작업 지시/README.md'), 'utf8');
    expect(readme).toContain('`작업 지시/NNNN_TITLE.md`');
    expect(readme).not.toContain('references');
  });

  it('writes the instruction rules into instructions/README.md (§6)', async () => {
    const root = project();
    await setup(root, ALL);
    const readme = readFileSync(join(root, 'instructions/README.md'), 'utf8');

    expect(readme).toMatch(/^<!-- BEGIN agent-harness-initializer:instructions -->\n/);
    expect(readme).toContain('`0000`부터');
    expect(readme).toContain('UUID');
    expect(readme).toContain('`<UUID>.md`');
    expect(readme).toContain('순번 | UUID | 제목 | 상태 | 변경일');
    expect(readme).toContain('항상 `DONE`');
    expect(readme).not.toContain('agents.db');
  });

  it('describes the database only when one is created', async () => {
    const root = project();
    await setup(root, ALL, { database: true });
    const readme = readFileSync(join(root, 'instructions/README.md'), 'utf8');
    expect(readme).toContain('`instructions/agents.db`');
    expect(readme).toContain('로컬 agent');
  });

  it('keeps existing files and adds .gitkeep only to empty directories', async () => {
    const root = project();
    mkdirSync(join(root, 'instructions/.completed'), { recursive: true });
    mkdirSync(join(root, 'references'));
    writeFileSync(join(root, 'instructions/completed.log'), '0000 | u | t | DONE | d\n');
    writeFileSync(join(root, 'instructions/.completed/u.md'), 'done');
    writeFileSync(join(root, 'references/spec.md'), 'mine');
    writeFileSync(join(root, 'instructions/README.md'), '# 우리 규칙\n\n직접 쓴 내용');

    await setup(root, ALL);

    expect(readFileSync(join(root, 'instructions/completed.log'), 'utf8')).toBe(
      '0000 | u | t | DONE | d\n',
    );
    expect(existsSync(join(root, 'instructions/.completed/.gitkeep'))).toBe(false);
    expect(existsSync(join(root, 'references/.gitkeep'))).toBe(false);
    const readme = readFileSync(join(root, 'instructions/README.md'), 'utf8');
    expect(readme.startsWith('# 우리 규칙\n\n직접 쓴 내용\n\n<!-- BEGIN')).toBe(true);
  });

  it('is unchanged when run again with the same selection', async () => {
    const root = project();
    await setup(root, ALL);
    const plan = await planChanges(root, await structureSpecs(root, ALL));
    expect(plan.changes.every((change) => change.action === 'skip')).toBe(true);
  });

  describe('.gitignore (§11-17)', () => {
    const block = (rules: string) =>
      `# BEGIN agent-harness-initializer\n${rules}\n# END agent-harness-initializer\n`;

    it('creates the file when missing', async () => {
      const root = project();
      await setup(root, ALL);
      expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe(block(gitignoreRules(ALL)));
    });

    it('appends to an existing file without a final newline', async () => {
      const root = project();
      writeFileSync(join(root, '.gitignore'), 'node_modules');
      await setup(root, ALL);
      expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe(
        `node_modules\n\n${block(gitignoreRules(ALL))}`,
      );
    });

    it('updates only the block when it exists', async () => {
      const root = project();
      writeFileSync(join(root, '.gitignore'), `dist/\n${block('/old/')}*.log\n`);
      await setup(root, ALL);
      expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe(
        `dist/\n${block(gitignoreRules(ALL))}*.log\n`,
      );
    });
  });
});

describe('Git verification (§11-3, 4)', () => {
  it('reports that Git was not checked outside a repository', async () => {
    const root = project();
    await setup(root, ALL);
    expect(await inspectGit(root, ALL)).toEqual({ status: 'no-repo' });
  });

  it('excludes local files and keeps shared ones addable', async () => {
    const root = project();
    initRepo(root);
    await setup(root, ALL, { database: true });
    mkdirSync(join(root, '.harness'));
    for (const path of [
      'instructions/0000_TITLE.md',
      'instructions/agents.db',
      'instructions/agents.db-wal',
      'instructions/.completed/550e8400-e29b-41d4-a716-446655440000.md',
      '.output/result.txt',
      '.harness/plan.json',
      'references/spec.md',
      '.scripts/run.sh',
      'harness.json',
      'harness.lock.json',
    ]) {
      writeFileSync(join(root, path), 'x');
    }

    const report = await inspectGit(root, ALL);
    expect(report).toEqual({
      status: 'checked',
      ignoredShared: [],
      notExcluded: [],
      trackedExcluded: [],
    });

    git(root, 'add', '-A');
    const staged = git(root, 'diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean);
    expect(staged.sort()).toEqual(
      [
        '.gitignore',
        '.scripts/.gitkeep',
        '.scripts/run.sh',
        'harness.json',
        'harness.lock.json',
        'instructions/.completed/.gitkeep',
        'instructions/.completed/550e8400-e29b-41d4-a716-446655440000.md',
        'instructions/README.md',
        'instructions/completed.log',
        'references/.gitkeep',
        'references/spec.md',
      ].sort(),
    );
  });

  it('reports outside ignore rules and tracked excluded files without touching the index', async () => {
    const root = project();
    initRepo(root);
    mkdirSync(join(root, 'instructions'));
    writeFileSync(join(root, 'instructions/0000_old.md'), 'tracked');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'init');
    writeFileSync(join(root, '.git/info/exclude'), 'harness.lock.json\n');

    await setup(root, ALL);
    const report = await inspectGit(root, ALL);

    expect(report).toMatchObject({
      status: 'checked',
      notExcluded: [],
      trackedExcluded: ['instructions/0000_old.md'],
    });
    if (report.status !== 'checked') throw new Error('unreachable');
    expect(report.ignoredShared).toEqual([
      { path: 'harness.lock.json', rule: '.git/info/exclude:1:harness.lock.json' },
    ]);
    expect(git(root, 'ls-files')).toBe('instructions/0000_old.md\n');
  });

  it('works for a project inside a subdirectory of a repository', async () => {
    const repo = project();
    initRepo(repo);
    writeFileSync(join(repo, '.gitignore'), 'app/references/\n');
    const root = join(repo, 'app');
    mkdirSync(root);

    await setup(root, ALL);
    const report = await inspectGit(root, ALL);

    if (report.status !== 'checked') throw new Error(`unexpected ${report.status}`);
    expect(report.ignoredShared).toEqual([
      { path: 'references/.gitkeep', rule: '.gitignore:1:app/references/' },
    ]);
  });
});
