import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentId } from './agents.js';
import {
  type InteractiveRunner,
  type Platform,
  type Runner,
  commandFor,
  currentPlatform,
  findExecutable,
  runInteractive,
  runProcess,
} from './process.js';

/**
 * Skills installs are delegated to the external skills CLI (SPEC §7), pinned
 * to the version whose contract was checked: `skills add <source>` with
 * `--skill`, `--agent`, `--global`, `--yes` and `--json` (CLI help and
 * docs/commands.md of skills 1.10.0, checked on 2026-12-03, SPEC §13).
 */
export const SKILLS_PACKAGE = 'skills';
export const SKILLS_CLI_VERSION = '1.10.0';
export const SKILLS_CLI = `${SKILLS_PACKAGE}@${SKILLS_CLI_VERSION}`;
/** The skills CLI's own project lock (docs/commands.md). */
export const SKILLS_LOCK_FILE = 'skills-lock.json';

/**
 * skills CLI agent IDs for our adapters (`--agent` values). Project skill
 * directories as of 1.10.0: claude-code `.claude/skills`; codex, pi and
 * antigravity the shared `.agents/skills`. `undefined` would mean the CLI
 * cannot target that agent.
 */
export const SKILLS_AGENT_TARGETS: Readonly<Record<AgentId, string | undefined>> = {
  claude: 'claude-code',
  antigravity: 'antigravity',
  codex: 'codex',
  pi: 'pi',
};

/** Splits the selected agents into skills CLI targets and agents it cannot install for. */
export function skillTargets(agents: readonly AgentId[]): {
  targets: string[];
  unsupported: AgentId[];
} {
  const targets: string[] = [];
  const unsupported: AgentId[] = [];
  for (const agent of agents) {
    const target = SKILLS_AGENT_TARGETS[agent];
    if (target === undefined) unsupported.push(agent);
    else targets.push(target);
  }
  return { targets, unsupported };
}

export type SkillScope = 'project' | 'global';

/** One skill entry of the preset, as the user confirmed it. */
export interface SkillRequest {
  readonly id: string;
  /** A source identifier the skills CLI accepts (owner/repo, URL, ...). */
  readonly source: string;
  /** Skill names to install. Without names the CLI asks which ones, interactively. */
  readonly names?: readonly string[];
  readonly agents: readonly AgentId[];
  /** Project by default; global only when chosen explicitly. */
  readonly scope: SkillScope;
}

export interface SkillCommand {
  /** Arguments after `npx`. */
  readonly args: readonly string[];
  /** True when the CLI will ask questions and needs the terminal. */
  readonly interactive: boolean;
}

/** Rejects values the CLI would read as options. */
function checkRequest(request: SkillRequest): string | undefined {
  const values = [request.source, ...(request.names ?? [])];
  const bad = values.find((value) => value === '' || value.startsWith('-') || /[\r\n]/.test(value));
  if (bad !== undefined) return `skills 인자로 쓸 수 없는 값입니다: ${JSON.stringify(bad)}`;
  return undefined;
}

/**
 * The command for one request. With names, it runs unattended and reports
 * JSON; without names, the CLI's own skill picker runs in the terminal.
 */
export function skillCommand(request: SkillRequest): SkillCommand | { error: string } {
  const error = checkRequest(request);
  if (error !== undefined) return { error };
  const { targets, unsupported } = skillTargets(request.agents);
  if (unsupported.length > 0) {
    return { error: `skills CLI가 지원하지 않는 agent입니다: ${unsupported.join(', ')}` };
  }
  if (targets.length === 0) return { error: 'skills를 설치할 agent가 없습니다.' };
  const names = request.names ?? [];
  const interactive = names.length === 0;
  const args = [
    '--yes',
    SKILLS_CLI,
    'add',
    request.source,
    ...names.flatMap((name) => ['--skill', name]),
    ...targets.flatMap((target) => ['--agent', target]),
    ...(request.scope === 'global' ? ['--global'] : []),
    ...(interactive ? [] : ['--yes', '--json']),
  ];
  return { args, interactive };
}

/** How the command is shown before running. Display only; never executed as a string. */
export function displayCommand(args: readonly string[]): string {
  const quote = (arg: string) =>
    /^[\w@%+=:,./*-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;
  return ['npx', ...args].map(quote).join(' ');
}

/**
 * npm exec settings an outer `npx` leaves in the environment. Started with
 * `npx --package <x> agent-harness-initializer`, `npm_config_package` would
 * make the inner `npx skills@…` look for a binary named after the package.
 */
const OUTER_NPX_SETTINGS = new Set(['npm_config_package', 'npm_config_call']);

/** The environment for `npx skills`, without the outer npx's exec settings. */
export function npxEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !OUTER_NPX_SETTINGS.has(key.toLowerCase())),
  );
}

