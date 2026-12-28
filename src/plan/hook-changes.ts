import type { HookState } from '../collect/hook-state.js';
import type { LoadedPreset } from '../collect/preset/repository.js';
import { AGENTS } from '../external/agents.js';
import { HOOK_ADAPTERS, type JsonObject, runnerInUse, scriptInUse } from '../external/hooks.js';
import { type InstalledItem, editAgentHooks, editCommonHooks } from './guidance.js';
import { type HookPreview, hookRegistrationId, hookSpecs } from './hooks.js';
import { blockMarkers, findBlock, normalizeContent } from './managed-block.js';
import { type ChangeSpec, type PlannedChange, readTarget, sha256 } from './plan.js';
import { HARNESS_CONFIG_FILE, HARNESS_LOCK_FILE } from './preset.js';

/**
 * Adding, turning off and deleting hooks after the first setup (B-003,
 * instruction 0019). `off` removes only the registration; `delete` also
 * removes the script. Installed scripts and runners are never updated.
 */
export type HookTarget = 'on' | 'off' | 'delete';

export interface HookChanges {
  readonly specs: ChangeSpec[];
  readonly previews: readonly HookPreview[];
  readonly history: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}

/** Targets that differ from the project as it is now. */
export function changedTargets(
  state: HookState,
  targets: ReadonlyMap<string, HookTarget>,
): Map<string, HookTarget> {
  const installed = new Map(state.hooks.map((hook) => [hook.id, hook]));
  return new Map(
    [...targets].filter(([id, target]) => {
      const hook = installed.get(id);
      if (hook === undefined) return target === 'on';
      return target === 'delete' || (target === 'on') !== hook.registered;
    }),
  );
}

/** Reads the project only for the guidance blocks. `preset` is needed to turn hooks on. */
export async function hookChanges(
  root: string,
  state: HookState,
  preset: LoadedPreset | undefined,
  targets: ReadonlyMap<string, HookTarget>,
): Promise<HookChanges> {
  const changes = changedTargets(state, targets);
  const installed = new Map(state.hooks.map((hook) => [hook.id, hook]));
  const on = [...changes].filter(([, target]) => target === 'on').map(([id]) => id);
  const removed = state.hooks.filter((hook) => {
    const target = changes.get(hook.id);
    return target === 'off' || target === 'delete';
  });

  const specs: ChangeSpec[] = [];
  const history = new Map<string, Readonly<Record<string, unknown>>>();
  /** Lock entries this change adds (by ID) or drops. */
  const written: { id: string; path: string; sha256: string }[] = [];
  const dropped = new Set<string>();

  // --- on: only what is not there yet, then the registration
  const added =
    preset === undefined
      ? { specs: [], previews: [] }
      : hookSpecs(preset, state.selection, state.agents, on);
  const missing = on.filter((id) => !added.previews.some((preview) => preview.id === id));
  if (missing.length > 0) throw new Error(`preset에 없는 hook입니다: ${missing.join(', ')}`);
  const present = new Set([
    ...state.hooks.filter((hook) => hook.status !== 'missing').map((hook) => hook.script),
    ...[...state.runners.values()]
      .filter((runner) => runner.status !== 'missing')
      .map((runner) => runner.path),
  ]);
  for (const spec of added.specs) {
    if (spec.kind === 'file') {
      if (present.has(spec.path)) continue;
      written.push({ id: spec.id, path: spec.path, sha256: sha256(spec.content) });
    }
    specs.push(spec);
  }
  const scriptHash = (preview: HookPreview) =>
    present.has(preview.script)
      ? (installed.get(preview.id)?.sha256 ?? sha256(preview.code))
      : sha256(preview.code);
  for (const preview of added.previews) {
    history.set(hookRegistrationId(preview.id), {
      kind: 'hook',
      id: preview.id,
      agent: preview.agent,
      event: preview.event,
      config: preview.configFile,
      script: preview.script,
      sha256: scriptHash(preview),
    });
  }

  // --- off and delete: registrations first, so nothing points at a deleted script
  const configs = new Map(state.configs);
  for (const hook of removed) {
    const adapter = HOOK_ADAPTERS[hook.agent];
    if (adapter === undefined) continue;
    const result = adapter.unregister(configs.get(hook.agent) ?? {}, hook.id);
    if (!result.ok) throw new Error(`${hook.configFile}: ${result.reason}`);
    configs.set(hook.agent, result.value);
    specs.push({
      kind: 'json-merge',
      id: `hook-unregister-${hook.id}`,
      path: hook.configFile,
      merge: (config: JsonObject) => adapter.unregister(config, hook.id),
      unchanged: '등록되어 있지 않습니다.',
    });
  }
  for (const hook of removed) {
    const adapter = HOOK_ADAPTERS[hook.agent];
    if (adapter === undefined || changes.get(hook.id) !== 'delete') continue;
    const id = `hook-delete-${hook.id}`;
    if (scriptInUse(configs.get(hook.agent) ?? {}, adapter, hook.id)) {
      const reason = `${hook.configFile}의 다른 등록이 사용하고 있어 남깁니다.`;
      specs.push({ kind: 'omitted', id, path: hook.script, reason });
      continue;
    }
    specs.push({ kind: 'delete', id, path: hook.script, sha256: hook.sha256 });
    dropped.add(hook.script);
  }
  for (const hook of removed) {
    const deleted = dropped.has(hook.script);
    // A hook that was already off has no registration to remove, only its script.
    const id = `hook-${hook.registered ? 'unregister' : 'delete'}-${hook.id}`;
    history.set(id, {
      kind: 'hook-removed',
      id: hook.id,
      agent: hook.agent,
      config: hook.configFile,
      script: hook.script,
      deleted,
    });
  }
  for (const [agent, runner] of state.runners) {
    const adapter = HOOK_ADAPTERS[agent];
    const mine = state.hooks.filter((hook) => hook.agent === agent);
    if (
      adapter === undefined ||
      !mine.some((hook) => dropped.has(hook.script)) ||
      !mine.every((hook) => dropped.has(hook.script)) ||
      added.previews.some((preview) => preview.agent === agent) ||
      runnerInUse(configs.get(agent) ?? {}, adapter)
    ) {
      continue;
    }
    specs.push({
      kind: 'delete',
      id: `hook-runner-delete-${agent}`,
      path: runner.path,
      sha256: runner.sha256,
    });
    dropped.add(runner.path);
  }

  // --- guidance lines, then the shared settings
  const items = added.previews.map((preview): InstalledItem => ({
    name: `${preview.id} (${preview.event})`,
    location: preview.script,
    agents: [preview.agent],
  }));
  const blocks = await guidanceEdits(
    root,
    state,
    items,
    removed.map((hook) => hook.script),
  );
  specs.push(...blocks);

  const names = {
    drop: new Set(removed.map((hook) => hook.id)),
    add: added.previews.map((preview) => preview.id),
  };
  specs.push({
    kind: 'json-merge',
    id: 'harness-config',
    path: HARNESS_CONFIG_FILE,
    unchanged: '바뀐 내용이 없습니다.',
    merge: (config) => {
      const current = Array.isArray(config.hooks) ? (config.hooks as unknown[]) : [];
      const kept = current.filter((id) => !names.drop.has(id as string));
      const hooks = [...kept, ...names.add.filter((id) => !kept.includes(id))];
      return merged(config, { ...config, hooks });
    },
  });
  specs.push({
    kind: 'json-merge',
    id: 'harness-lock',
    path: HARNESS_LOCK_FILE,
    unchanged: '바뀐 내용이 없습니다.',
    merge: (lock) => {
      const sources = new Map(preset?.manifest.hooks.map((hook) => [hook.id, hook.source]) ?? []);
      const hookEntries = added.previews.map((preview) => {
        const source = sources.get(preview.id) ?? '';
        return {
          id: preview.id,
          source: preset?.files.get(source)?.path ?? source,
          sha256: scriptHash(preview),
        };
      });
      const gone = new Set([...names.drop, ...names.add]);
      const rewritten = new Set(written.map((entry) => entry.path));
      return merged(lock, {
        ...lock,
        hooks: [
          ...entries(lock.hooks).filter((entry) => !gone.has(entry.id as string)),
          ...hookEntries,
        ],
        generated: [
          ...entries(lock.generated).filter(
            (entry) => !dropped.has(entry.path as string) && !rewritten.has(entry.path as string),
          ),
          ...written,
        ],
        blocks: entries(lock.blocks).map((entry) => {
          const edit = blocks.find(
            (block) => block.path === entry.path && block.blockId === entry.block,
          );
          // A block the user had edited keeps its old hash and stays reported as modified.
          return edit === undefined || entry.sha256 !== edit.previous
            ? entry
            : { ...entry, sha256: sha256(normalizeContent(edit.content)) };
        }),
      });
    },
  });
  return { specs, previews: added.previews, history };
}

