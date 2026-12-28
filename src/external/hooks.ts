import type { AgentId } from './agents.js';

/**
 * Hook adapters (SPEC §8, BUNDLE_SPEC §5). Each adapter states the agent's
 * documented events, the config file it registers in and how a command is
 * written there. Checked against the official documents on 2026-12-03
 * (SPEC §13). Agents without an adapter (Pi: TypeScript extensions only)
 * get no hook configuration at all.
 *
 * Every hook runs as `node <runner> <hook id>`: the runner sits next to the
 * hook scripts, finds the project root from its own location, sets the
 * `HARNESS_*` variables for the created paths and runs `<hook id>.mjs`.
 */
export const HOOK_DIR_NAME = 'agent-harness-initializer';
export const HOOK_RUNNER = 'run.mjs';

export type JsonObject = Record<string, unknown>;

export type Merged =
  | { readonly ok: true; readonly value: JsonObject; readonly changed: boolean }
  | { readonly ok: false; readonly reason: string };

export interface HookAdapter {
  readonly agent: AgentId;
  readonly docsUrl: string;
  /** Project-relative config file the hook is registered in. */
  readonly configFile: string;
  /** Project-relative directory of the runner and hook scripts; never the scripts path. */
  readonly scriptDir: string;
  readonly events: readonly string[];
  /** Shown before applying: when hooks run and what the agent asks first. */
  readonly notes: string;
  /** The command as written in the config, for the preview. */
  readonly command: (hookId: string) => string;
  /** Adds the hook unless an identical registration is already there. Keeps everything else. */
  readonly register: (config: JsonObject, event: string, hookId: string) => Merged;
  /** Removes this hook's registration from every event. Keeps everything else. */
  readonly unregister: (config: JsonObject, hookId: string) => Merged;
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Events -> arrays, the shape Claude Code and Codex share under `hooks`. */
function eventList(config: JsonObject, event: string): Merged | unknown[] {
  const hooks = config.hooks ?? {};
  if (!isObject(hooks)) return { ok: false, reason: '"hooks"가 객체가 아닙니다.' };
  const list = hooks[event] ?? [];
  if (!Array.isArray(list)) return { ok: false, reason: `"hooks.${event}"가 배열이 아닙니다.` };
  return list as unknown[];
}

function withEvent(config: JsonObject, event: string, list: unknown[]): JsonObject {
  const hooks = isObject(config.hooks) ? config.hooks : {};
  return { ...config, hooks: { ...hooks, [event]: list } };
}

function hasHandler(list: readonly unknown[], matches: (handler: JsonObject) => boolean): boolean {
  return list.some(
    (group) =>
      isObject(group) &&
      Array.isArray(group.hooks) &&
      group.hooks.some((handler) => isObject(handler) && matches(handler)),
  );
}

/** Drops matching handlers from a handler or matcher-group list, and groups that become empty. */
function withoutHandlers(
  list: readonly unknown[],
  matches: (handler: JsonObject) => boolean,
): unknown[] {
  return list.flatMap((entry) => {
    if (!isObject(entry)) return [entry];
    if (!Array.isArray(entry.hooks)) return matches(entry) ? [] : [entry];
    const hooks = (entry.hooks as unknown[]).filter((item) => !(isObject(item) && matches(item)));
    if (hooks.length === entry.hooks.length) return [entry];
    return hooks.length === 0 ? [] : [{ ...entry, hooks }];
  });
}

/** Removes handlers from every event list; lists that become empty go too. */
function withoutEvents(
  events: JsonObject,
  matches: (handler: JsonObject) => boolean,
): { value: JsonObject; changed: boolean } {
  let changed = false;
  const entries = Object.entries(events).flatMap(([event, list]): [string, unknown][] => {
    if (!Array.isArray(list)) return [[event, list]];
    const kept = withoutHandlers(list, matches);
    if (JSON.stringify(kept) === JSON.stringify(list)) return [[event, list]];
    changed = true;
    return kept.length === 0 ? [] : [[event, kept]];
  });
  return { value: Object.fromEntries(entries), changed };
}

/** The shape Claude Code and Codex share: events under `hooks`. */
function unregisterEvents(config: JsonObject, matches: (handler: JsonObject) => boolean): Merged {
  if (config.hooks === undefined) return { ok: true, value: config, changed: false };
  if (!isObject(config.hooks)) return { ok: false, reason: '"hooks"가 객체가 아닙니다.' };
  const { value, changed } = withoutEvents(config.hooks, matches);
  if (!changed) return { ok: true, value: config, changed: false };
  const rest = Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'hooks'));
  return {
    ok: true,
    value: Object.keys(value).length === 0 ? rest : { ...config, hooks: value },
    changed: true,
  };
}