export interface InstalledSkill {
  readonly name: string;
  readonly source?: string;
  readonly ref?: string | null;
  /** Content hash reported by the CLI; null when it reported none. */
  readonly hash?: string | null;
  readonly path?: string;
  /** As the CLI reports them (display names in 1.10.0). */
  readonly agents?: readonly string[];
  /** Commit from the project's skills-lock.json; null when unknown (e.g. global installs). */
  readonly commit?: string | null;
}

export type SkillFailure = 'npx-missing' | 'invalid' | 'network' | 'command';

export interface SkillInstallResult {
  readonly id: string;
  readonly scope: SkillScope;
  readonly command: string;
  /**
   * `installed`: everything requested was installed. `failed`: the command
   * failed or some names were not installed (see `installed` for the rest).
   * `cancelled`: the user stopped it or nothing changed.
   */
  readonly status: 'installed' | 'failed' | 'cancelled';
  readonly failure?: SkillFailure;
  readonly message: string;
  readonly installed: readonly InstalledSkill[];
  readonly notInstalled: readonly { readonly name: string; readonly reason: string }[];
}

export interface SkillInstallOptions {
  /** Target project root; the CLI runs there. */
  readonly root: string;
  readonly runner?: Runner;
  readonly interactiveRunner?: InteractiveRunner;
  readonly platform?: Platform;
  readonly timeoutMs?: number;
  /** Release the terminal (unmount the TUI) before an interactive command. */
  readonly beforeInteractive?: () => Promise<void> | void;
  /** Take the terminal back afterwards, also when the command failed. */
  readonly afterInteractive?: () => Promise<void> | void;
}

const NETWORK =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|Could not resolve host|unable to access|network/i;

function lastLines(text: string, count = 5): string {
  return text.trim().split('\n').slice(-count).join('\n');
}

function failureOf(text: string): SkillFailure {
  return NETWORK.test(text) ? 'network' : 'command';
}

interface JsonEntry {
  readonly name?: unknown;
  readonly status?: unknown;
  readonly reason?: unknown;
  readonly error?: unknown;
  readonly source?: unknown;
  readonly ref?: unknown;
  readonly hash?: unknown;
  readonly path?: unknown;
  readonly agents?: unknown;
}

function parseJsonOutput(stdout: string): JsonEntry[] | undefined {
  try {
    const value: unknown = JSON.parse(stdout);
    if (!Array.isArray(value)) return undefined;
    return value.filter((item): item is JsonEntry => typeof item === 'object' && item !== null);
  } catch {
    return undefined;
  }
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

function toInstalled(entry: JsonEntry): InstalledSkill {
  const agents = Array.isArray(entry.agents)
    ? entry.agents.filter((agent): agent is string => typeof agent === 'string')
    : undefined;
  const source = str(entry.source);
  const path = str(entry.path);
  return {
    name: str(entry.name) ?? '',
    ...(source === undefined ? {} : { source }),
    ref: str(entry.ref) ?? null,
    hash: str(entry.hash) ?? null,
    ...(path === undefined ? {} : { path }),
    ...(agents === undefined ? {} : { agents }),
  };
}

/**
 * Skill entries of the project skills lock (the CLI's own shared file), for
 * the resolved commit and for telling what an interactive run changed.
 */
async function readSkillsLock(root: string): Promise<Map<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(join(root, SKILLS_LOCK_FILE), 'utf8'));
    const skills =
      typeof value === 'object' && value !== null && 'skills' in value ? value.skills : undefined;
    if (typeof skills !== 'object' || skills === null) return new Map();
    return new Map(Object.entries(skills));
  } catch {
    return new Map();
  }
}

function lockCommit(entry: unknown): string | null {
  if (typeof entry !== 'object' || entry === null || !('commit' in entry)) return null;
  return typeof entry.commit === 'string' ? entry.commit : null;
}

async function withCommits(
  installed: readonly InstalledSkill[],
  request: SkillRequest,
  root: string,
): Promise<InstalledSkill[]> {
  if (request.scope !== 'project' || installed.length === 0) return [...installed];
  const lock = await readSkillsLock(root);
  return installed.map((skill) => ({ ...skill, commit: lockCommit(lock.get(skill.name)) }));
}

/**
 * Installs one request through `npx skills`. Never throws for an external
 * failure: the result says what happened, and local initialization stays.
 */
