import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App.js';
import { buildInitialization } from '../src/app/initialize.js';
import { HISTORY_FILE } from '../src/apply/history.js';
import {
  resolveExternal,
  runSession,
  startSession,
  writeStoredPlan,
} from '../src/apply/session.js';
import { readInstallation } from '../src/collect/hook-state.js';
import { type LoadedPreset, loadPreset, readRegistry } from '../src/collect/preset/repository.js';
import { readProjectState } from '../src/collect/project-state.js';
import { type ManagedSkill, type SkillState, readSkillState } from '../src/collect/skill-state.js';
import type { AgentId } from '../src/external/agents.js';
import type { Platform } from '../src/external/process.js';
import { SKILLS_LOCK_FILE, installSkill, skillRemoveCommand } from '../src/external/skills.js';
import { planChanges } from '../src/plan/plan.js';
import { type RecordedSource, presetDefaults } from '../src/plan/preset.js';
import { type SkillTarget, skillChanges } from '../src/plan/skill-changes.js';
import { BUNDLED_PRESETS_DIR } from '../src/version.js';
import { fakeCommand, platformWith } from './fake-command.js';

/** B-002 (instruction 0020): skills after the first setup. */

vi.setConfig({ testTimeout: 30_000 });

/**
 * Behaves like skills 1.10.0 as observed on 2026-12-29: `add` overwrites,
 * `remove` clears every agent folder and exits 0 even when it could not
 * delete; with `--agent` it keeps the shared copy and the lock entry while
 * another installed agent reads it. `list` compares with the lock.
 * FAKE_MODE: `stuck` leaves folders behind, `offline` fails everything.
 */
const FAKE_NPX = `
const fs = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\\n');
if (process.env.FAKE_MODE === 'offline') { console.error('getaddrinfo ENOTFOUND registry'); process.exit(1); }
const all = (flag) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
const names = all('--skill');
const dirs = [...new Set(all('--agent').map((a) => (a === 'claude-code' ? '.claude/skills' : '.agents/skills')))];
const lock = fs.existsSync('skills-lock.json') ? JSON.parse(fs.readFileSync('skills-lock.json', 'utf8')) : { version: 2, skills: {} };
const save = () => fs.writeFileSync('skills-lock.json', JSON.stringify(lock));
const text = (n) => '---\\nname: ' + n + '\\n---\\n';
if (args[2] === 'add') {
  const picked = names.length > 0 ? names : ['picked'];
  for (const n of picked) {
    for (const d of dirs) { fs.mkdirSync(join(d, n), { recursive: true }); fs.writeFileSync(join(d, n, 'SKILL.md'), text(n)); }
    lock.skills[n] = { source: args[3], sourceType: 'github', commit: 'a'.repeat(40) };
  }
  save();
  if (args.includes('--json')) console.log(JSON.stringify(picked.map((name) => ({ name, status: 'installed', source: args[3], hash: 'h', agents: [] }))));
} else if (args[2] === 'remove') {
  for (const n of names) {
    if (process.env.FAKE_MODE === 'stuck') console.log('\\u001b[33m▲\\u001b[39m  Could not remove skill: EACCES');
    else for (const d of dirs.length > 0 ? ['.claude/skills'] : ['.claude/skills', '.agents/skills', '.windsurf/skills', '.tabnine/agent/skills']) fs.rmSync(join(d, n), { recursive: true, force: true });
    if (dirs.length === 0) delete lock.skills[n];
  }
  save();
  console.log('◆  Successfully removed ' + names.length + ' skill(s)');
} else {
  console.log(JSON.stringify(Object.keys(lock.skills).map((name) => {
    const file = ['.agents/skills', '.claude/skills'].map((d) => join(d, name, 'SKILL.md')).find((f) => fs.existsSync(f));
    return { name, status: file && fs.readFileSync(file, 'utf8') !== text(name) ? 'modified' : 'tracked' };
  })));
}
`;

const ENTER = '\r';
const AGENTS: readonly AgentId[] = ['claude', 'codex'];
const SKILLS = [
  { id: 'one', source: 'team/one', names: ['alpha', 'beta'], selected: false },
  { id: 'two', source: 'https://github.com/Team/Two.git', names: ['gamma'], selected: false },
  { id: 'pick', source: 'team/pick', selected: false },
];

let dir: string;
let root: string;
let repo: string;
let log: string;
let platform: Platform;

async function writeRepo(skills: readonly object[] = SKILLS) {
  await mkdir(join(repo, 'p'), { recursive: true });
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
      skills,
      hooks: [],
      files: [],
      guidance: [],
      referenceLinks: [],
    }),
  );
}