// Claude Code: .claude/settings.json, exec form (command + args, no shell),
// ${CLAUDE_PROJECT_DIR} expanded in args. https://code.claude.com/docs/en/hooks
const CLAUDE_DIR = `.claude/hooks/${HOOK_DIR_NAME}`;
const claudeRunner = `\${CLAUDE_PROJECT_DIR}/${CLAUDE_DIR}/${HOOK_RUNNER}`;

const isClaudeHook = (hookId: string) => (handler: JsonObject) =>
  handler.command === 'node' &&
  Array.isArray(handler.args) &&
  handler.args[0] === claudeRunner &&
  handler.args[1] === hookId;

const claude: HookAdapter = {
  agent: 'claude',
  docsUrl: 'https://code.claude.com/docs/en/hooks',
  configFile: '.claude/settings.json',
  scriptDir: CLAUDE_DIR,
  events: [
    'SessionStart',
    'Setup',
    'UserPromptSubmit',
    'UserPromptExpansion',
    'PreSkillShellCommand',
    'PreToolUse',
    'PermissionRequest',
    'PermissionDenied',
    'PostToolUse',
    'PostToolUseFailure',
    'PostToolBatch',
    'Notification',
    'MessageDisplay',
    'SubagentStart',
    'SubagentStop',
    'TaskCreated',
    'TaskCompleted',
    'Stop',
    'StopFailure',
    'TeammateIdle',
    'InstructionsLoaded',
    'ConfigChange',
    'CwdChanged',
    'DirectoryAdded',
    'FileChanged',
    'WorktreeCreate',
    'WorktreeRemove',
    'PreCompact',
    'PostCompact',
    'PreModelSwitch',
    'PostModelSwitch',
    'Elicitation',
    'ElicitationResult',
    'SessionEnd',
  ],
  notes:
    'Claude Code가 해당 이벤트마다 셸 없이 node로 실행합니다. 프로젝트(작업 공간)를 신뢰해야 동작합니다.',
  command: (hookId) => `node "${claudeRunner}" ${hookId}`,
  register(config, event, hookId) {
    const list = eventList(config, event);
    if (!Array.isArray(list)) return list;
    if (hasHandler(list, isClaudeHook(hookId))) return { ok: true, value: config, changed: false };
    const group = { hooks: [{ type: 'command', command: 'node', args: [claudeRunner, hookId] }] };
    return { ok: true, value: withEvent(config, event, [...list, group]), changed: true };
  },
  unregister: (config, hookId) => unregisterEvents(config, isClaudeHook(hookId)),
};

// Codex: .codex/hooks.json, command string run from the session cwd; the
// docs recommend resolving repo-local scripts from the git root.
// https://developers.openai.com/codex/hooks
const CODEX_DIR = `.codex/hooks/${HOOK_DIR_NAME}`;
const codexCommand = (hookId: string) =>
  `node "$(git rev-parse --show-toplevel 2>/dev/null || pwd)/${CODEX_DIR}/${HOOK_RUNNER}" ${hookId}`;

const codex: HookAdapter = {
  agent: 'codex',
  docsUrl: 'https://developers.openai.com/codex/hooks',
  configFile: '.codex/hooks.json',
  scriptDir: CODEX_DIR,
  events: [
    'SessionStart',
    'SessionEnd',
    'PreToolUse',
    'PermissionRequest',
    'PostToolUse',
    'PreModelRequest',
    'PostModelRequest',
    'PreCompact',
    'PostCompact',
    'UserPromptSubmit',
    'SubagentStart',
    'SubagentStop',
    'Stop',
    'Interrupt',
  ],
  notes:
    'Codex는 신뢰한 프로젝트에서만 프로젝트 hook을 읽고, 각 hook을 /hooks에서 검토·신뢰해야 실행합니다. 명령은 셸에서 git 루트 기준으로 실행됩니다(Windows는 WSL 권장).',
  command: codexCommand,
  register(config, event, hookId) {
    const list = eventList(config, event);
    if (!Array.isArray(list)) return list;
    const command = codexCommand(hookId);
    if (hasHandler(list, (handler) => handler.command === command)) {
      return { ok: true, value: config, changed: false };
    }
    const group = { hooks: [{ type: 'command', command }] };
    return { ok: true, value: withEvent(config, event, [...list, group]), changed: true };
  },
  unregister(config, hookId) {
    const command = codexCommand(hookId);
    return unregisterEvents(config, (handler) => handler.command === command);
  },
};

