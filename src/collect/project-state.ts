import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type BlockSyntax, blockMarkers, findBlock } from '../plan/managed-block.js';
import { isNotFound } from '../plan/paths.js';
import { readTarget, sha256 } from '../plan/plan.js';
import { HARNESS_CONFIG_FILE, HARNESS_LOCK_FILE } from '../plan/preset.js';
import {
  PLAN_FILE,
  type StoredPlan,
  isComplete,
  parseStoredPlan,
  settleApplied,
  unfinishedItems,
  unknownExternal,
} from '../plan/stored-plan.js';
import { DATABASE_FILE } from '../plan/structure.js';
import { type FileCheck, verifyLock } from './preset/verify.js';

/**
 * What a run finds in the project (SPEC §5). Nothing is stored about the
 * state itself: it is read from the files every time. Read-only.
 *
 * - `fresh`: no shared settings and no unfinished plan; initialize normally.
 * - `interrupted`: `.harness/plan.json` has unfinished items; only retry is offered.
 * - `initialized`: `harness.json` exists; summary and read-only verification only,
 *   also right after a clone when `.harness/` is missing.
 * - `broken`: a settings or plan file cannot be read; nothing is offered but the reason.
 */
export type ProjectState =
  | { readonly kind: 'fresh' }
  | {
      readonly kind: 'interrupted';
      readonly plan: StoredPlan;
      readonly check: StoredPlanCheck;
    }
  | {
      readonly kind: 'initialized';
      readonly config: Readonly<Record<string, unknown>>;
      readonly verification: ProjectVerification;
      /** False after a clone: `.harness/` (history, backups, plan) is local only. */
      readonly localState: boolean;
    }
  | { readonly kind: 'broken'; readonly file: string; readonly reason: string };

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

export async function readProjectState(root: string): Promise<ProjectState> {
  const planText = await readText(join(root, PLAN_FILE));
  if (planText !== undefined) {
    const plan = parseStoredPlan(planText);
    if ('error' in plan) return { kind: 'broken', file: PLAN_FILE, reason: plan.error };
    if (!isComplete(plan)) {
      return { kind: 'interrupted', plan, check: await checkStoredPlan(root, plan) };
    }
  }

  const configText = await readText(join(root, HARNESS_CONFIG_FILE));
  if (configText === undefined) return { kind: 'fresh' };
  let config: unknown;
  try {
    config = JSON.parse(configText);
  } catch {
    return { kind: 'broken', file: HARNESS_CONFIG_FILE, reason: 'JSON으로 읽을 수 없습니다.' };
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return { kind: 'broken', file: HARNESS_CONFIG_FILE, reason: 'JSON 객체가 아닙니다.' };
  }
  const harness = await readTarget(root, '.harness');
  return {
    kind: 'initialized',
    config: config as Record<string, unknown>,
    verification: await verifyProject(root, config as Record<string, unknown>),
    localState: harness.kind === 'directory',
  };
}

export interface ProjectVerification {
  readonly lock: 'present' | 'missing' | 'invalid';
  /** Preset files and other tool-owned whole files. */
  readonly files: readonly {
    readonly id: string;
    readonly path: string;
    readonly status: FileCheck;
  }[];
  readonly blocks: readonly {
    readonly id: string;
    readonly path: string;
    readonly status: FileCheck | 'invalid';
  }[];
  /** The DB is never shared; after a clone the local agent creates it. */
  readonly database: 'present' | 'absent' | 'not-selected';
  /** Number of files and blocks that differ from the lock. */
  readonly conflicts: number;
}

interface LockOutputs {
  readonly generated?: readonly { id?: unknown; path?: unknown; sha256?: unknown }[];
  readonly blocks?: readonly {
    id?: unknown;
    path?: unknown;
    syntax?: unknown;
    block?: unknown;
    sha256?: unknown;
  }[];
}

/**
 * Compares the project with `harness.lock.json`. A difference is a conflict
 * to show; nothing is repaired, rewritten or created.
 */
