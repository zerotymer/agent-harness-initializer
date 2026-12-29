import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_FILE, appendHistory, skillHistory } from '../src/apply/history.js';
import type { InteractiveRunner, Platform, Runner } from '../src/external/process.js';
import {
  SKILLS_CLI,
  type SkillRequest,
  displayCommand,
  installSkill,
  installSkills,
  npxEnvironment,
  skillCommand,
  skillTargets,
} from '../src/external/skills.js';
import { fakeCommand, platformWith } from './fake-command.js';

/**
 * A stand-in for `npx` that behaves like `skills add` for a few sources and
 * records its arguments and working directory. No network.
 */
const FAKE_NPX = `
const { appendFileSync, readFileSync, writeFileSync, existsSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), args }) + '\\n');
const source = args[3];
const names = args.flatMap((a, i) => (a === '--skill' ? [args[i + 1]] : []));
const agents = args.flatMap((a, i) => (a === '--agent' ? [args[i + 1]] : []));
const json = args.includes('--json');
const ok = (name) => ({ name, status: 'installed', source, ref: null, hash: 'h-' + name,
  path: '.agents/skills/' + name, scope: args.includes('--global') ? 'global' : 'project', agents });
if (source === 'net/repo') { console.error('fatal: unable to access: Could not resolve host: github.com'); process.exit(1); }
if (source === 'crash/repo') { console.error('boom'); process.exit(2); }
if (source === 'partial/repo') {
  console.log(JSON.stringify([ok(names[0]), { name: names[1], status: 'skipped', reason: 'No matching skill found in source' }]));
  process.exit(1);
}
if (source === 'interactive/repo') {
  const lock = existsSync('skills-lock.json') ? JSON.parse(readFileSync('skills-lock.json', 'utf8')) : { version: 1, skills: {} };
  lock.skills.picked = { source, commit: 'c'.repeat(40) };
  writeFileSync('skills-lock.json', JSON.stringify(lock));
  process.exit(0);
}
if (source === 'cancel/repo') process.exit(0);
if (!args.includes('--global')) {
  const lock = { version: 2, skills: Object.fromEntries(names.map((n) => [n, { source, commit: 'a'.repeat(40) }])) };
  writeFileSync('skills-lock.json', JSON.stringify(lock));
}
if (json) console.log(JSON.stringify(names.map(ok)));
`;

let dir: string;
let root: string;
let log: string;
let platform: Platform;