async function load(from = repo, id = 'p'): Promise<LoadedPreset> {
  const entry = (await readRegistry(from)).find((item) => item.id === id);
  if (entry === undefined) throw new Error('no preset');
  return loadPreset(from, entry);
}

async function initialize(
  skills: readonly string[],
  options: { preset?: LoadedPreset; source?: RecordedSource; agents?: readonly AgentId[] } = {},
) {
  const preset = options.preset ?? (await load());
  const build = await buildInitialization(root, {
    preset,
    source: options.source ?? { type: 'local' },
    ...presetDefaults(preset),
    agents: options.agents ?? AGENTS,
    hooks: [],
    skills,
  });
  const stored = await startSession(await planChanges(root, build.specs), {
    applyId: 'first',
    history: build.history,
    skills: build.skillRequests,
  });
  return runSession(root, stored, {
    skills: {
      platform,
      // The picker of a request without names, without a terminal.
      interactiveRunner: async (file, args, options) => {
        const { runProcess } = await import('../src/external/process.js');
        const result = await runProcess(file, args, options);
        return { code: result.code, signal: null };
      },
    },
  });
}

const read = (path: string) => readFile(join(root, path), 'utf8');
const json = async (path: string) => JSON.parse(await read(path)) as Record<string, unknown>;
const exists = (path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );
const calls = async () =>
  (await readFile(log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as string[]);
const history = async () =>
  (await read(HISTORY_FILE))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

async function skillState(preset?: LoadedPreset): Promise<SkillState> {
  const installation = await readInstallation(root, await json('harness.json'));
  if ('error' in installation) throw new Error(installation.error);
  const state = await readSkillState(root, installation, preset, { platform });
  if ('error' in state) throw new Error(state.error);
  return state;
}

async function skill(id: string, preset?: LoadedPreset): Promise<ManagedSkill> {
  const found = (await skillState(preset)).skills.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no skill ${id}`);
  return found;
}

async function start(targets: Readonly<Record<string, SkillTarget>>, preset?: LoadedPreset) {
  const changes = await skillChanges(
    root,
    await skillState(preset),
    new Map(Object.entries(targets)),
  );
  const stored = await startSession(await planChanges(root, changes.specs), {
    applyId: 'second',
    skills: changes.installs,
    skillRemovals: changes.removals,
    purpose: 'skills',
  });
  return { changes, stored };
}

async function change(targets: Readonly<Record<string, SkillTarget>>, preset?: LoadedPreset) {
  const { changes, stored } = await start(targets, preset);
  return { changes, result: await runSession(root, stored, { skills: { platform } }) };
}

async function conflicts(): Promise<number> {
  const state = await readProjectState(root);
  if (state.kind !== 'initialized') throw new Error(state.kind);
  return state.verification.conflicts;
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ahi-skill-changes-')));
  root = join(dir, '내 프로젝트 dir');
  repo = join(dir, 'repo');
  log = join(dir, 'calls.log');
  const bin = join(dir, 'bin');
  for (const path of [root, repo, bin]) await mkdir(path);
  await writeFile(log, '');
  await writeRepo();
  fakeCommand(bin, 'npx', FAKE_NPX);
  vi.stubEnv('FAKE_LOG', log);
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
  platform = platformWith(bin);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('skill changes', () => {
  it('adds skills and removing them restores the settings and guidance', async () => {
    await initialize([]);
    const files = ['CLAUDE.md', 'AGENTS.md', 'harness.json', 'harness.lock.json'];
    const before = await Promise.all(files.map(read));

    const added = await change({ one: 'install', two: 'install' }, await load());
    expect(added.result.complete).toBe(true);
    expect((await json('harness.json')).skills).toEqual(['one', 'two']);
    expect((await json('harness.lock.json')).skills).toEqual([
      { id: 'one', source: 'team/one', names: ['alpha', 'beta'], revision: null },
      { id: 'two', source: SKILLS[1]?.source, names: ['gamma'], revision: null },
    ]);
    expect(await read('CLAUDE.md')).toContain(
      '## 설치한 skills\n\n- team/one (alpha, beta): `skills-lock.json` (Claude, Codex)',
    );
    expect(await read('AGENTS.md')).toContain('- skills: `skills-lock.json`\n');
    expect(await conflicts()).toBe(0);

    // No preset needed. A source written differently is still the same one.
    const state = await skillState();
    expect(state.skills.map((item) => item.parts.map((part) => part.status))).toEqual([
      ['ok', 'ok'],
      ['ok'],
    ]);
    const removed = await change({ one: 'remove', two: 'remove' });
    expect(removed.result.complete).toBe(true);
    expect((await calls()).at(-2)).toEqual(
      '--yes skills@1.10.0 remove --skill alpha --skill beta --yes'.split(' '),
    );
    expect(await exists('.claude/skills/alpha')).toBe(false);
    expect(await exists('.agents/skills/gamma')).toBe(false);
    expect(await Promise.all(files.map(read))).toEqual(before);
    expect(await conflicts()).toBe(0);
    expect((await history()).slice(-3)).toMatchObject([
      { kind: 'skill-removed', id: 'one', name: 'alpha', source: 'team/one' },
      { kind: 'skill-removed', id: 'one', name: 'beta' },
      { kind: 'skill-removed', id: 'two', name: 'gamma' },
    ]);
  });

  it('removes only the chosen skill, not what others have', async () => {
    await initialize(['one', 'two']);
    await mkdir(join(root, '.windsurf/skills/own'), { recursive: true });
    await mkdir(join(root, '.claude/skills/own'), { recursive: true });
    await change({ one: 'remove' });
    expect(await exists('.windsurf/skills/own')).toBe(true);
    expect(await exists('.claude/skills/own')).toBe(true);
    expect(await exists('.claude/skills/gamma/SKILL.md')).toBe(true);
    expect(await read('CLAUDE.md')).not.toContain('team/one');
    expect(await read('CLAUDE.md')).toContain('Team/Two.git (gamma)');
    expect(await read('CLAUDE.md')).toContain('- skills: `skills-lock.json`');
    expect((await json('harness.json')).skills).toEqual(['two']);
    expect(await conflicts()).toBe(0);
  });

  it('keeps a copy of an edited skill, and never installs over it', async () => {
    await initialize(['one']);
    await writeFile(join(root, '.claude/skills/alpha/SKILL.md'), 'edited');
    const found = await skill('one');
    expect(found.parts[0]).toEqual({ name: 'alpha', status: 'modified' });
    expect(found.noInstall).toContain('alpha');
    const { changes } = await change({ one: 'remove' });
    expect(changes.modified).toEqual(['alpha']);
    const [backup] = (await import('node:fs'))
      .globSync('.harness/backups/*/.claude/skills/alpha/SKILL.md', { cwd: root })
      .map(String);
    expect(await read(backup ?? '')).toBe('edited');
  });

  it("never overwrites or removes the user's skill of the same name", async () => {
    await mkdir(join(root, '.claude/skills/gamma'), { recursive: true });
    await writeFile(join(root, '.claude/skills/gamma/SKILL.md'), 'mine');
    // The first setup is guarded too.
    const first = await initialize(['two']);
    expect(first.complete).toBe(false);
    expect(first.stored.external[0]?.message).toContain('덮어쓰지 않았습니다: gamma');
    expect(await calls().catch(() => [])).toEqual([]);
    await writeStoredPlan(root, resolveExternal(first.stored, 'two', 'skip'));

    const found = await skill('two', await load());
    expect(found.parts).toEqual([{ name: 'gamma', status: 'foreign' }]);
    expect(found.noInstall).toContain('gamma');
    const { changes, result } = await change({ two: 'remove' });
    expect(changes).toMatchObject({ removals: [], kept: ['gamma'] });
    expect(result.complete).toBe(true);
    expect(await read('.claude/skills/gamma/SKILL.md')).toBe('mine');
    expect((await json('harness.json')).skills).toEqual([]);
  });

  it('treats a skill replaced from another source as foreign', async () => {
    await initialize(['two']);
    await writeFile(
      join(root, SKILLS_LOCK_FILE),
      JSON.stringify({ skills: { gamma: { source: 'someone/else', sourceType: 'github' } } }),
    );
    expect((await skill('two')).parts[0]?.status).toBe('foreign');
  });

  it('refuses to remove a skill that an agent outside the harness also has', async () => {
    await initialize(['two']);
    await mkdir(join(root, '.windsurf/skills'), { recursive: true });
    await symlink('../../.agents/skills/gamma', join(root, '.windsurf/skills/gamma'), 'junction');
    expect((await skill('two')).noRemove).toContain('.windsurf/skills/gamma');
    await expect(start({ two: 'remove' })).rejects.toThrow('.windsurf/skills/gamma');
    await rm(join(root, '.windsurf'), { recursive: true });

    // Made by the user between the review and the removal.
    const { stored } = await start({ two: 'remove' });
    await mkdir(join(root, '.tabnine/agent/skills/gamma'), { recursive: true });
    const late = await runSession(root, stored, { skills: { platform } });
    expect(late.stored.external[0]?.message).toContain('.tabnine/agent/skills/gamma');
    expect(await exists('.tabnine/agent/skills/gamma')).toBe(true);
    expect(await exists('.claude/skills/gamma')).toBe(true);

    // The shared copy, for a harness with Claude only.
    await rm(root, { recursive: true });
    await mkdir(root);
    await initialize(['two'], { agents: ['claude'] });
    expect((await skill('two')).noRemove).toBeUndefined();
    await cp(join(root, '.claude/skills'), join(root, '.agents/skills'), { recursive: true });
    expect((await skill('two')).noRemove).toContain('.agents/skills/gamma');
  });

  it('keeps a name that another installed entry also has', async () => {
    await writeRepo([
      { id: 'one', source: 'team/x', names: ['alpha', 'beta'], selected: false },
      { id: 'two', source: 'team/x', names: ['beta'], selected: false },
    ]);
    await initialize(['one', 'two']);
    const { changes } = await change({ one: 'remove' });
    expect(changes.removals.map((item) => item.names)).toEqual([['alpha']]);
    expect(await exists('.claude/skills/beta')).toBe(true);
  });

  it('finds the names of an older or interactive install in the history or preset', async () => {
    await initialize(['one', 'pick']);
    const lock = (await json('harness.lock.json')) as { skills: Record<string, unknown>[] };
    for (const entry of lock.skills) delete entry.names;
    await writeFile(join(root, 'harness.lock.json'), JSON.stringify(lock));
    expect((await skill('one')).names).toEqual(['alpha', 'beta']);
    expect((await skill('pick')).names).toEqual(['picked']);

    // A clone has no history: the preset still knows one of them.
    await rm(join(root, '.harness'), { recursive: true });
    expect((await skill('one')).noRemove).toContain('알 수 없습니다');
    expect((await skill('one', await load())).names).toEqual(['alpha', 'beta']);
    expect((await skill('pick', await load())).noRemove).toContain('알 수 없습니다');
  });

  it('installs a missing skill again without the preset', async () => {
    await initialize(['two']);
    for (const path of ['.claude/skills', '.agents/skills', SKILLS_LOCK_FILE]) {
      await rm(join(root, path), { recursive: true });
    }
    expect((await skill('two')).parts[0]?.status).toBe('missing');
    const before = await read('harness.lock.json');
    expect((await change({ two: 'install' })).result.complete).toBe(true);
    expect((await skill('two')).parts[0]?.status).toBe('ok');
    expect(await read('harness.lock.json')).toBe(before);
  });

  it('does not believe exit code 0: a failed removal is kept and retried', async () => {
    await initialize(['two']);
    vi.stubEnv('FAKE_MODE', 'stuck');
    const { result } = await change({ two: 'remove' });
    expect(result.complete).toBe(false);
    expect(result.stored.external[0]).toMatchObject({ kind: 'skill-removal', status: 'failed' });
    expect(result.stored.external[0]?.message).toContain('Could not remove skill: EACCES');
    expect((await history()).some((entry) => entry.kind === 'skill-removed')).toBe(false);

    vi.stubEnv('FAKE_MODE', '');
    const state = await readProjectState(root);
    if (state.kind !== 'interrupted') throw new Error(state.kind);
    const again = await runSession(root, state.plan, { skills: { platform } });
    expect(again.complete).toBe(true);
    expect(await exists('.claude/skills/gamma')).toBe(false);
    expect(await conflicts()).toBe(0);
  });

  it('asks about a removal that was cut off, and repeating it is harmless', async () => {
    await initialize(['two']);
    const { stored } = await start({ two: 'remove' });
    const cut = {
      ...stored,
      external: stored.external.map((item) => ({ ...item, status: 'running' as const })),
    };
    await writeStoredPlan(root, cut);
    await expect(runSession(root, cut, { skills: { platform } })).rejects.toThrow('two');
    const retry = resolveExternal(cut, 'two', 'retry');
    expect((await runSession(root, retry, { skills: { platform } })).complete).toBe(true);
    const count = (await calls()).length;
    expect((await runSession(root, retry, { skills: { platform } })).complete).toBe(true);
    expect(await calls()).toHaveLength(count);
  });

  it('refuses names the CLI could read as something else', async () => {
    const request = { id: 'x', source: 'a/b', agents: AGENTS, scope: 'project' as const };
    for (const name of ['*', 'owner/repo', '--all', 'Foo Bar', '']) {
      expect(skillRemoveCommand({ ...request, names: [name] })).toHaveProperty('error');
    }
    expect(skillRemoveCommand(request)).toHaveProperty('error');
    // Reinstalling from the same source is not a conflict.
    const same = { ...request, names: ['alpha'] };
    expect((await installSkill(same, { root, platform })).status).toBe('installed');
    expect((await installSkill(same, { root, platform })).status).toBe('installed');
  });
});

type Rendered = ReturnType<typeof render>;

async function until(app: Rendered, text: string): Promise<string> {
  let frame = '';
  await vi.waitFor(
    () => {
      frame = app.lastFrame() ?? '';
      expect(frame).toContain(text);
    },
    { timeout: 10_000, interval: 15 },
  );
  // Input handlers attach in effects after the frame is drawn.
  await new Promise((resolve) => setTimeout(resolve, 40));
  return frame;
}

async function press(app: Rendered, ...keys: string[]): Promise<void> {
  for (const key of keys) {
    app.stdin.write(key);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

describe('skill screens', () => {
  it('adds a skill of a default preset, then removes it', async () => {
    const preset = await load(BUNDLED_PRESETS_DIR, 'basic');
    await initialize([], { preset, source: { type: 'builtin' } });
    const app = render(<App cwd={root} skillOptions={{ platform }} />);
    await until(app, 'lock과 일치합니다');
    await press(app, 's');
    expect(await until(app, '[설치 안 됨] find-skills')).toContain('add vercel-labs/skills');
    expect(await calls().catch(() => [])).toEqual([]);
    await press(app, 'd');
    await until(app, '설치하지 않은 skill입니다.');
    await press(app, ' ', ENTER);
    expect(await until(app, '변경 계획 검토')).toContain('- skill find-skills: npx');
    await press(app, ENTER);
    expect(await until(app, 'skill 변경을 마쳤습니다.')).toContain('find-skills: 설치됨');
    app.unmount();

    await writeFile(join(root, '.claude/skills/find-skills/SKILL.md'), 'edited');
    const again = render(<App cwd={root} skillOptions={{ platform }} />);
    await until(again, 'lock과 일치합니다');
    await press(again, 's');
    await until(again, '설치 후 수정됨');
    await press(again, ' ');
    await until(again, '이미 설치되어 있습니다.');
    await press(again, 'd', ENTER);
    const review = await until(again, '변경 계획 검토');
    expect(review).toContain('설치 후 수정한 skill도 삭제합니다: find-skills');
    expect(review).toContain('- skill find-skills 제거: npx');
    await press(again, ENTER);
    expect(await until(again, 'skill 변경을 마쳤습니다.')).toContain('find-skills: 제거됨');
    again.unmount();
    expect(await exists('.claude/skills/find-skills')).toBe(false);
    expect(await conflicts()).toBe(0);
  });

  it('lets the user give up a change that keeps failing', async () => {
    await initialize([]);
    const { stored } = await start({ two: 'install' }, await load());
    vi.stubEnv('FAKE_MODE', 'offline');
    expect((await runSession(root, stored, { skills: { platform } })).complete).toBe(false);
    const app = render(<App cwd={root} skillOptions={{ platform }} />);
    await until(app, 'skill two: failed');
    await press(app, 's');
    await until(app, '이미 초기 설정을 마친 프로젝트입니다');
    app.unmount();
    expect((await skill('two')).parts[0]?.status).toBe('missing');
  });

  it('manages a local preset without its folder, and changes nothing when left', async () => {
    await initialize(['two']);
    const files = ['harness.json', 'harness.lock.json', 'CLAUDE.md', SKILLS_LOCK_FILE];
    const before = await Promise.all(files.map(read));
    const app = render(<App cwd={root} skillOptions={{ platform }} />);
    await until(app, 'lock과 일치합니다');
    await press(app, 's');
    await until(app, '새 skill을 추가하려면');
    await press(app, 'r');
    expect(await until(app, '[설치됨] two')).not.toContain('team/one');
    await press(app, 'd', ENTER);
    await until(app, '변경 계획 검토');
    await press(app, 'q');
    app.unmount();
    expect(await Promise.all(files.map(read))).toEqual(before);
  });

  it('says why when the skills CLI cannot be asked', async () => {
    const preset = await load(BUNDLED_PRESETS_DIR, 'basic');
    await initialize(['find-skills'], { preset, source: { type: 'builtin' } });
    vi.stubEnv('FAKE_MODE', 'offline');
    const app = render(<App cwd={root} skillOptions={{ platform }} />);
    await until(app, 'lock과 일치합니다');
    await press(app, 's');
    expect(await until(app, 'skill을 관리할 수 없습니다')).toContain('ENOTFOUND');
    app.unmount();
  });
});
