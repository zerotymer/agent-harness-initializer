import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateSelection, guidanceFiles } from '../src/collect/agent-selection.js';
import {
  AGENTS,
  AGENT_IDS,
  type AgentId,
  type Detection,
  detectAgent,
  installAgent,
  installPlan,
  manualInstall,
  manualInstallGuide,
  RESTART_COMMAND,
} from '../src/external/agents.js';
import {
  type Platform,
  type RunResult,
  type Runner,
  commandFor,
  findExecutable,
  runProcess,
} from '../src/external/process.js';
import { fakeCommand, platformWith } from './fake-command.js';

const dirs: string[] = [];

function bin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ahi 실행 '));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const linux = (PATH: string): Platform => ({ os: 'linux', env: { PATH } });
const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false });

/** A runner that records calls and answers from a list. */
function fakeRunner(...answers: ((file: string, args: readonly string[]) => RunResult)[]) {
  const calls: { file: string; args: readonly string[] }[] = [];
  const runner: Runner = (file, args) => {
    calls.push({ file, args });
    const answer = answers.shift();
    if (answer === undefined) throw new Error(`unexpected run: ${file} ${args.join(' ')}`);
    return Promise.resolve(answer(file, args));
  };
  return { runner, calls };
}

const posix = process.platform !== 'win32';

describe('findExecutable', () => {
  // Windows has no executable bit; it goes by extension (next test).
  it.runIf(posix)('finds an executable on PATH and ignores non-executable files', async () => {
    const a = bin();
    const b = bin();
    writeFileSync(join(a, 'codex'), 'not executable');
    const real = fakeCommand(b, 'codex', '');
    expect(await findExecutable('codex', linux(`${a}:${b}`))).toBe(real);
    expect(await findExecutable('missing', linux(`${a}:${b}`))).toBeUndefined();
  });

  it('tries PATHEXT extensions on Windows', async () => {
    const dir = bin();
    writeFileSync(join(dir, 'pi.cmd'), '@echo 1.0.0');
    const platform: Platform = { os: 'win32', env: { Path: dir, PATHEXT: '.EXE;.CMD' } };
    expect(await findExecutable('pi', platform)).toBe(join(dir, 'pi.cmd'));
  });
});

describe('commandFor', () => {
  const win: Platform = { os: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } };

  it('runs executables directly and batch files through cmd.exe without a shell string', () => {
    expect(commandFor('C:\\a\\agy.exe', ['--version'], win)).toEqual({
      file: 'C:\\a\\agy.exe',
      args: ['--version'],
    });
    expect(commandFor('C:\\내 폴더\\pi.cmd', ['--version'], win)).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/c', 'call', 'C:\\내 폴더\\pi.cmd', '--version'],
    });
  });

  it('refuses batch paths that cmd.exe would interpret', () => {
    expect(commandFor('C:\\a&b\\pi.cmd', [], win)).toHaveProperty('error');
  });

  // Like C:\\Program Files\\nodejs\\npx.cmd with a local skill source that has a space.
  it('passes arguments through when both the command and an argument have spaces', async () => {
    const dir = bin();
    fakeCommand(dir, 'echo-args', 'console.log(JSON.stringify(process.argv.slice(2)));');
    const path = await findExecutable('echo-args', platformWith(dir));
    const args = ['add', './내 skills/a b', '--yes'];
    const command = commandFor(path ?? '', args);
    if ('error' in command) throw new Error(command.error);
    const result = await runProcess(command.file, command.args);
    expect(result, result.stderr).toMatchObject({ code: 0 });
    expect(JSON.parse(result.stdout)).toEqual(args);
  });
});

describe('detectAgent', () => {
  it('reports not installed when the executable is missing', async () => {
    expect(await detectAgent('claude', { platform: platformWith(bin()) })).toEqual({
      id: 'claude',
      status: 'not-installed',
    });
  });

  it('reports unsupported operating systems', async () => {
    const detection = await detectAgent('pi', { platform: { os: 'aix', env: {} } });
    expect(detection.status).toBe('unsupported');
  });

  it('runs the version command and reads the version', async () => {
    const dir = bin();
    const path = fakeCommand(dir, 'claude', "console.log('2.1.333 (Claude Code)')");
    expect(await detectAgent('claude', { platform: platformWith(dir) })).toEqual({
      id: 'claude',
      status: 'installed',
      path,
      version: '2.1.333',
    });
  });

  it('does not trust a file that is found but does not answer', async () => {
    const dir = bin();
    fakeCommand(dir, 'agy', 'setTimeout(() => {}, 5000)');
    const slow = await detectAgent('antigravity', { platform: platformWith(dir), timeoutMs: 200 });
    expect(slow).toMatchObject({ status: 'check-failed' });

    const broken = bin();
    fakeCommand(broken, 'codex', "console.error('boom'); process.exitCode = 3");
    const failed = await detectAgent('codex', { platform: platformWith(broken) });
    expect(failed).toMatchObject({ status: 'check-failed' });
    if (failed.status === 'check-failed') expect(failed.reason).toContain('boom');

    const silent = bin();
    fakeCommand(silent, 'pi', "console.log('hello')");
    expect(await detectAgent('pi', { platform: platformWith(silent) })).toMatchObject({
      status: 'check-failed',
    });
  });

  it('re-checks with a path the user typed', async () => {
    const dir = bin();
    const path = fakeCommand(dir, 'my-claude', "console.log('2.0.0')");
    expect(
      await detectAgent('claude', { platform: platformWith(''), executablePath: path }),
    ).toMatchObject({ status: 'installed', version: '2.0.0' });
    expect(
      await detectAgent('claude', {
        platform: platformWith(''),
        executablePath: join(dir, 'nope'),
      }),
    ).toMatchObject({ status: 'check-failed' });
  });
});