beforeEach(async () => {
  // The real path: macOS links /var, Windows shortens names, and child processes see neither.
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ahi-skills-')));
  const bin = join(dir, 'bin');
  root = join(dir, 'project');
  log = join(dir, 'calls.log');
  await mkdir(bin);
  await mkdir(root);
  fakeCommand(bin, 'npx', FAKE_NPX);
  vi.stubEnv('FAKE_LOG', log);
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
  platform = platformWith(bin);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function calls(): Promise<{ cwd: string; args: string[] }[]> {
  const text = await readFile(log, 'utf8');
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { cwd: string; args: string[] });
}

const request = (overrides: Partial<SkillRequest> = {}): SkillRequest => ({
  id: 'team',
  source: 'ok/repo',
  names: ['alpha', 'beta'],
  agents: ['claude', 'codex'],
  scope: 'project',
  ...overrides,
});

describe('skills command', () => {
  it('maps every adapter to a skills CLI agent', () => {
    expect(skillTargets(['claude', 'antigravity', 'codex', 'pi'])).toEqual({
      targets: ['claude-code', 'antigravity', 'codex', 'pi'],
      unsupported: [],
    });
  });

  it('builds a pinned, unattended project install by default', () => {
    const built = skillCommand(request());
    expect(built).toEqual({
      interactive: false,
      args: [
        '--yes',
        SKILLS_CLI,
        'add',
        'ok/repo',
        '--skill',
        'alpha',
        '--skill',
        'beta',
        '--agent',
        'claude-code',
        '--agent',
        'codex',
        '--yes',
        '--json',
      ],
    });
    expect(SKILLS_CLI).toBe('skills@1.10.0');
  });

  it('adds --global only when chosen and goes interactive without names', () => {
    const global = skillCommand(request({ scope: 'global' }));
    expect('args' in global && global.args).toContain('--global');
    const picker = skillCommand(request({ names: undefined }));
    expect(picker).toMatchObject({ interactive: true });
    expect('args' in picker && picker.args.filter((arg) => arg === '--yes')).toHaveLength(1);
    expect('args' in picker && picker.args).not.toContain('--json');
  });

  it('rejects values that would be read as options and empty agent lists', () => {
    expect(skillCommand(request({ source: '--global' }))).toHaveProperty('error');
    expect(skillCommand(request({ names: ['-x'] }))).toHaveProperty('error');
    expect(skillCommand(request({ agents: [] }))).toHaveProperty('error');
  });

  it('shows the command with quoting for display', () => {
    expect(displayCommand(['add', 'a b', "it's"])).toBe(`npx add 'a b' 'it'\\''s'`);
  });
});

describe('installSkill', () => {
  it('runs npx in the project root and reports installed skills (SPEC §11-6)', async () => {
    const result = await installSkill(request(), { root, platform });
    expect(result.status).toBe('installed');
    expect(result.installed.map((skill) => skill.name)).toEqual(['alpha', 'beta']);
    expect(result.installed[0]).toMatchObject({
      hash: 'h-alpha',
      agents: ['claude-code', 'codex'],
    });
    expect(result.command).toContain('npx --yes skills@1.10.0 add ok/repo');
    const [call] = await calls();
    expect(call?.cwd).toBe(root);
  });

  it('tells a missing npx apart', async () => {
    const result = await installSkill(request(), {
      root,
      platform: platformWith(join(dir, 'none')),
    });
    expect(result).toMatchObject({ status: 'failed', failure: 'npx-missing' });
  });

  it('tells a network error apart from a failing command', async () => {
    const network = await installSkill(request({ source: 'net/repo' }), { root, platform });
    expect(network).toMatchObject({ status: 'failed', failure: 'network' });
    const crash = await installSkill(request({ source: 'crash/repo' }), { root, platform });
    expect(crash).toMatchObject({ status: 'failed', failure: 'command', message: 'boom' });
  });

  it('reports a partial install as failed but keeps what was installed', async () => {
    const result = await installSkill(request({ source: 'partial/repo' }), { root, platform });
    expect(result.status).toBe('failed');
    expect(result.installed.map((skill) => skill.name)).toEqual(['alpha']);
    expect(result.notInstalled).toEqual([
      { name: 'beta', reason: 'No matching skill found in source' },
    ]);
  });

  it('reports a timeout without throwing', async () => {
    const runner: Runner = () =>
      Promise.resolve({ code: null, stdout: '', stderr: '', timedOut: true });
    const result = await installSkill(request(), { root, platform, runner });
    expect(result).toMatchObject({ status: 'failed', failure: 'command' });
  });

  it('hands the terminal over for the interactive picker and takes it back', async () => {
    const order: string[] = [];
    const result = await installSkill(request({ source: 'interactive/repo', names: undefined }), {
      root,
      platform,
      beforeInteractive: () => {
        order.push('release');
      },
      afterInteractive: () => {
        order.push('restore');
      },
    });
    expect(order).toEqual(['release', 'restore']);
    expect(result).toMatchObject({
      status: 'installed',
      installed: [{ name: 'picked', commit: 'c'.repeat(40) }],
    });
  });

  it('treats an interactive run that changed nothing as cancelled', async () => {
    const result = await installSkill(request({ source: 'cancel/repo', names: undefined }), {
      root,
      platform,
    });
    expect(result.status).toBe('cancelled');
  });

  it('treats Ctrl+C as cancelled and still restores the terminal', async () => {
    let restored = false;
    const interactiveRunner: InteractiveRunner = () =>
      Promise.resolve({ code: null, signal: 'SIGINT' });
    const result = await installSkill(request({ names: undefined }), {
      root,
      platform,
      interactiveRunner,
      afterInteractive: () => {
        restored = true;
      },
    });
    expect(result.status).toBe('cancelled');
    expect(restored).toBe(true);
  });

  it('keeps going after a failure', async () => {
    const results = await installSkills(
      [request({ id: 'a', source: 'crash/repo' }), request({ id: 'b' })],
      { root, platform },
    );
    expect(results.map((result) => result.status)).toEqual(['failed', 'installed']);
  });
});

describe('install history', () => {
  it('appends installed skills to .harness/history.jsonl', async () => {
    const results = await installSkills(
      [request({ id: 'a' }), request({ id: 'b', source: 'partial/repo', names: ['gamma', 'x'] })],
      { root, platform },
    );
    const now = new Date('2026-12-03T00:00:00Z');
    const sources = new Map([
      ['a', 'ok/repo'],
      ['b', 'partial/repo'],
    ]);
    await appendHistory(root, skillHistory(results, sources, now));
    await appendHistory(root, skillHistory(results.slice(0, 1), sources, now));
    const lines = (await readFile(join(root, HISTORY_FILE), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(5);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      time: '2026-12-03T00:00:00.000Z',
      kind: 'skill',
      id: 'a',
      name: 'alpha',
      source: 'ok/repo',
      scope: 'project',
      agents: ['claude-code', 'codex'],
      ref: null,
      commit: 'a'.repeat(40),
      hash: 'h-alpha',
      via: 'skills@1.10.0',
    });
    expect(lines.map((line) => (JSON.parse(line) as { name: string }).name)).toEqual([
      'alpha',
      'beta',
      'gamma',
      'alpha',
      'beta',
    ]);
  });

  it('writes nothing for failures and refuses a symlinked .harness', async () => {
    await appendHistory(root, []);
    await expect(readFile(join(root, HISTORY_FILE))).rejects.toThrow();
    await mkdir(join(dir, 'elsewhere'));
    await symlink(join(dir, 'elsewhere'), join(root, '.harness'));
    const entries = skillHistory(await installSkills([request()], { root, platform }), new Map());
    await expect(appendHistory(root, entries)).rejects.toThrow(/심볼릭 링크/);
  });
});

describe('environment for npx', () => {
  it('drops the exec settings an outer npx leaves behind', () => {
    const env = npxEnvironment({
      PATH: '/bin',
      npm_config_package: '/tmp/tool.tgz',
      NPM_CONFIG_CALL: 'x',
      npm_config_cache: '/cache',
    });
    expect(env).toEqual({ PATH: '/bin', npm_config_cache: '/cache' });
  });

  it('runs the inner npx without them', async () => {
    vi.stubEnv('npm_config_package', '/tmp/outer.tgz');
    let seen: NodeJS.ProcessEnv | undefined;
    const runner: Runner = (_file, _args, options) => {
      seen = options?.env;
      return Promise.resolve({ code: 1, stdout: '', stderr: 'boom', timedOut: false });
    };
    await installSkill(request(), { root, runner, platform });
    expect(seen).toBeDefined();
    expect(seen?.npm_config_package).toBeUndefined();
    expect(seen?.PATH).toBe(process.env.PATH);
  });
});
