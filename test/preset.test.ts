import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import {
  BUILTIN_PRESET,
  type LoadedPreset,
  PresetError,
  PresetSourceError,
  checkRemoteUrl,
  fetchGitRepository,
  loadPreset,
  parseManifest,
  readRegistry,
  verifyLock,
} from '../src/collect/preset/index.js';
import type { AgentId } from '../src/external/agents.js';
import { guidanceSpecs } from '../src/plan/guidance.js';
import { planChanges } from '../src/plan/plan.js';
import {
  type PresetChoice,
  PresetPlanError,
  type RecordedSource,
  presetDefaults,
  presetSpecs,
  settingsSpecs,
} from '../src/plan/preset.js';
import { structureSpecs } from '../src/plan/structure.js';
import { renderTemplate } from '../src/plan/template.js';

const TEAM_A = join(import.meta.dirname, '../examples/presets-team-a');
const TEAM_B = join(import.meta.dirname, '../examples/presets-team-b');

const dirs: string[] = [];
function temp(prefix = 'ahi 프리셋 '): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A writable copy of an example repository, to break on purpose. */
function copy(example: string): string {
  const dir = temp('ahi 저장소 ');
  cpSync(example, dir, { recursive: true });
  return dir;
}

function edit(path: string, change: (json: Record<string, unknown>) => void): void {
  const json = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  change(json);
  writeFileSync(path, JSON.stringify(json));
}

async function load(root: string, id: string): Promise<LoadedPreset> {
  const entry = (await readRegistry(root)).find((item) => item.id === id);
  if (entry === undefined) throw new Error(`no preset ${id}`);
  return loadPreset(root, entry);
}

async function errorsOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PresetError) return error.errors.join('\n');
    throw error;
  }
  throw new Error('expected a PresetError');
}

function choose(preset: LoadedPreset, agents: AgentId[]): PresetChoice {
  const defaults = presetDefaults(preset);
  return { preset, agents, ...defaults };
}

async function initialize(root: string, choice: PresetChoice, source: RecordedSource) {
  const specs = [
    ...(await structureSpecs(root, choice.selection, { database: choice.database })),
    ...guidanceSpecs({
      selection: choice.selection,
      database: choice.database,
      agents: choice.agents,
    }),
    ...presetSpecs(choice),
    ...settingsSpecs(choice, source),
  ];
  const plan = await planChanges(root, specs);
  const result = await applyPlan(plan);
  expect(result.complete).toBe(true);
  return plan;
}

function gitRepo(example: string): { url: string; commit: string; dir: string } {
  const dir = copy(example);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('add', '-A');
  git('commit', '-qm', 'presets');
  git('tag', 'v1');
  return { url: pathToFileURL(dir).href, commit: git('rev-parse', 'HEAD'), dir };
}