describe('installPlan', () => {
  it('installs every automatic agent from its official npm package only', () => {
    expect(installPlan(AGENTS.claude)?.display).toBe(
      'npm install --global @anthropic-ai/claude-code@latest',
    );
    expect(installPlan(AGENTS.codex)?.display).toBe('npm install --global @openai/codex@latest');
    expect(installPlan(AGENTS.pi)?.display).toBe(
      'npm install --global --ignore-scripts @earendil-works/pi-coding-agent@latest',
    );
    for (const id of AGENT_IDS) {
      const install = AGENTS[id].install;
      if (install.kind === 'npm') expect(installPlan(AGENTS[id])?.npmArgs[0]).toBe('install');
    }
  });

  it('has no automatic install for Antigravity, which has no official npm package', () => {
    expect(AGENTS.antigravity.install.kind).toBe('none');
    expect(installPlan(AGENTS.antigravity)).toBeUndefined();
  });
});

describe('manual install', () => {
  it('offers a one-line official command for every agent on every OS', () => {
    for (const id of AGENT_IDS) {
      for (const os of ['linux', 'darwin', 'win32'] as const) {
        const manual = manualInstall(AGENTS[id], { os, env: {} });
        expect(manual.command, `${id} ${os}`).not.toContain('\n');
        expect(manual.command).toMatch(
          os === 'win32'
            ? /irm https:\/\/\S+\.ps1 \| iex/
            : /^curl -fsSL https:\/\/\S+ \| (ba)?sh$/,
        );
        expect(manual.shell).toBe(os === 'win32' ? 'PowerShell' : '터미널(bash·zsh)');
      }
    }
  });

  it('tells the user to run the command outside the TUI and start again', () => {
    const guide = manualInstallGuide(
      manualInstall(AGENTS.claude, { os: 'linux', env: {} }),
      'copied',
    );
    expect(guide).toContain('\n   curl -fsSL https://claude.ai/install.sh | bash\n');
    expect(guide).toContain('클립보드에 복사했습니다');
    expect(guide).toContain('`claude --version`');
    expect(guide).toContain(RESTART_COMMAND);
    expect(guide).toContain('프로젝트 파일은 아직 변경되지 않았습니다');

    const failed = manualInstallGuide(manualInstall(AGENTS.pi, { os: 'win32', env: {} }), 'failed');
    expect(failed).toContain('PowerShell에서');
    expect(failed).toContain('직접 복사하세요');
  });
});