export async function verifyProject(
  root: string,
  config: Readonly<Record<string, unknown>>,
): Promise<ProjectVerification> {
  const paths = config.paths as Record<string, unknown> | undefined;
  const instructions = typeof paths?.instructions === 'string' ? paths.instructions : undefined;
  let database: ProjectVerification['database'] = 'not-selected';
  if (config.database === true && instructions !== undefined) {
    const target = await readTarget(root, `${instructions}/${DATABASE_FILE}`);
    database = target.kind === 'file' ? 'present' : 'absent';
  }

  const lockText = await readText(join(root, HARNESS_LOCK_FILE));
  if (lockText === undefined) {
    return { lock: 'missing', files: [], blocks: [], database, conflicts: 0 };
  }
  let lock: LockOutputs;
  try {
    lock = JSON.parse(lockText) as LockOutputs;
  } catch {
    return { lock: 'invalid', files: [], blocks: [], database, conflicts: 0 };
  }

  const files = [...(await verifyLock(root, lockText)).files];
  for (const entry of lock.generated ?? []) {
    if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
    const target = await readTarget(root, entry.path);
    const status: FileCheck =
      target.kind === 'missing'
        ? 'missing'
        : target.kind === 'file' && target.hash === entry.sha256
          ? 'ok'
          : 'modified';
    files.push({
      id: typeof entry.id === 'string' ? entry.id : entry.path,
      path: entry.path,
      status,
    });
  }

  const blocks: { id: string; path: string; status: FileCheck | 'invalid' }[] = [];
  for (const entry of lock.blocks ?? []) {
    if (typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
    const syntax: BlockSyntax = entry.syntax === 'hash' ? 'hash' : 'markdown';
    const blockId = typeof entry.block === 'string' && entry.block !== '' ? entry.block : undefined;
    const id = typeof entry.id === 'string' ? entry.id : entry.path;
    const target = await readTarget(root, entry.path);
    if (target.kind !== 'file' || target.text === undefined) {
      blocks.push({ id, path: entry.path, status: 'missing' });
      continue;
    }
    let status: FileCheck | 'invalid';
    try {
      const location = findBlock(target.text, blockMarkers(syntax, blockId));
      status =
        location.status === 'absent'
          ? 'missing'
          : location.status === 'invalid'
            ? 'invalid'
            : sha256(location.inner) === entry.sha256
              ? 'ok'
              : 'modified';
    } catch {
      status = 'invalid';
    }
    blocks.push({ id, path: entry.path, status });
  }

  const conflicts =
    files.filter((file) => file.status !== 'ok').length +
    blocks.filter((block) => block.status !== 'ok').length;
  return { lock: 'present', files, blocks, database, conflicts };
}

/** How a stored plan relates to the project now (BACKLOG B-004: mismatches are shown). */
export interface StoredPlanCheck {
  /** Unfinished items that would run on retry, and whether their baseline still holds. */
  readonly retry: readonly {
    readonly id: string;
    readonly path: string;
    readonly ready: boolean;
  }[];
  /** Written by a run that was killed before saving them; a retry only records them. */
  readonly alreadyApplied: readonly { readonly id: string; readonly path: string }[];
  /** Finished items whose file has changed since; they are not run again. */
  readonly changedSinceDone: readonly { readonly id: string; readonly path: string }[];
  /** External installs whose result is unknown and must be confirmed first. */
  readonly unknownExternal: readonly string[];
}

export async function checkStoredPlan(root: string, saved: StoredPlan): Promise<StoredPlanCheck> {
  const { plan, applied } = await settleApplied(root, saved);
  const current = async (path: string) => {
    const target = await readTarget(root, path);
    return target.kind === 'file' ? target.hash : target.kind === 'missing' ? null : 'not-a-file';
  };
  // An earlier unfinished item on the same file changes it before a later one runs.
  const touched = new Set<string>();
  const retry = [];
  for (const item of unfinishedItems(plan)) {
    let ready = true;
    if (item.baseline !== undefined && !touched.has(item.path)) {
      ready = (await current(item.path)) === item.baseline;
    }
    if (item.next !== undefined) touched.add(item.path);
    retry.push({ id: item.id, path: item.path, ready });
  }

  // The last finished write of each file is what should be there now.
  const lastDone = new Map<string, { id: string; next: string }>();
  for (const item of plan.items) {
    if (item.outcome === 'done' && item.next !== undefined) {
      lastDone.set(item.path, { id: item.id, next: item.next });
    }
  }
  const changedSinceDone = [];
  for (const [path, item] of lastDone) {
    if (touched.has(path)) continue;
    if ((await current(path)) !== sha256(item.next)) changedSinceDone.push({ id: item.id, path });
  }

  return {
    retry,
    alreadyApplied: applied.map(({ id, path }) => ({ id, path })),
    changedSinceDone,
    unknownExternal: unknownExternal(plan).map((item) => item.id),
  };
}
