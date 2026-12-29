import { AGENT_IDS, type AgentId } from '../external/agents.js';
import { HOOK_ADAPTERS, HOOK_RUNNER, type JsonObject } from '../external/hooks.js';
import { isNotFound } from '../plan/paths.js';
import { readTarget } from '../plan/plan.js';
import { HARNESS_LOCK_FILE } from '../plan/preset.js';
import { type PathSelection, validateSelection } from '../plan/structure.js';
import type { FileCheck } from './preset/verify.js';

/**
 * The hooks this tool owns in an initialized project (instruction 0019).
 * Ownership comes from `harness.lock.json`, which is shared, and whether a
 * hook is on from the agent's config file as it is now. Read-only.
 */
export interface InstalledHook {
  readonly id: string;
  readonly agent: AgentId;
  readonly script: string;
  readonly configFile: string;
  /** Registered in the agent's config file right now. */
  readonly registered: boolean;
  readonly status: FileCheck;
  /** Hash the lock records for the script. */
  readonly sha256: string;
}

export interface InstalledRunner {
  readonly path: string;
  readonly sha256: string;
  readonly status: FileCheck;
}

/** What `harness.json` and its lock say about the first setup. */
export interface Installation {
  readonly agents: readonly AgentId[];
  readonly selection: PathSelection;
  readonly presetId: string;
  readonly source:
    | { readonly type: 'builtin' | 'local' }
    | { readonly type: 'git'; readonly url: string; readonly commit: string };
  /** Hash of the preset manifest the project was set up with. */
  readonly manifestSha256: string | undefined;
  readonly lock: JsonObject;
}

export interface HookState extends Installation {
  readonly hooks: readonly InstalledHook[];
  readonly runners: ReadonlyMap<AgentId, InstalledRunner>;
  /** Each agent's hook config, `{}` when the file does not exist. */
  readonly configs: ReadonlyMap<AgentId, JsonObject>;
  /** Agents whose config file cannot be changed safely, with the reason. */
  readonly configErrors: ReadonlyMap<AgentId, string>;
}

const HOOK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

async function readObject(
  root: string,
  path: string,
): Promise<{ value: JsonObject } | { missing: true } | { error: string }> {
  let target;
  try {
    target = await readTarget(root, path);
  } catch (error) {
    if (isNotFound(error)) return { missing: true };
    return { error: `${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (target.kind === 'missing') return { missing: true };
  if (target.kind !== 'file' || target.text === undefined) {
    return { error: `${path}: 텍스트 파일이 아닙니다.` };
  }
  try {
    const value: unknown = JSON.parse(target.text);
    return isObject(value) ? { value } : { error: `${path}: JSON 객체가 아닙니다.` };
  } catch {
    return { error: `${path}: JSON으로 읽을 수 없습니다.` };
  }
}

function readSelection(paths: unknown): PathSelection | undefined {
  if (!isObject(paths) || typeof paths.instructions !== 'string') return undefined;
  const optional = (key: string) => {
    const value = paths[key];
    return typeof value === 'string' ? value : undefined;
  };
  const checked = validateSelection({
    instructions: paths.instructions,
    references: optional('references'),
    output: optional('output'),
    scripts: optional('scripts'),
  });
  return checked.ok ? checked.selection : undefined;
}

function readSource(config: JsonObject, lock: JsonObject): Installation['source'] | undefined {
  const source = config.source;
  if (!isObject(source)) return undefined;
  if (source.type === 'builtin' || source.type === 'local') return { type: source.type };
  // The commit that was installed, not the branch as it is today.
  const commit = isObject(lock.source) ? lock.source.commit : undefined;
  if (source.type !== 'git' || typeof source.url !== 'string' || typeof commit !== 'string') {
    return undefined;
  }
  return { type: 'git', url: source.url, commit };
}

/** The first setup as recorded, or why nothing can be managed. */
export async function readInstallation(
  root: string,
  config: Readonly<JsonObject>,
): Promise<Installation | { readonly error: string }> {
  const lockFile = await readObject(root, HARNESS_LOCK_FILE);
  if ('missing' in lockFile) {
    return { error: `${HARNESS_LOCK_FILE}이 없어 도구가 설치한 항목을 구분할 수 없습니다.` };
  }
  if ('error' in lockFile) return { error: lockFile.error };
  const lock = lockFile.value;
  const selection = readSelection(config.paths);
  const source = readSource(config, lock);
  const listed: readonly unknown[] = Array.isArray(config.agents) ? config.agents : [];
  if (selection === undefined || source === undefined || typeof config.preset !== 'string') {
    return { error: 'harness.json의 경로·출처·preset을 읽을 수 없습니다.' };
  }
  const preset = isObject(lock.preset) ? lock.preset : {};
  return {
    agents: AGENT_IDS.filter((id) => listed.includes(id)),
    selection,
    presetId: config.preset,
    source,
    manifestSha256: typeof preset.manifestSha256 === 'string' ? preset.manifestSha256 : undefined,
    lock,
  };
}

/** Reads what can be managed, or why nothing can. */
export async function readHookState(
  root: string,
  config: Readonly<JsonObject>,
): Promise<HookState | { readonly error: string }> {
  const installation = await readInstallation(root, config);
  if ('error' in installation) return installation;
  const { agents, lock } = installation;

  const generated = (Array.isArray(lock.generated) ? (lock.generated as unknown[]) : []).filter(
    isObject,
  );
  const check = async (path: string, sha256: string): Promise<FileCheck> => {
    const target = await readTarget(root, path);
    if (target.kind === 'missing') return 'missing';
    return target.kind === 'file' && target.hash === sha256 ? 'ok' : 'modified';
  };

  const hooks: InstalledHook[] = [];
  const runners = new Map<AgentId, InstalledRunner>();
  const configs = new Map<AgentId, JsonObject>();
  const configErrors = new Map<AgentId, string>();
  for (const agent of agents) {
    const adapter = HOOK_ADAPTERS[agent];
    if (adapter === undefined) continue;
    const read = await readObject(root, adapter.configFile);
    if ('error' in read) configErrors.set(agent, read.error);
    const settings = 'value' in read ? read.value : {};
    configs.set(agent, settings);

    for (const entry of generated) {
      const { id: specId, path, sha256 } = entry;
      if (typeof specId !== 'string' || typeof path !== 'string' || typeof sha256 !== 'string') {
        continue;
      }
      // Only the exact places the adapter writes: a lock never points a removal elsewhere.
      if (path === `${adapter.scriptDir}/${HOOK_RUNNER}`) {
        runners.set(agent, { path, sha256, status: await check(path, sha256) });
        continue;
      }
      const id = specId.startsWith('hook-script-') ? specId.slice('hook-script-'.length) : '';
      if (!HOOK_ID.test(id) || path !== `${adapter.scriptDir}/${id}.mjs`) continue;
      const removed = adapter.unregister(settings, id);
      if (!removed.ok) configErrors.set(agent, `${adapter.configFile}: ${removed.reason}`);
      hooks.push({
        id,
        agent,
        script: path,
        configFile: adapter.configFile,
        registered: removed.ok && removed.changed,
        status: await check(path, sha256),
        sha256,
      });
    }
  }

  return { ...installation, hooks, runners, configs, configErrors };
}