export async function installSkill(
  request: SkillRequest,
  options: SkillInstallOptions,
): Promise<SkillInstallResult> {
  const base = { id: request.id, scope: request.scope, installed: [], notInstalled: [] };
  const built = skillCommand(request);
  if ('error' in built) {
    return { ...base, command: '', status: 'failed', failure: 'invalid', message: built.error };
  }
  const command = displayCommand(built.args);
  const platform = options.platform ?? currentPlatform;
  const npx = await findExecutable('npx', platform);
  if (npx === undefined) {
    return {
      ...base,
      command,
      status: 'failed',
      failure: 'npx-missing',
      message: 'Node.js의 npx를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 실행하세요.',
    };
  }
  const invocation = commandFor(npx, built.args, platform);
  if ('error' in invocation) {
    return { ...base, command, status: 'failed', failure: 'invalid', message: invocation.error };
  }

  if (built.interactive) {
    return runInteractiveInstall(request, invocation, command, options);
  }

  const runner = options.runner ?? runProcess;
  const result = await runner(invocation.file, invocation.args, {
    cwd: options.root,
    env: npxEnvironment(),
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
  });
  const entries = parseJsonOutput(result.stdout);
  if (entries === undefined) {
    const output = `${result.stderr}\n${result.error ?? ''}`;
    return {
      ...base,
      command,
      status: 'failed',
      failure: result.timedOut ? 'command' : failureOf(output),
      message: result.timedOut
        ? '시간 안에 끝나지 않아 중단했습니다.'
        : lastLines(output) || `종료 코드 ${String(result.code)}`,
    };
  }
  const installed = await withCommits(
    entries.filter((entry) => entry.status === 'installed').map(toInstalled),
    request,
    options.root,
  );
  const notInstalled = entries
    .filter((entry) => entry.status !== 'installed')
    .map((entry) => ({
      name: str(entry.name) ?? '(전체)',
      reason: str(entry.error) ?? str(entry.reason) ?? '설치하지 못했습니다.',
    }));
  const missing = (request.names ?? []).filter(
    (name) =>
      !installed.some((skill) => skill.name === name) &&
      !notInstalled.some((item) => item.name === name),
  );
  for (const name of missing) notInstalled.push({ name, reason: '결과에 없습니다.' });

  if (result.code === 0 && notInstalled.length === 0 && installed.length > 0) {
    return { ...base, command, status: 'installed', message: '설치했습니다.', installed };
  }
  const reasons = notInstalled.map((item) => item.reason).join('\n');
  return {
    ...base,
    command,
    status: 'failed',
    failure: failureOf(`${reasons}\n${result.stderr}`),
    message:
      installed.length > 0
        ? `일부만 설치했습니다: ${notInstalled.map((item) => item.name).join(', ')} 실패`
        : lastLines(reasons || result.stderr) || '설치하지 못했습니다.',
    installed,
    notInstalled,
  };
}

async function runInteractiveInstall(
  request: SkillRequest,
  invocation: { file: string; args: string[] },
  command: string,
  options: SkillInstallOptions,
): Promise<SkillInstallResult> {
  const base = { id: request.id, scope: request.scope, command, notInstalled: [] };
  const before = request.scope === 'project' ? await readSkillsLock(options.root) : undefined;
  const run = options.interactiveRunner ?? runInteractive;
  await options.beforeInteractive?.();
  let result;
  try {
    result = await run(invocation.file, invocation.args, {
      cwd: options.root,
      env: npxEnvironment(),
    });
  } finally {
    await options.afterInteractive?.();
  }

  if (result.error !== undefined) {
    return { ...base, status: 'failed', failure: 'command', message: result.error, installed: [] };
  }
  if (result.signal === 'SIGINT' || result.code === 130) {
    return { ...base, status: 'cancelled', message: '사용자가 취소했습니다.', installed: [] };
  }
  if (result.code !== 0) {
    return {
      ...base,
      status: 'failed',
      failure: 'command',
      message: `skills CLI가 실패했습니다 (종료 코드 ${String(result.code)}). 위 터미널 출력을 확인하세요.`,
      installed: [],
    };
  }
  if (before === undefined) {
    // The global lock's location is not part of the documented contract.
    return {
      ...base,
      status: 'installed',
      message: '전역 설치를 마쳤습니다. 설치된 skill 이름은 확인하지 않았습니다.',
      installed: [],
    };
  }
  const after = await readSkillsLock(options.root);
  const changed = [...after].filter(
    ([name, entry]) => JSON.stringify(before.get(name)) !== JSON.stringify(entry),
  );
  if (changed.length === 0) {
    // The CLI exits 0 when the user cancels its prompt in a terminal.
    return {
      ...base,
      status: 'cancelled',
      message: '설치된 skill이 없습니다 (취소했거나 이미 같은 상태입니다).',
      installed: [],
    };
  }
  return {
    ...base,
    status: 'installed',
    message: '설치했습니다.',
    installed: changed.map(([name, entry]) => ({
      name,
      source: request.source,
      commit: lockCommit(entry),
    })),
  };
}

/** Installs requests one at a time; later ones still run after a failure. */
export async function installSkills(
  requests: readonly SkillRequest[],
  options: SkillInstallOptions,
): Promise<SkillInstallResult[]> {
  const results: SkillInstallResult[] = [];
  for (const request of requests) results.push(await installSkill(request, options));
  return results;
}