describe('schema', () => {
  const valid = () =>
    JSON.parse(readFileSync(join(TEAM_A, 'presets/basic/harness-preset.json'), 'utf8')) as Record<
      string,
      unknown
    >;

  it('accepts the example manifest', () => {
    expect(parseManifest(valid()).ok).toBe(true);
  });

  it.each([
    ['an unknown field', (m: Record<string, unknown>) => (m.extra = true)],
    [
      'a typo in a nested field',
      (m: Record<string, unknown>) => {
        m.defaults = { paths: { instructions: 'i' }, databse: true };
      },
    ],
    ['a missing field', (m: Record<string, unknown>) => delete m.license],
    ['a non-SemVer version', (m: Record<string, unknown>) => (m.version = '1.0')],
    [
      'an http link',
      (m: Record<string, unknown>) => {
        m.referenceLinks = [{ title: 'x', url: 'http://example.com' }];
      },
    ],
    [
      'a destination root other than scripts',
      (m: Record<string, unknown>) => {
        m.files = [{ id: 'a', source: 'a', destination: { root: 'references', path: 'a' } }];
      },
    ],
  ])('rejects %s', (_name, change) => {
    const manifest = valid();
    change(manifest);
    expect(parseManifest(manifest).ok).toBe(false);
  });

  it('names an unsupported schemaVersion clearly', () => {
    const manifest = valid();
    manifest.schemaVersion = 2;
    const result = parseManifest(manifest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toContain('지원하지 않는 schemaVersion');
  });
});

describe('loading repositories', () => {
  it('lists presets from the catalog of both example repositories', async () => {
    expect((await readRegistry(TEAM_A)).map((entry) => entry.id)).toEqual(['basic', 'research']);
    expect((await readRegistry(TEAM_B)).map((entry) => entry.id)).toEqual(['minimal']);
  });

  it('loads a preset with its files hashed and unsupported features listed', async () => {
    const basic = await load(TEAM_A, 'basic');
    expect([...basic.files.keys()].sort()).toEqual([
      'scripts/task-helper.mjs',
      'templates/claude.md',
      'templates/codex.md',
    ]);
    expect(basic.files.get('scripts/task-helper.mjs')?.path).toBe(
      'presets/basic/scripts/task-helper.mjs',
    );
    const research = await load(TEAM_A, 'research');
    expect(research.unsupported).toEqual([]);
    expect(presetDefaults(research).hooks).toEqual([]);
    const minimal = await load(TEAM_B, 'minimal');
    expect(minimal.unsupported).toEqual([
      expect.objectContaining({ kind: 'hook', id: 'pi-start' }),
    ]);
    expect(presetDefaults(minimal).hooks).toEqual(['session-note']);
  });

  it.each([
    [
      'a duplicate preset ID',
      'harness-registry.json',
      (j: Record<string, unknown>) => {
        const presets = j.presets as unknown[];
        j.presets = [...presets, presets[0]];
      },
      '중복',
    ],
    [
      'a manifest ID that differs from the catalog',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => (j.id = 'other'),
      '카탈로그 ID',
    ],
    [
      'a duplicate file ID',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => {
        const files = j.files as unknown[];
        j.files = [
          ...files,
          { ...(files[0] as object), destination: { root: 'scripts', path: 'b.mjs' } },
        ];
      },
      'files의 ID가 중복',
    ],
    [
      'guidance for an agent that is not declared',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => (j.agents = ['claude']),
      'agents에 선언되지 않았습니다',
    ],
    [
      'a missing source file',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => {
        j.files = [
          { id: 'x', source: 'scripts/none.mjs', destination: { root: 'scripts', path: 'x' } },
        ];
      },
      '파일이 없습니다',
    ],
    [
      'a source outside the manifest folder',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => {
        j.files = [
          {
            id: 'x',
            source: '../research/hooks/task-start.mjs',
            destination: { root: 'scripts', path: 'x' },
          },
        ];
      },
      '벗어나거나',
    ],
    [
      'a destination that escapes',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => {
        j.files = [
          {
            id: 'x',
            source: 'scripts/task-helper.mjs',
            destination: { root: 'scripts', path: '../../etc/x' },
          },
        ];
      },
      'destination.path',
    ],
    [
      'an invalid default path',
      'presets/basic/harness-preset.json',
      (j: Record<string, unknown>) => {
        j.defaults = { paths: { instructions: '/abs' }, database: false };
      },
      'defaults.paths',
    ],
  ])('rejects %s before any change', async (_name, file, change, message) => {
    const root = copy(TEAM_A);
    edit(join(root, file), change);
    const errors = await errorsOf(
      (async () => {
        for (const entry of await readRegistry(root)) await loadPreset(root, entry);
      })(),
    );
    expect(errors).toContain(message);
  });

  it('rejects templates with unknown variables or expressions', async () => {
    const root = copy(TEAM_A);
    writeFileSync(join(root, 'presets/basic/templates/claude.md'), '{{ process.env.HOME }}');
    expect(await errorsOf(load(root, 'basic'))).toContain('지원하지 않는 템플릿 변수');
  });

  // Creating links needs extra rights on Windows.
  it.runIf(process.platform !== 'win32')(
    'rejects source files reached through a link',
    async () => {
      const root = copy(TEAM_A);
      const target = join(root, 'presets/basic/scripts/task-helper.mjs');
      unlinkSync(target);
      symlinkSync('/etc/hostname', target);
      expect(await errorsOf(load(root, 'basic'))).toContain('심볼릭 링크');
    },
  );
});

describe('templates', () => {
  it('fills in only created paths and refuses variables for paths that are off', () => {
    const text = '- `{{paths.instructions}}/` `{{paths.references}}/`';
    expect(renderTemplate(text, { instructions: '작업', references: 'docs' })).toEqual({
      ok: true,
      text: '- `작업/` `docs/`',
    });
    expect(renderTemplate(text, { instructions: '작업' }).ok).toBe(false);
  });

  it('fails the preset plan before any change when a template needs a path that is off', async () => {
    const research = await load(TEAM_A, 'research');
    const choice = choose(research, ['claude']);
    expect(() =>
      presetSpecs({ ...choice, selection: { ...choice.selection, references: undefined } }),
    ).toThrow(PresetPlanError);
  });
});

describe('fetching remote repositories', () => {
  it('accepts only plain HTTPS URLs', () => {
    expect(checkRemoteUrl('https://github.com/o/r.git')).toBeUndefined();
    expect(checkRemoteUrl('http://github.com/o/r.git')).toBeDefined();
    expect(checkRemoteUrl('https://user:token@github.com/o/r.git')).toBeDefined();
    expect(checkRemoteUrl('git@github.com:o/r.git')).toBeDefined();
    expect(checkRemoteUrl('file:///tmp/x')).toBeDefined();
  });

  it('resolves the default branch, a tag or a commit and checks out exactly that commit', async () => {
    const repo = gitRepo(TEAM_B);
    for (const ref of [undefined, 'main', 'v1', repo.commit]) {
      const fetched = await fetchGitRepository(repo.url, ref, { allowFileUrls: true });
      try {
        expect(fetched.commit).toBe(repo.commit);
        expect((await readRegistry(fetched.dir)).map((entry) => entry.id)).toEqual(['minimal']);
      } finally {
        await fetched.cleanup();
      }
      expect(existsSync(fetched.dir)).toBe(false);
    }
  });

  it('reports unknown refs and size limits, leaving no temporary files', async () => {
    const repo = gitRepo(TEAM_A);
    // Other test files fetch into the shared temporary folder at the same time, so look at our own.
    const own = temp();
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, own);
    try {
      expect(tmpdir()).toBe(own);
      await expect(fetchGitRepository(repo.url, 'nope', { allowFileUrls: true })).rejects.toThrow(
        PresetSourceError,
      );
      await expect(
        fetchGitRepository(repo.url, undefined, { allowFileUrls: true, limits: { maxFiles: 3 } }),
      ).rejects.toThrow('파일이 너무 많습니다');
      expect(readdirSync(own)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps file contents as committed whatever core.autocrlf says', async () => {
    const repo = gitRepo(TEAM_A);
    const config = join(repo.dir, '.git', 'autocrlf.gitconfig');
    writeFileSync(config, '[core]\n\tautocrlf = true\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    const fetched = await fetchGitRepository(repo.url, undefined, { allowFileUrls: true });
    try {
      const script = 'presets/basic/scripts/task-helper.mjs';
      expect(readFileSync(join(fetched.dir, script), 'utf8')).not.toContain('\r');
    } finally {
      vi.unstubAllEnvs();
      await fetched.cleanup();
    }
  });

  // Creating links needs extra rights on Windows.
  it.runIf(process.platform !== 'win32')('checks out links as plain files', async () => {
    const source = copy(TEAM_B);
    symlinkSync('/etc/hostname', join(source, 'link'));
    const repo = gitRepo(source);
    const fetched = await fetchGitRepository(repo.url, undefined, { allowFileUrls: true });
    try {
      expect(readFileSync(join(fetched.dir, 'link'), 'utf8')).toBe(
        readlinkSync(join(repo.dir, 'link')),
      );
    } finally {
      await fetched.cleanup();
    }
  });
});

describe('initializing from presets (§11-11, 12)', () => {
  it('initializes from two repositories by different publishers without code changes', async () => {
    const repoA = gitRepo(TEAM_A);
    const repoB = gitRepo(TEAM_B);

    for (const [repo, id, agents] of [
      [repoA, 'basic', ['claude', 'codex']],
      [repoB, 'minimal', ['pi']],
    ] as const) {
      const fetched = await fetchGitRepository(repo.url, undefined, { allowFileUrls: true });
      try {
        const preset = await load(fetched.dir, id);
        const root = temp();
        await initialize(root, choose(preset, [...agents]), {
          type: 'git',
          url: repo.url,
          commit: fetched.commit,
        });
        expect(existsSync(join(root, 'harness.json'))).toBe(true);
      } finally {
        await fetched.cleanup();
      }
    }
  });

  it('installs files and guidance with changed default paths from a local source', async () => {
    const root = temp();
    const preset = await load(TEAM_B, 'minimal');
    await initialize(root, choose(preset, ['pi']), { type: 'local' });

    expect(readFileSync(join(root, 'tools/harness/check.mjs'), 'utf8')).toBe(
      readFileSync(join(TEAM_B, 'harness/minimal/files/check.mjs'), 'utf8'),
    );
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('<!-- BEGIN agent-harness-initializer:preset-pi-notes -->');
    expect(agents).toContain('- 지시서는 `work/지시서/`에 있습니다.');
    expect(existsSync(join(root, 'work/지시서/README.md'))).toBe(true);
  });

  it('adds guidance only for selected agents', async () => {
    const root = temp();
    const preset = await load(TEAM_A, 'basic');
    await initialize(root, choose(preset, ['claude']), { type: 'local' });
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toContain('preset-claude-workflow');
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(false);
  });

  it('skips preset files when the scripts path is off and applies the rest', async () => {
    const root = temp();
    const preset = await load(TEAM_A, 'basic');
    const choice = choose(preset, ['codex']);
    const plan = await initialize(
      root,
      { ...choice, selection: { ...choice.selection, scripts: undefined } },
      { type: 'local' },
    );
    expect(plan.changes.find((c) => c.spec.id === 'preset-file-task-helper')).toMatchObject({
      action: 'skip',
    });
    expect(existsSync(join(root, '.scripts'))).toBe(false);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('preset-codex-workflow');
  });

  it('records selections and hashes, never install results, paths or credentials', async () => {
    const root = temp();
    const repo = gitRepo(TEAM_A);
    const fetched = await fetchGitRepository(repo.url, 'v1', { allowFileUrls: true });
    try {
      const preset = await load(fetched.dir, 'basic');
      await initialize(root, choose(preset, ['claude']), {
        type: 'git',
        url: repo.url,
        ref: 'v1',
        commit: fetched.commit,
      });
    } finally {
      await fetched.cleanup();
    }

    const config = JSON.parse(readFileSync(join(root, 'harness.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(config).toEqual({
      schemaVersion: 1,
      source: { type: 'git', url: repo.url, ref: 'v1' },
      preset: 'basic',
      paths: {
        instructions: 'instructions',
        references: 'references',
        output: '.output',
        scripts: '.scripts',
      },
      database: true,
      agents: ['claude'],
      skills: [],
      hooks: [],
    });

    const lockText = readFileSync(join(root, 'harness.lock.json'), 'utf8');
    const lock = JSON.parse(lockText) as Record<string, unknown>;
    expect(lock.source).toEqual({ type: 'git', url: repo.url, commit: repo.commit });
    expect(lock.preset).toMatchObject({
      id: 'basic',
      version: '1.0.0',
      manifest: 'presets/basic/harness-preset.json',
    });
    expect(lock.files).toEqual([
      {
        id: 'task-helper',
        source: 'presets/basic/scripts/task-helper.mjs',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
        destination: '.scripts/task-helper.mjs',
      },
    ]);
    expect(lock.guidance).toEqual([expect.objectContaining({ id: 'claude-workflow' })]);
    for (const text of [lockText, readFileSync(join(root, 'harness.json'), 'utf8')]) {
      expect(text).not.toContain(root);
      expect(text).not.toMatch(/"(outcome|installed|status|result)"/);
    }
  });

  it('stores no local source path', async () => {
    const root = temp();
    await initialize(root, choose(await load(TEAM_B, 'minimal'), ['pi']), { type: 'local' });
    const text =
      readFileSync(join(root, 'harness.json'), 'utf8') +
      readFileSync(join(root, 'harness.lock.json'), 'utf8');
    expect(text).not.toContain(TEAM_B);
    expect(JSON.parse(readFileSync(join(root, 'harness.lock.json'), 'utf8'))).toMatchObject({
      source: { type: 'local' },
    });
  });

  it('shows user changes to installed files on read-only verification', async () => {
    const root = temp();
    await initialize(root, choose(await load(TEAM_B, 'minimal'), ['pi']), { type: 'local' });
    const lock = readFileSync(join(root, 'harness.lock.json'), 'utf8');
    expect(await verifyLock(root, lock)).toEqual({
      files: [{ id: 'check', path: 'tools/harness/check.mjs', status: 'ok' }],
    });

    writeFileSync(join(root, 'tools/harness/check.mjs'), 'changed');
    const before = readFileSync(join(root, 'tools/harness/check.mjs'));
    expect((await verifyLock(root, lock)).files[0]?.status).toBe('modified');
    expect(readFileSync(join(root, 'tools/harness/check.mjs')).equals(before)).toBe(true);

    rmSync(join(root, 'tools/harness/check.mjs'));
    expect((await verifyLock(root, lock)).files[0]?.status).toBe('missing');
  });

  it('works with the built-in preset and writes no settings without agents', async () => {
    const root = temp();
    await initialize(root, choose(BUILTIN_PRESET, ['claude']), { type: 'builtin' });
    expect(JSON.parse(readFileSync(join(root, 'harness.json'), 'utf8'))).toMatchObject({
      source: { type: 'builtin' },
      preset: 'default',
    });
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(true);

    const bare = temp();
    await initialize(bare, choose(BUILTIN_PRESET, []), { type: 'builtin' });
    expect(existsSync(join(bare, 'harness.json'))).toBe(false);
    expect(existsSync(join(bare, 'harness.lock.json'))).toBe(false);
  });

  it('never changes the selected agents', async () => {
    const preset = await load(TEAM_B, 'minimal');
    const choice = choose(preset, ['claude']);
    expect(choice.agents).toEqual(['claude']);
    // minimal targets pi only, so nothing preset-specific lands for claude.
    expect(presetSpecs(choice).some((spec) => spec.id.startsWith('preset-guidance'))).toBe(false);
  });
});
