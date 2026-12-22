import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import { hookHistory } from '../src/apply/history.js';
import {
  type LoadedPreset,
  PresetError,
  loadPreset,
  readRegistry,
} from '../src/collect/preset/repository.js';
import type { AgentId } from '../src/external/agents.js';
import { HOOK_ADAPTERS, hookSupport } from '../src/external/hooks.js';
import { hookSpecs } from '../src/plan/hooks.js';
import { planChanges, resolveConflict } from '../src/plan/plan.js';
import { presetDefaults, presetSpecs } from '../src/plan/preset.js';
import type { PathSelection } from '../src/plan/structure.js';

/** Prints what the hook sees: HARNESS_* variables, cwd and stdin. Exits 2 when asked to. */
const DUMP = `let input = '';
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('HARNESS_')));
  console.log(JSON.stringify({ env, input }));
  process.exit(input.includes('block') ? 2 : 0);
});
`;

let dir: string;
let root: string;
let repo: string;

async function writeRepo(hooks: object[], agents: string[]): Promise<void> {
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
      agents,
      defaults: { paths: { instructions: 'work/지시서', references: 'refs' }, database: false },
      skills: [],
      hooks,
      files: [],
      guidance: [],
      referenceLinks: [],
    }),
  );
  await writeFile(join(repo, 'p', 'hooks', 'dump.mjs'), DUMP);
}

async function load(): Promise<LoadedPreset> {
  const [entry] = await readRegistry(repo);
  if (entry === undefined) throw new Error('no preset');
  return loadPreset(repo, entry);
}

const hook = (id: string, agent: string, event: string, source = 'hooks/dump.mjs') => ({
  id,
  agent,
  event,
  source,
  selected: true,
});