const entries = (value: unknown): JsonObject[] =>
  Array.isArray(value)
    ? (value as unknown[]).filter(
        (entry): entry is JsonObject => typeof entry === 'object' && entry !== null,
      )
    : [];

const merged = (before: JsonObject, after: JsonObject) => ({
  ok: true as const,
  value: after,
  changed: JSON.stringify(before) !== JSON.stringify(after),
});

type BlockEdit = Extract<ChangeSpec, { kind: 'managed-block' }> & { readonly previous: string };

/** Rewrites only the hook lines of the tool's guidance blocks; missing or damaged blocks stay. */
async function guidanceEdits(
  root: string,
  state: HookState,
  added: readonly InstalledItem[],
  removed: readonly string[],
): Promise<BlockEdit[]> {
  const edits: BlockEdit[] = [];
  const edit = async (
    file: string,
    blockId: string,
    id: string,
    change: (text: string) => string,
  ) => {
    const target = await readTarget(root, file);
    if (target.kind !== 'file' || target.text === undefined) return;
    const block = findBlock(target.text, blockMarkers('markdown', blockId));
    if (block.status !== 'present') return;
    const content = change(block.inner);
    if (content === block.inner) return;
    const previous = sha256(block.inner);
    edits.push({
      kind: 'managed-block',
      id,
      path: file,
      syntax: 'markdown',
      blockId,
      content,
      previous,
    });
  };
  const files = new Set(state.agents.map((agent) => AGENTS[agent].guidanceFile));
  for (const file of files) {
    await edit(file, 'guidance', `guidance-${file}`, (text) =>
      editCommonHooks(text, added, removed),
    );
  }
  for (const agent of state.agents) {
    const mine = added.filter((item) => item.agents.includes(agent));
    await edit(AGENTS[agent].guidanceFile, `agent-${agent}`, `guidance-agent-${agent}`, (text) =>
      editAgentHooks(
        text,
        mine.map((item) => item.location),
        removed,
      ),
    );
  }
  return edits;
}

/** Conflicts that only skipping could settle: the change would be half done, so it is refused. */
export const blockedChanges = (changes: readonly PlannedChange[]): PlannedChange[] =>
  changes.filter((change) => change.action === 'conflict' && !change.overwritable);
