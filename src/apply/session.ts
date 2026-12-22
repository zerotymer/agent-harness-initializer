import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type SkillInstallOptions, installSkill } from '../external/skills.js';
import { checkNoSymlinks } from '../plan/paths.js';
import type { Plan } from '../plan/plan.js';
import {
  PLAN_FILE,
  type StoredExternal,
  type StoredItem,
  type StoredPlan,
  isComplete,
  remainingPlan,
  settleApplied,
  storePlan,
  unfinishedItems,
  unknownExternal,
} from '../plan/stored-plan.js';
import {
  type ApplyResult,
  type ItemResult,
  applyPlan,
  newApplyId,
  removeLeftovers,
} from './apply.js';
import { type HistoryEntry, appendHistory, skillHistory } from './history.js';

/** Writes `.harness/plan.json` through a temporary file. */
export async function writeStoredPlan(root: string, stored: StoredPlan): Promise<void> {
  const check = await checkNoSymlinks(root, PLAN_FILE);
  if (!check.ok) throw new Error(check.reason);
  const absolute = join(root, PLAN_FILE);
  await mkdir(dirname(absolute), { recursive: true });
  const temporary = `${absolute}.ahi-${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(temporary, absolute);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Saves the reviewed plan before anything is applied. */
export async function startSession(
  plan: Plan,
  options: Parameters<typeof storePlan>[1],
): Promise<StoredPlan> {
  const stored = storePlan(plan, options);
  await writeStoredPlan(plan.root, stored);
  return stored;
}

export class UnconfirmedExternalError extends Error {
  constructor(readonly ids: readonly string[]) {
    super(`결과를 확인하지 않은 외부 설치가 있습니다: ${ids.join(', ')}`);
  }
}

/**
 * Settles an external install whose result is unknown (the run stopped while
 * it was going): the user checked it was installed, wants it retried, or
 * gives it up. Returns the updated plan; the caller saves it.
 */
export function resolveExternal(
  stored: StoredPlan,
  id: string,
  decision: 'installed' | 'retry' | 'skip',
): StoredPlan {
  const status =
    decision === 'installed' ? 'installed' : decision === 'retry' ? 'pending' : 'skipped';
  return {
    ...stored,
    external: stored.external.map((item) =>
      item.id === id ? { ...item, status, message: '사용자가 확인했습니다.' } : item,
    ),
  };
}

export interface SessionOptions {
  readonly signal?: AbortSignal;
  readonly onItem?: (result: ItemResult) => void;
  readonly onExternal?: (item: StoredExternal) => void;
  /** Runner, platform and terminal hand-over for `npx skills`. `root` is filled in. */
  readonly skills?: Omit<SkillInstallOptions, 'root'>;
  readonly now?: () => Date;
}

export interface SessionResult {
  readonly stored: StoredPlan;
  readonly local: ApplyResult;
  readonly complete: boolean;
}

/**
 * Runs what is unfinished in a stored plan: local items first (each still
 * checked against its baseline), then external installs once every local
 * item is done. Finished items never run again. The plan file is updated
 * after every item so a later retry starts where this one stopped; a write
 * the last run was killed before saving is recognized by its content.
 */
export async function runSession(
  root: string,
  initial: StoredPlan,
  options: SessionOptions = {},
): Promise<SessionResult> {
  const unknown = unknownExternal(initial);
  if (unknown.length > 0) throw new UnconfirmedExternalError(unknown.map((item) => item.id));
  const now = options.now ?? (() => new Date());
  let stored = initial;
  const save = async (next: StoredPlan) => {
    stored = next;
    await writeStoredPlan(root, stored);
  };

  // A killed run may have left temporary files, and writes it did not save as done.
  await removeLeftovers(root, PLAN_FILE);
  for (const item of unfinishedItems(stored)) await removeLeftovers(root, item.path);
  const { plan: settled, applied } = await settleApplied(root, stored);
  if (applied.length > 0) {
    await appendHistory(root, itemHistory(applied, now()), stored.createdAt);
    await save(settled);
  }

  // A retry gets its own apply ID, so backups of the first run are kept.
  const local = await applyPlan(remainingPlan(root, stored), {
    applyId: newApplyId(now()),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onItem === undefined ? {} : { onItem: options.onItem }),
    afterItem: async (result) => {
      // History first: if the process dies in between, the retry sees the line.
      if (result.outcome === 'done') {
        const item = stored.items.filter(({ id }) => id === result.id);
        await appendHistory(root, itemHistory(item, now()), stored.createdAt);
      }
      await save(recordResult(stored, result));
    },
  });

  if (local.complete) {
    for (const external of stored.external) {
      if (external.status === 'installed' || external.status === 'skipped') continue;
      if (options.signal?.aborted === true) break;
      // Marked first: if the process dies now, the next run asks the user.
      await save(updateExternal(stored, external.id, { status: 'running' }));
      const result = await installSkill(external.request, { ...options.skills, root });
      const status =
        result.status === 'installed'
          ? 'installed'
          : result.status === 'cancelled'
            ? 'cancelled'
            : 'failed';
      const sources = new Map([[external.id, external.request.source]]);
      await appendHistory(root, skillHistory([result], sources, now()), stored.createdAt);
      await save(updateExternal(stored, external.id, { status, message: result.message }));
      options.onExternal?.({ ...external, status, message: result.message });
    }
  }
  return { stored, local, complete: isComplete(stored) };
}

/** The stored history lines of finished items. */
function itemHistory(items: readonly StoredItem[], time: Date): HistoryEntry[] {
  return items.flatMap((item) =>
    item.history === undefined
      ? []
      : [{ time: time.toISOString(), ...item.history } as unknown as HistoryEntry],
  );
}

function recordResult(stored: StoredPlan, result: ItemResult): StoredPlan {
  return {
    ...stored,
    items: stored.items.map((item): StoredItem => {
      if (item.id !== result.id) return item;
      const rest: StoredItem = { ...item, outcome: result.outcome };
      delete (rest as { error?: string }).error;
      return result.error === undefined ? rest : { ...rest, error: result.error };
    }),
  };
}

function updateExternal(
  stored: StoredPlan,
  id: string,
  change: { status: StoredExternal['status']; message?: string },
): StoredPlan {
  return {
    ...stored,
    external: stored.external.map((item) => (item.id === id ? { ...item, ...change } : item)),
  };
}