beforeEach(async () => {
  // The real path: macOS links /var, Windows shortens names, and child processes see neither.
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ahi-hooks-')));
  // Spaces and Korean in the project path (SPEC §8).
  root = join(dir, '내 프로젝트 dir');
  repo = join(dir, 'repo');
  await mkdir(root);
  await mkdir(repo);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function install(
  preset: LoadedPreset,
  agents: AgentId[],
  selection: PathSelection = presetDefaults(preset).selection,
) {
  const { hooks } = presetDefaults(preset);
  const plan = hookSpecs(preset, selection, agents, hooks);
  const planned = await planChanges(root, plan.specs);
  const result = await applyPlan(planned);
  return { plan, planned, result };
}

function run(file: string, args: string[], cwd: string, input: string) {
  const out = spawnSync(file, args, { cwd, input, encoding: 'utf8', env: { ...process.env } });
  return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

describe('hook adapters', () => {
  it('supports documented events of Claude, Codex and Antigravity only', () => {
    expect(hookSupport('claude', 'SessionStart')).toBeUndefined();
    expect(hookSupport('codex', 'Stop')).toBeUndefined();
    expect(hookSupport('antigravity', 'PreInvocation')).toBeUndefined();
    expect(hookSupport('claude', 'session_start')).toMatch(/지원하지 않는 이벤트/);
    expect(hookSupport('pi', 'session_start')).toMatch(/hook을 지원하지 않습니다/);
    expect(HOOK_ADAPTERS.pi).toBeUndefined();
  });

  it('marks unsupported hooks and rejects non-Node hook scripts', async () => {
    await writeRepo(
      [hook('ok', 'claude', 'Stop'), hook('bad-event', 'claude', 'Nope'), hook('p', 'pi', 'x')],
      ['claude', 'pi'],
    );
    const preset = await load();
    expect(preset.unsupported.map((item) => item.id)).toEqual(['bad-event', 'p']);
    expect(presetDefaults(preset).hooks).toEqual(['ok']);

    await writeRepo([hook('sh', 'claude', 'Stop', 'hooks/run.sh')], ['claude']);
    await writeFile(join(repo, 'p', 'hooks', 'run.sh'), 'echo hi\n');
    await expect(load()).rejects.toThrow(PresetError);
  });
});

describe('Claude Code hooks (SPEC §11-7)', () => {
  beforeEach(async () => {
    await writeRepo(
      [hook('session-dump', 'claude', 'SessionStart'), hook('guard', 'claude', 'PreToolUse')],
      ['claude'],
    );
  });

  it('registers in .claude/settings.json, keeps existing settings and hooks, backs up', async () => {
    const existing = {
      permissions: { allow: ['Bash(npm test)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }],
      },
    };
    await mkdir(join(root, '.claude'));
    await writeFile(join(root, '.claude', 'settings.json'), JSON.stringify(existing));

    const { result, plan } = await install(await load(), ['claude']);
    expect(result.complete).toBe(true);
    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      permissions: unknown;
      hooks: Record<string, unknown[]>;
    };
    expect(settings.permissions).toEqual(existing.permissions);
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(settings.hooks.PreToolUse?.[0]).toEqual(existing.hooks.PreToolUse[0]);
    expect(settings.hooks.SessionStart).toEqual([
      {
        hooks: [
          {
            type: 'command',
            command: 'node',
            args: [
              '${CLAUDE_PROJECT_DIR}/.claude/hooks/agent-harness-initializer/run.mjs',
              'session-dump',
            ],
          },
        ],
      },
    ]);
    // The original is recoverable.
    const backups = result.items.filter((item) => item.backup !== undefined);
    expect(new Set(backups.map((item) => item.backup)).size).toBe(1);
    const copy = await readFile(join(root, backups[0]?.backup ?? ''), 'utf8');
    expect(JSON.parse(copy)).toEqual(existing);

    // Preview shows code, event, command and config change.
    expect(plan.previews[0]).toMatchObject({
      id: 'session-dump',
      event: 'SessionStart',
      configFile: '.claude/settings.json',
      script: '.claude/hooks/agent-harness-initializer/session-dump.mjs',
      code: DUMP,
    });
  });

  it('does not register twice and writes history only for new registrations', async () => {
    const preset = await load();
    const first = await install(preset, ['claude']);
    const second = await install(preset, ['claude']);
    const register = second.planned.changes.filter((c) => c.spec.kind === 'json-merge');
    expect(register.map((change) => change.action)).toEqual(['skip', 'skip']);
    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      hooks: Record<string, unknown[]>;
    };
    expect(settings.hooks.SessionStart).toHaveLength(1);

    const now = new Date('2026-12-03T00:00:00Z');
    expect(hookHistory(first.plan.previews, first.result, now)).toEqual([
      expect.objectContaining({
        kind: 'hook',
        id: 'session-dump',
        agent: 'claude',
        event: 'SessionStart',
        config: '.claude/settings.json',
      }),
      expect.objectContaining({ id: 'guard', event: 'PreToolUse' }),
    ]);
    expect(hookHistory(second.plan.previews, second.result, now)).toEqual([]);
  });

  it('runs the registered command as Claude Code would, with HARNESS_* for created paths only', async () => {
    // No scripts path: hooks do not depend on it.
    await install(await load(), ['claude']);
    expect(await readdir(root)).not.toContain('tools');
    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      hooks: Record<string, { hooks: { command: string; args: string[] }[] }[]>;
    };
    const handler = settings.hooks.SessionStart?.[0]?.hooks[0];
    if (handler === undefined) throw new Error('not registered');
    const args = handler.args.map((arg) => arg.replace('${CLAUDE_PROJECT_DIR}', root));
    // Claude Code starts hooks from the session cwd, possibly a subdirectory.
    await mkdir(join(root, 'sub'));
    const out = run(handler.command, args, join(root, 'sub'), '{"hook_event_name":"SessionStart"}');
    expect(out.code).toBe(0);
    const seen = JSON.parse(out.stdout) as { env: Record<string, string>; input: string };
    expect(seen.env).toEqual({
      HARNESS_PROJECT_ROOT: root,
      HARNESS_INSTRUCTIONS_DIR: join(root, 'work', '지시서'),
      HARNESS_REFERENCES_DIR: join(root, 'refs'),
    });
    expect(seen.input).toBe('{"hook_event_name":"SessionStart"}');

    // The hook's exit code reaches the agent (2 blocks).
    expect(run(handler.command, args, root, 'block').code).toBe(2);
  });

  it('leaves invalid settings untouched and reports a conflict', async () => {
    await mkdir(join(root, '.claude'));
    await writeFile(join(root, '.claude', 'settings.json'), '{ not json');
    const preset = await load();
    const plan = hookSpecs(preset, presetDefaults(preset).selection, ['claude'], ['guard']);
    const planned = await planChanges(root, plan.specs);
    const conflict = planned.changes.find((change) => change.spec.kind === 'json-merge');
    expect(conflict).toMatchObject({ action: 'conflict', overwritable: false });
    const skipped = resolveConflict(planned, conflict?.spec.id ?? '', 'skip');
    await applyPlan(skipped);
    expect(await readFile(join(root, '.claude', 'settings.json'), 'utf8')).toBe('{ not json');
  });

  it('adds nothing for agents that were not selected', async () => {
    const preset = await load();
    expect(hookSpecs(preset, presetDefaults(preset).selection, ['codex'], ['guard']).specs).toEqual(
      [],
    );
  });
});

describe('Codex and Antigravity hooks', () => {
  beforeEach(async () => {
    await writeRepo(
      [hook('codex-dump', 'codex', 'SessionStart'), hook('agy-dump', 'antigravity', 'PreToolUse')],
      ['codex', 'antigravity'],
    );
  });

  it('registers both and the commands run through a shell from the session cwd', async () => {
    spawnSync('git', ['init', '--quiet'], { cwd: root });
    const { result } = await install(await load(), ['codex', 'antigravity']);
    expect(result.complete).toBe(true);

    const codex = JSON.parse(await readFile(join(root, '.codex/hooks.json'), 'utf8')) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    const codexCommand = codex.hooks.SessionStart?.[0]?.hooks[0]?.command ?? '';
    await mkdir(join(root, 'nested'));
    const fromSub = run('sh', ['-c', codexCommand], join(root, 'nested'), 'x');
    expect(fromSub.code).toBe(0);
    expect(JSON.parse(fromSub.stdout)).toMatchObject({ env: { HARNESS_PROJECT_ROOT: root } });

    const agy = JSON.parse(await readFile(join(root, '.agents/hooks.json'), 'utf8')) as Record<
      string,
      Record<string, { matcher: string; hooks: { command: string }[] }[]>
    >;
    const entry = agy['agent-harness-initializer-agy-dump']?.PreToolUse?.[0];
    expect(entry?.matcher).toBe('.*');
    const agyOut = run('sh', ['-c', entry?.hooks[0]?.command ?? ''], root, 'x');
    expect(agyOut.code).toBe(0);
    expect(JSON.parse(agyOut.stdout)).toMatchObject({
      env: { HARNESS_INSTRUCTIONS_DIR: join(root, 'work', '지시서') },
    });
  });

  it('keeps other Antigravity hooks and refuses a same-named hook with other content', async () => {
    await mkdir(join(root, '.agents'));
    const mine = { 'my-linter': { PostToolUse: [{ matcher: 'run_command', hooks: [] }] } };
    await writeFile(join(root, '.agents', 'hooks.json'), JSON.stringify(mine));
    await install(await load(), ['antigravity']);
    const agy = JSON.parse(await readFile(join(root, '.agents/hooks.json'), 'utf8')) as object;
    expect(agy).toMatchObject(mine);
    expect(Object.keys(agy)).toEqual(['my-linter', 'agent-harness-initializer-agy-dump']);

    const clash = { 'agent-harness-initializer-agy-dump': { Stop: [] } };
    await writeFile(join(root, '.agents', 'hooks.json'), JSON.stringify(clash));
    const preset = await load();
    const plan = hookSpecs(preset, presetDefaults(preset).selection, ['antigravity'], ['agy-dump']);
    const planned = await planChanges(root, plan.specs);
    expect(planned.changes.find((c) => c.spec.kind === 'json-merge')?.action).toBe('conflict');
  });
});

describe('preset integration', () => {
  it('includes selected hooks in the preset specs', async () => {
    await writeRepo([hook('session-dump', 'claude', 'SessionStart')], ['claude']);
    const preset = await load();
    const defaults = presetDefaults(preset);
    const specs = presetSpecs({ preset, ...defaults, agents: ['claude'] });
    expect(specs.map((spec) => spec.id)).toEqual([
      'hook-runner-claude',
      'hook-script-session-dump',
      'hook-register-session-dump',
    ]);
    expect(presetSpecs({ preset, ...defaults, agents: ['claude'], hooks: [] })).toEqual([]);
  });
});