describe('installAgent (mocked)', () => {
  /** A PATH directory holding a fake npm; the runner decides what "running" it does. */
  function withNpm(): { dir: string; npm: string } {
    const dir = bin();
    return { dir, npm: fakeCommand(dir, 'npm', 'process.exitCode = 99') };
  }

  it('runs npm with an argument array, then re-checks', async () => {
    const { dir, npm } = withNpm();
    const { runner, calls } = fakeRunner(
      () => {
        fakeCommand(dir, 'claude', '');
        return ok('added 1 package');
      },
      () => ok('2.1.400 (Claude Code)'),
    );

    const result = await installAgent('claude', { platform: platformWith(dir), runner });

    expect(result.outcome).toBe('installed');
    expect(calls[0]).toEqual(
      commandFor(
        npm,
        ['install', '--global', '@anthropic-ai/claude-code@latest'],
        platformWith(dir),
      ),
    );
    expect(calls[1]?.args.at(-1)).toBe('--version');
  });

  it('runs npm.cmd through cmd.exe on Windows', async () => {
    const dir = bin();
    writeFileSync(join(dir, 'npm.cmd'), '');
    const platform: Platform = {
      os: 'win32',
      env: { Path: dir, PATHEXT: '.EXE;.CMD', ComSpec: 'cmd.exe' },
    };
    const { runner, calls } = fakeRunner(() => ({
      code: 1,
      stdout: '',
      stderr: 'npm ERR! code ENOTFOUND',
      timedOut: false,
    }));
    const result = await installAgent('codex', { platform, runner });
    expect(calls[0]).toEqual({
      file: 'cmd.exe',
      args: [
        '/d',
        '/c',
        'call',
        join(dir, 'npm.cmd'),
        'install',
        '--global',
        '@openai/codex@latest',
      ],
    });
    expect(result).toMatchObject({ outcome: 'failed' });
  });

  it('explains a permission error without suggesting sudo', async () => {
    const { dir } = withNpm();
    const { runner } = fakeRunner(() => ({
      code: 243,
      stdout: '',
      stderr: 'npm ERR! code EACCES',
      timedOut: false,
    }));
    const result = await installAgent('codex', { platform: platformWith(dir), runner });
    expect(result).toMatchObject({ outcome: 'failed', output: 'npm ERR! code EACCES' });
    if (result.outcome === 'failed') expect(result.reason).toContain('npm prefix');
  });

  it('fails clearly when npm is missing', async () => {
    const { runner, calls } = fakeRunner();
    const result = await installAgent('pi', { platform: platformWith(bin()), runner });
    expect(result).toMatchObject({ outcome: 'failed', reason: 'npm을 찾을 수 없습니다.' });
    expect(calls).toHaveLength(0);
  });

  it('fails when npm exits 0 but the agent is still not found', async () => {
    const { dir } = withNpm();
    const { runner } = fakeRunner(() => ok('done'));
    const result = await installAgent('pi', { platform: platformWith(dir), runner });
    expect(result).toMatchObject({ outcome: 'failed' });
    if (result.outcome === 'failed') expect(result.detection?.status).toBe('not-installed');
  });

  it('gives manual steps for Antigravity and runs nothing', async () => {
    const { runner, calls } = fakeRunner();
    const result = await installAgent('antigravity', { platform: linux(bin()), runner });
    expect(result).toMatchObject({
      outcome: 'manual',
      manual: { command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
    });
    expect(calls).toHaveLength(0);
  });

  it('never reinstalls or updates an installed agent', async () => {
    const { dir } = withNpm();
    fakeCommand(dir, 'codex', '');
    const { runner, calls } = fakeRunner(() => ok('codex-cli 0.171.0'));
    const result = await installAgent('codex', { platform: platformWith(dir), runner });
    expect(result.outcome).toBe('failed');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.at(-1)).toBe('--version');
  });
});

describe('evaluateSelection (§11-13, 14)', () => {
  const installed = (id: AgentId): Detection => ({
    id,
    status: 'installed',
    path: `/bin/${id}`,
    version: '1.0.0',
  });
  const missing = (id: AgentId): Detection => ({ id, status: 'not-installed' });
  const map = (...detections: Detection[]) => new Map(detections.map((d) => [d.id, d]));

  it('allows only path selection when no agent is selected', () => {
    const gate = evaluateSelection([], map());
    expect(gate).toMatchObject({ mode: 'paths-only' });
    if (gate.mode === 'paths-only') {
      expect(gate.locked).toEqual(['preset', 'skills', 'hooks', 'database', 'guidance', 'readme']);
      expect(gate.reason).toBeTruthy();
    }
  });

  it('allows only path selection when no selected agent is installed', () => {
    expect(evaluateSelection(['codex', 'pi'], map(missing('codex'), missing('pi')))).toMatchObject({
      mode: 'paths-only',
    });
  });

  it('waits for detection to finish', () => {
    expect(evaluateSelection(['claude'], map({ id: 'claude', status: 'checking' }))).toMatchObject({
      mode: 'blocked',
    });
  });

  it('requires uninstalled selections to be installed or deselected once one agent is installed', () => {
    const detections = map(installed('claude'), missing('codex'), {
      id: 'pi',
      status: 'check-failed',
      reason: 'timeout',
    });
    const gate = evaluateSelection(['claude', 'codex', 'pi'], detections);
    expect(gate).toMatchObject({ mode: 'blocked' });
    if (gate.mode === 'blocked') expect(gate.waiting.map((w) => w.id)).toEqual(['codex', 'pi']);

    // After installing codex and deselecting pi.
    const next = map(installed('claude'), installed('codex'));
    expect(evaluateSelection(['claude', 'codex'], next)).toEqual({
      mode: 'full',
      agents: ['claude', 'codex'],
    });
  });

  it('maps agents to guidance files without duplicates', () => {
    expect(guidanceFiles(['claude'])).toEqual(['CLAUDE.md']);
    expect(guidanceFiles(['codex', 'pi', 'antigravity'])).toEqual(['AGENTS.md']);
    expect(guidanceFiles(['pi', 'claude'])).toEqual(['CLAUDE.md', 'AGENTS.md']);
  });
});

describe('real environment', () => {
  it('detects agents actually installed on this machine', async () => {
    const results = await Promise.all(AGENT_IDS.map((id) => detectAgent(id)));
    for (const result of results) {
      // Whatever is installed here must be recognized with a version, not merely found.
      expect(['installed', 'not-installed', 'check-failed']).toContain(result.status);
      if (result.status === 'installed') expect(result.version).toMatch(/^\d+\.\d+/);
    }
  });
});