// Antigravity: .agents/hooks.json keyed by hook name, so the name is the
// stable ID. Tool events take matcher groups; the others a handler list.
// https://antigravity.google/docs/hooks
const ANTIGRAVITY_DIR = `.agents/hooks/${HOOK_DIR_NAME}`;
const ANTIGRAVITY_MATCHER_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const antigravityCommand = (hookId: string) => `node ${ANTIGRAVITY_DIR}/${HOOK_RUNNER} ${hookId}`;

const antigravity: HookAdapter = {
  agent: 'antigravity',
  docsUrl: 'https://antigravity.google/docs/hooks',
  configFile: '.agents/hooks.json',
  scriptDir: ANTIGRAVITY_DIR,
  events: ['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop'],
  notes:
    'Antigravity가 작업 공간 루트에서 명령을 실행합니다. /hooks에서 불러온 hook을 확인할 수 있습니다.',
  command: antigravityCommand,
  register(config, event, hookId) {
    const name = `${HOOK_DIR_NAME}-${hookId}`;
    const handler = { type: 'command', command: antigravityCommand(hookId) };
    const wanted = {
      [event]: ANTIGRAVITY_MATCHER_EVENTS.has(event)
        ? [{ matcher: '.*', hooks: [handler] }]
        : [handler],
    };
    const existing = config[name];
    if (existing !== undefined) {
      if (JSON.stringify(existing) === JSON.stringify(wanted)) {
        return { ok: true, value: config, changed: false };
      }
      return { ok: false, reason: `같은 이름의 hook이 다른 내용으로 있습니다: ${name}` };
    }
    return { ok: true, value: { ...config, [name]: wanted }, changed: true };
  },
  unregister(config, hookId) {
    const name = `${HOOK_DIR_NAME}-${hookId}`;
    const existing = config[name];
    if (existing === undefined) return { ok: true, value: config, changed: false };
    if (!isObject(existing)) return { ok: false, reason: `"${name}"이 객체가 아닙니다.` };
    const command = antigravityCommand(hookId);
    const { value, changed } = withoutEvents(existing, (handler) => handler.command === command);
    if (!changed) return { ok: true, value: config, changed: false };
    // Handlers the user added under the same name stay.
    const rest = Object.fromEntries(Object.entries(config).filter(([key]) => key !== name));
    const left = Object.values(value).some(Array.isArray);
    return { ok: true, value: left ? { ...config, [name]: value } : rest, changed: true };
  },
};

export const HOOK_ADAPTERS: Readonly<Partial<Record<AgentId, HookAdapter>>> = {
  claude,
  codex,
  antigravity,
};

/** True when a command left in the config still runs this script, in whatever form. */
export function scriptInUse(config: JsonObject, adapter: HookAdapter, hookId: string): boolean {
  const runner = `${adapter.scriptDir}/${HOOK_RUNNER}`;
  const word = new RegExp(`(^|[^a-z0-9-])${hookId}([^a-z0-9-]|$)`);
  return commands(config).some(
    (text) =>
      text.includes(`${adapter.scriptDir}/${hookId}.mjs`) ||
      (text.includes(runner) && word.test(text.replaceAll(runner, ' '))),
  );
}

/** True when any command left in the config still goes through the agent's runner. */
export const runnerInUse = (config: JsonObject, adapter: HookAdapter): boolean =>
  commands(config).some((text) => text.includes(`${adapter.scriptDir}/${HOOK_RUNNER}`));

/** `command` and `args` of every handler anywhere in the config, as text. */
function commands(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(commands);
  if (!isObject(value)) return [];
  const own =
    typeof value.command === 'string' ? [JSON.stringify([value.command, value.args ?? []])] : [];
  return [...own, ...Object.values(value).flatMap(commands)];
}

/** Why a hook cannot be used, or undefined when its agent's adapter supports it. */
export function hookSupport(agent: string, event: string): string | undefined {
  const adapter = HOOK_ADAPTERS[agent as AgentId];
  if (adapter === undefined) return `${agent} 어댑터는 hook을 지원하지 않습니다.`;
  if (!adapter.events.includes(event)) {
    return `${agent} 어댑터가 지원하지 않는 이벤트입니다: ${event}`;
  }
  return undefined;
}
