import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectDatabase } from './database.js';
import { type BlockSyntax, blockMarkers, upsertBlock } from './managed-block.js';
import { checkNoSymlinks, isNotFound, normalizeRelativePath } from './paths.js';

/** What a feature wants to exist in the project. */
export type ChangeSpec =
  | { readonly kind: 'directory'; readonly id: string; readonly path: string }
  | {
      readonly kind: 'file';
      readonly id: string;
      readonly path: string;
      readonly content: string;
      /** Leave an existing file as it is instead of treating it as a conflict. */
      readonly keepExisting?: boolean;
    }
  | { readonly kind: 'database'; readonly id: string; readonly path: string }
  /**
   * Removes a file the tool wrote. `sha256` is what the tool left there; a
   * file that differs was edited and is a conflict to confirm.
   */
  | {
      readonly kind: 'delete';
      readonly id: string;
      readonly path: string;
      readonly sha256: string;
    }
  /** Shown in the plan as skipped, with a reason; nothing is read or written. */
  | {
      readonly kind: 'omitted';
      readonly id: string;
      readonly path: string;
      readonly reason: string;
    }
  /**
   * Merges into a JSON object file (agent hook settings), keeping everything
   * else. Several merges may target one file; each sees the previous result.
   */
  | {
      readonly kind: 'json-merge';
      readonly id: string;
      readonly path: string;
      readonly merge: (
        config: Record<string, unknown>,
      ) =>
        | { readonly ok: true; readonly value: Record<string, unknown>; readonly changed: boolean }
        | { readonly ok: false; readonly reason: string };
      /** Why nothing is written when the merge changes nothing. */
      readonly unchanged?: string;
    }
  | {
      readonly kind: 'managed-block';
      readonly id: string;
      readonly path: string;
      readonly syntax: BlockSyntax;
      readonly blockId?: string;
      readonly content: string;
    };

export type ChangeAction = 'create' | 'append' | 'update' | 'delete' | 'skip' | 'conflict';
export type ConflictResolution = 'overwrite' | 'skip';

export interface PlannedChange {
  readonly spec: ChangeSpec;
  /** Normalized project-relative path; equals spec.path when that was valid. */
  readonly path: string;
  readonly action: ChangeAction;
  readonly reason?: string;
  /**
   * SHA-256 of the file as planned against: what is on disk, or what an
   * earlier change in the same plan leaves there. `null` means "must not
   * exist", `undefined` means "not checked" (directories).
   */
  readonly baseline?: string | null;
  /** Current text, for showing the change before overwrite or update. */
  readonly current?: string;
  /** Text the file will have after this change. */
  readonly next?: string;
  /** Whether a conflict may be resolved by overwriting. Skipping is always allowed. */
  readonly overwritable: boolean;
  readonly resolution?: ConflictResolution;
}

