import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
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

/** Where the CLI puts project skills for each agent. The last three share one copy. */
const SKILLS_DIRS: Readonly<Record<AgentId, string>> = {
  claude: '.claude/skills',
  antigravity: '.agents/skills',
  codex: '.agents/skills',
  pi: '.agents/skills',
};

/** The project skill folders of these agents, without duplicates. */
export const skillDirs = (agents: readonly AgentId[]): string[] => [
  ...new Set(agents.map((agent) => SKILLS_DIRS[agent])),
];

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

/**
 * Names `skills remove` can only read as that one skill. It matches loosely
 * and also accepts sources and globs, so anything else is refused.
 */
export const REMOVABLE_NAME = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * The command removing a request's names (skills 1.10.0, checked on
 * 2026-12-29, SPEC §13). No `--agent`: with it the CLI keeps the shared copy
 * and the lock entry whenever another agent is installed on this computer.
 * Without it every agent folder of the project loses the skill, so callers
 * check `otherSkillPaths` first.
 */
export function skillRemoveCommand(request: SkillRequest): SkillCommand | { error: string } {
  const names = request.names ?? [];
  if (names.length === 0) return { error: '제거할 skill 이름이 없습니다.' };
  const bad = names.find((name) => !REMOVABLE_NAME.test(name));
  if (bad !== undefined)
    return { error: `제거할 수 없는 skill 이름입니다: ${JSON.stringify(bad)}` };
  const args = [
    '--yes',
    SKILLS_CLI,
    'remove',
    ...names.flatMap((name) => ['--skill', name]),
    '--yes',
  ];
  return { args, interactive: false };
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
export async function readSkillsLock(root: string): Promise<Map<string, unknown>> {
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

/** One form for the ways a source can be written, to compare them. */
function sourceKey(root: string, source: string, local: boolean): string {
  if (local || /^(\.{0,2}[\\/]|\.{1,2}$|[A-Za-z]:[\\/])/.test(source)) return resolve(root, source);
  const path = source
    .replace(/^git\+/, '')
    .replace(/^(https?:\/\/|ssh:\/\/git@)(www\.)?github\.com\/|^git@github\.com:|^github:/i, '');
  const repository = /^([\w.-]+)\/([\w.-]+?)(\.git)?([/#@].*)?$/.exec(path);
  return repository === null
    ? source.replace(/\.git$/, '')
    : `${repository[1] ?? ''}/${repository[2] ?? ''}`.toLowerCase();
}

export interface SkillTrace {
  /** Project-relative folders (or links) of this name for the given agents. */
  readonly paths: readonly string[];
  /** Listed in skills-lock.json. */
  readonly tracked: boolean;
  /** Listed there with the expected source. */
  readonly sameSource: boolean;
}

const skillFolder = (name: string) => name.toLowerCase().replace(/[^a-z0-9._]+/g, '-');

async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/**
 * The same name in skill folders of agents this harness does not have: made
 * by the user or used by others, and a removal would take them along. Covers
 * the layouts of skills 1.10.0: `.x/skills`, `.x/y/skills` and three plain ones.
 */
export async function otherSkillPaths(
  root: string,
  agents: readonly AgentId[],
  name: string,
): Promise<string[]> {
  const own = skillDirs(agents);
  const dirs = ['skills', 'data/skills', 'agent/skills'];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!/^\.(?!git$|harness$)/.test(entry.name) || entry.isFile()) continue;
    dirs.push(`${entry.name}/skills`);
    const inner = await readdir(join(root, entry.name), { withFileTypes: true }).catch(() => []);
    dirs.push(
      ...inner.filter((item) => !item.isFile()).map((item) => `${entry.name}/${item.name}/skills`),
    );
  }
  const found: string[] = [];
  for (const dir of dirs.filter((item) => !own.includes(item))) {
    const path = `${dir}/${skillFolder(name)}`;
    if (await isThere(join(root, path))) found.push(path);
  }
  return found;
}

export const usedElsewhere = (paths: readonly string[]) =>
  `다른 agent 폴더에도 같은 이름이 있어 제거하지 않습니다 (함께 지워집니다): ${paths.join(', ')}`;

/** What the project has under one skill name, from the folders and the CLI's lock. Reads only. */
export async function traceSkill(
  root: string,
  agents: readonly AgentId[],
  name: string,
  source: string,
  lock?: ReadonlyMap<string, unknown>,
): Promise<SkillTrace> {
  const folder = skillFolder(name);
  const paths: string[] = [];
  for (const dir of skillDirs(agents)) {
    const path = `${dir}/${folder}`;
    if (await isThere(join(root, path))) paths.push(path);
  }
  const entry = (lock ?? (await readSkillsLock(root))).get(name);
  const recorded =
    typeof entry === 'object' && entry !== null && 'source' in entry ? entry.source : undefined;
  const local =
    typeof entry === 'object' &&
    entry !== null &&
    'sourceType' in entry &&
    entry.sourceType === 'local';
  return {
    paths,
    tracked: entry !== undefined,
    sameSource:
      typeof recorded === 'string' &&
      sourceKey(root, recorded, local) === sourceKey(root, source, false),
  };
}

/** Something under this name that did not come from this source: the user's, never overwritten. */
export const isForeign = (trace: SkillTrace): boolean =>
  trace.tracked ? !trace.sameSource : trace.paths.length > 0;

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

async function npxInvocation(
  args: readonly string[],
  platform: Platform = currentPlatform,
): Promise<
  { file: string; args: string[] } | { failure: 'npx-missing' | 'invalid'; message: string }
> {
  const npx = await findExecutable('npx', platform);
  if (npx === undefined) {
    return {
      failure: 'npx-missing',
      message: 'Node.js의 npx를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 실행하세요.',
    };
  }
  const invocation = commandFor(npx, args, platform);
  return 'error' in invocation ? { failure: 'invalid', message: invocation.error } : invocation;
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
  if (request.scope === 'project') {
    // `add --yes` overwrites a same-named skill without asking.
    const lock = await readSkillsLock(options.root);
    for (const name of request.names ?? []) {
      const trace = await traceSkill(options.root, request.agents, name, request.source, lock);
      if (!isForeign(trace)) continue;
      const where = trace.paths.length === 0 ? SKILLS_LOCK_FILE : trace.paths.join(', ');
      return {
        ...base,
        command,
        status: 'failed',
        failure: 'invalid',
        message: `같은 이름의 다른 skill이 있어 덮어쓰지 않았습니다: ${name} (${where})`,
      };
    }
  }
  const invocation = await npxInvocation(built.args, options.platform);
  if ('failure' in invocation) return { ...base, command, status: 'failed', ...invocation };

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

export interface SkillRemovalResult {
  readonly id: string;
  readonly command: string;
  readonly status: 'removed' | 'failed';
  readonly failure?: SkillFailure;
  readonly message: string;
  /** Names that are gone now, also when others are left. */
  readonly removed: readonly string[];
}

/**
 * Removes a request's names through `npx skills`. The CLI exits 0 even when
 * it removed nothing or only a part, so the result is read from the folders
 * and its lock afterwards. Never throws for an external failure.
 */
export async function removeSkill(
  request: SkillRequest,
  options: SkillInstallOptions,
): Promise<SkillRemovalResult> {
  const names = request.names ?? [];
  const built = skillRemoveCommand(request);
  const failed = (failure: SkillFailure, message: string, removed: readonly string[] = []) => ({
    id: request.id,
    command: 'error' in built ? '' : displayCommand(built.args),
    status: 'failed' as const,
    failure,
    message,
    removed,
  });
  if ('error' in built) return failed('invalid', built.error);
  const left = async (): Promise<string[]> => {
    const lock = await readSkillsLock(options.root);
    const found: string[] = [];
    for (const name of names) {
      const trace = await traceSkill(options.root, request.agents, name, request.source, lock);
      if (trace.tracked || trace.paths.length > 0) found.push(name);
    }
    return found;
  };
  const gone = (message: string) => ({
    id: request.id,
    command: displayCommand(built.args),
    status: 'removed' as const,
    message,
    removed: names,
  });
  const before = await readSkillsLock(options.root);
  for (const name of names) {
    const trace = await traceSkill(options.root, request.agents, name, request.source, before);
    // Untracked folders are left to the plan: an incomplete removal leaves them like that.
    if (trace.tracked && !trace.sameSource) {
      return failed('invalid', `출처가 다른 skill이라 제거하지 않았습니다: ${name}`);
    }
    const others = await otherSkillPaths(options.root, request.agents, name);
    if (others.length > 0) return failed('invalid', usedElsewhere(others));
  }
  if ((await left()).length === 0) return gone('이미 제거되어 있습니다.');

  const invocation = await npxInvocation(built.args, options.platform);
  if ('failure' in invocation) return failed(invocation.failure, invocation.message);
  const result = await (options.runner ?? runProcess)(invocation.file, invocation.args, {
    cwd: options.root,
    env: npxEnvironment(),
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
  });
  const remaining = await left();
  if (remaining.length === 0) return gone('제거했습니다.');
  const output = stripVTControlCharacters(
    `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`,
  );
  const warnings = output.split('\n').filter((line) => /^\s*[▲■]/.test(line));
  const detail = result.timedOut
    ? '시간 안에 끝나지 않아 중단했습니다.'
    : lastLines(warnings.join('\n')) || lastLines(result.stderr) || lastLines(output);
  return failed(
    failureOf(output),
    `제거하지 못했습니다: ${remaining.join(', ')}${detail === '' ? '' : `\n${detail}`}`,
    names.filter((name) => !remaining.includes(name)),
  );
}

/** Names the CLI reports as changed since they were installed (`skills list --json`). */
export async function modifiedSkills(
  options: SkillInstallOptions,
): Promise<ReadonlySet<string> | { readonly error: string }> {
  const invocation = await npxInvocation(['--yes', SKILLS_CLI, 'list', '--json'], options.platform);
  if ('failure' in invocation) return { error: invocation.message };
  const result = await (options.runner ?? runProcess)(invocation.file, invocation.args, {
    cwd: options.root,
    env: npxEnvironment(),
    timeoutMs: options.timeoutMs ?? 2 * 60_000,
  });
  const entries = result.code === 0 ? parseJsonOutput(result.stdout) : undefined;
  if (entries === undefined) {
    const detail = result.timedOut
      ? '시간 안에 끝나지 않았습니다.'
      : lastLines(`${result.stderr}\n${result.error ?? ''}`);
    return { error: `skills 목록을 읽지 못했습니다. ${detail}`.trim() };
  }
  return new Set(
    entries.flatMap((entry) =>
      entry.status === 'modified' && typeof entry.name === 'string' ? [entry.name] : [],
    ),
  );
}