export interface Plan {
  readonly root: string;
  readonly changes: readonly PlannedChange[];
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

type Target =
  | { readonly kind: 'missing' }
  | { readonly kind: 'directory' }
  | { readonly kind: 'other' }
  | { readonly kind: 'file'; readonly hash: string; readonly text: string | undefined };

/** Reads a target. `text` is undefined when the file is not valid UTF-8. */
export async function readTarget(root: string, path: string): Promise<Target> {
  const absolute = join(root, path);
  try {
    const info = await stat(absolute);
    if (info.isDirectory()) return { kind: 'directory' };
    if (!info.isFile()) return { kind: 'other' };
    const buffer = await readFile(absolute);
    const text = buffer.toString('utf8');
    return {
      kind: 'file',
      hash: sha256(buffer),
      text: Buffer.from(text, 'utf8').equals(buffer) ? text : undefined,
    };
  } catch (error) {
    if (isNotFound(error)) return { kind: 'missing' };
    throw error;
  }
}

function blocked(spec: ChangeSpec, path: string, reason: string): PlannedChange {
  return { spec, path, action: 'conflict', reason, overwritable: false };
}

/** Simulated file state while planning several changes to one file. */
type Simulated = { readonly hash: string | null; readonly text: string | undefined };

/**
 * Builds a plan by reading the project. Never writes. Changes to the same file
 * are planned in order, each against the result of the previous one.
 */
export async function planChanges(root: string, specs: readonly ChangeSpec[]): Promise<Plan> {
  const ids = new Set<string>();
  const targets = new Map<string, string[]>();
  for (const spec of specs) {
    if (ids.has(spec.id)) throw new Error(`duplicate change id: ${spec.id}`);
    ids.add(spec.id);
    const checked = normalizeRelativePath(spec.path);
    if (!checked.ok || spec.kind === 'omitted') continue;
    const key = checked.path.toLowerCase();
    const target =
      spec.kind === 'managed-block'
        ? `block:${spec.syntax}:${spec.blockId ?? ''}`
        : spec.kind === 'json-merge'
          ? `json:${spec.id}`
          : spec.kind === 'database' || spec.kind === 'delete'
            ? 'file'
            : spec.kind;
    const existing = targets.get(key) ?? [];
    // Several different blocks may share a file; a whole file or directory owns its path.
    const owned = (value: string) => value === 'file' || value === 'directory';
    if (
      existing.length > 0 &&
      (owned(target) || existing.some(owned) || existing.includes(target))
    ) {
      throw new Error(`conflicting changes for one path: ${checked.path}`);
    }
    targets.set(key, [...existing, target]);
  }

  const simulated = new Map<string, Simulated>();
  const changes: PlannedChange[] = [];

  for (const spec of specs) {
    if (spec.kind === 'omitted') {
      changes.push({
        spec,
        path: spec.path,
        action: 'skip',
        reason: spec.reason,
        overwritable: false,
      });
      continue;
    }
    const checked = normalizeRelativePath(spec.path);
    if (!checked.ok) {
      changes.push(blocked(spec, spec.path, checked.reason));
      continue;
    }
    const path = checked.path;
    const link = await checkNoSymlinks(root, path);
    if (!link.ok) {
      changes.push(blocked(spec, path, link.reason));
      continue;
    }

    if (spec.kind === 'directory') {
      const target = await readTarget(root, path);
      if (target.kind === 'directory')
        changes.push({ spec, path, action: 'skip', overwritable: false });
      else if (target.kind === 'missing')
        changes.push({ spec, path, action: 'create', overwritable: false });
      else
        changes.push(blocked(spec, path, '같은 이름의 파일이 있어 디렉터리를 만들 수 없습니다.'));
      continue;
    }

    if (spec.kind === 'database') {
      const target = await readTarget(root, path);
      if (target.kind === 'missing') {
        changes.push({ spec, path, action: 'create', baseline: null, overwritable: false });
      } else if (target.kind !== 'file') {
        changes.push(blocked(spec, path, '파일이 아닌 항목이 이미 있습니다.'));
      } else {
        // Existing data is never reset; an incompatible DB is left untouched.
        const check = inspectDatabase(join(root, path));
        changes.push(
          check.compatible
            ? { spec, path, action: 'skip', reason: '기존 DB를 유지합니다.', overwritable: false }
            : blocked(spec, path, check.reason),
        );
      }
      continue;
    }

    let state = simulated.get(path);
    if (state === undefined) {
      const target = await readTarget(root, path);
      if (target.kind === 'directory' || target.kind === 'other') {
        changes.push(blocked(spec, path, '파일이 아닌 항목이 이미 있습니다.'));
        continue;
      }
      state =
        target.kind === 'missing'
          ? { hash: null, text: undefined }
          : { hash: target.hash, text: target.text };
      if (state.hash !== null && state.text === undefined) {
        changes.push(blocked(spec, path, 'UTF-8 텍스트 파일이 아니어서 수정할 수 없습니다.'));
        continue;
      }
    }

    const base = { spec, path, baseline: state.hash, overwritable: false } as const;
    let change: PlannedChange;
    if (spec.kind === 'delete') {
      if (state.hash === null) change = { ...base, action: 'skip', reason: '이미 없습니다.' };
      else if (state.hash === spec.sha256) change = { ...base, action: 'delete' };
      else {
        change = {
          ...base,
          action: 'conflict',
          reason: '설치한 뒤 수정된 파일입니다. 삭제하거나 건너뛰어 남길 수 있습니다.',
          overwritable: true,
        };
      }
    } else if (spec.kind === 'file') {
      if (state.hash === null) change = { ...base, action: 'create', next: spec.content };
      else if (state.text === spec.content) change = { ...base, action: 'skip' };
      else if (spec.keepExisting === true) {
        change = { ...base, action: 'skip', reason: '기존 파일을 유지합니다.' };
      } else {
        change = {
          ...base,
          action: 'conflict',
          reason: '같은 경로에 내용이 다른 파일이 있습니다.',
          current: state.text,
          next: spec.content,
          overwritable: true,
        };
      }
    } else if (spec.kind === 'json-merge') {
      change = mergeJson(spec, base, state.text);
    } else {
      const result = upsertBlock(state.text, blockMarkers(spec.syntax, spec.blockId), spec.content);
      if (result.action === 'invalid') change = blocked(spec, path, result.reason);
      else if (result.action === 'unchanged') change = { ...base, action: 'skip' };
      else {
        change = {
          ...base,
          action: result.action,
          next: result.text,
          ...(state.text === undefined ? {} : { current: state.text }),
        };
      }
    }
    changes.push(change);
    if (change.next !== undefined && change.action !== 'conflict') {
      simulated.set(path, { hash: sha256(change.next), text: change.next });
    } else {
      simulated.set(path, state);
    }
  }

  return { root, changes };
}

/** Text for a JSON settings file: two-space indent and a final newline. */
export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function mergeJson(
  spec: Extract<ChangeSpec, { kind: 'json-merge' }>,
  base: Pick<PlannedChange, 'spec' | 'path' | 'baseline' | 'overwritable'>,
  text: string | undefined,
): PlannedChange {
  let current: unknown = {};
  if (text !== undefined) {
    try {
      current = JSON.parse(text);
    } catch {
      return blocked(spec, base.path, 'JSON으로 읽을 수 없어 수정하지 않습니다.');
    }
  }
  if (typeof current !== 'object' || current === null || Array.isArray(current)) {
    return blocked(spec, base.path, 'JSON 객체가 아니어서 수정하지 않습니다.');
  }
  const merged = spec.merge(current as Record<string, unknown>);
  if (!merged.ok) return blocked(spec, base.path, merged.reason);
  if (!merged.changed)
    return { ...base, action: 'skip', reason: spec.unchanged ?? '이미 등록되어 있습니다.' };
  const next = formatJson(merged.value);
  return text === undefined
    ? { ...base, action: 'create', next }
    : { ...base, action: 'update', next, current: text };
}

/** Records the user's choice for a conflicting change. Returns a new plan. */
export function resolveConflict(plan: Plan, id: string, resolution: ConflictResolution): Plan {
  const index = plan.changes.findIndex((change) => change.spec.id === id);
  const change = plan.changes[index];
  if (change === undefined) throw new Error(`unknown change id: ${id}`);
  if (change.action !== 'conflict') throw new Error(`change is not a conflict: ${id}`);
  if (resolution === 'overwrite' && !change.overwritable) {
    throw new Error(`change cannot be overwritten: ${id}`);
  }
  const changes = plan.changes.slice();
  changes[index] = { ...change, resolution };
  return { ...plan, changes };
}

export function unresolvedConflicts(plan: Plan): PlannedChange[] {
  return plan.changes.filter(
    (change) => change.action === 'conflict' && change.resolution === undefined,
  );
}
