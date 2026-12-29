import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  type SkillInstallOptions,
  type SkillRequest,
  installSkill,
  removeSkill,
  traceSkill,
} from '../external/skills.js';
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
  DEFAULT_BACKUP_DIR,
  type ItemResult,
  applyPlan,
  newApplyId,
  removeLeftovers,
} from './apply.js';
import { type HistoryEntry, appendHistory, skillHistory, skillRemovalHistory } from './history.js';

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
  const applyId = newApplyId(now());
  const local = await applyPlan(remainingPlan(root, stored), {
    applyId,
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
      const run = external.kind === 'skill-removal' ? runRemoval : runInstall;
      const { status, message, history } = await run(external.request, {
        root,
        skills: options.skills ?? {},
        applyId,
        now,
      });
      await appendHistory(root, history, stored.createdAt);
      await save(updateExternal(stored, external.id, { status, message }));
      options.onExternal?.({ ...external, status, message });
    }
  }
  return { stored, local, complete: isComplete(stored) };
}

interface ExternalContext {
  readonly root: string;
  readonly skills: Omit<SkillInstallOptions, 'root'>;
  readonly applyId: string;
  readonly now: () => Date;
}

interface ExternalOutcome {
  readonly status: 'installed' | 'failed' | 'cancelled';
  readonly message: string;
  readonly history: readonly HistoryEntry[];
}

async function runInstall(
  request: SkillRequest,
  { root, skills, now }: ExternalContext,
): Promise<ExternalOutcome> {
  const result = await installSkill(request, { ...skills, root });
  const sources = new Map([[request.id, request.source]]);
  return { ...result, history: skillHistory([result], sources, now()) };
}

/** Copies the skill folders first: the CLI deletes them, edited or not. */
async function runRemoval(
  request: SkillRequest,
  { root, skills, applyId, now }: ExternalContext,
): Promise<ExternalOutcome> {
  try {
    await backupSkills(root, applyId, request);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      status: 'failed',
      message: `백업하지 못해 제거하지 않았습니다: ${reason}`,
      history: [],
    };
  }
  const result = await removeSkill(request, { ...skills, root });
  return {
    status: result.status === 'removed' ? 'installed' : 'failed',
    message: result.message,
    history: skillRemovalHistory(request, result.removed, now()),
  };
}

async function backupSkills(root: string, applyId: string, request: SkillRequest): Promise<void> {
  for (const name of request.names ?? []) {
    const { paths } = await traceSkill(root, request.agents, name, request.source);
    for (const path of paths) {
      // A link into the shared copy: that one is backed up itself.
      if ((await lstat(join(root, path))).isSymbolicLink()) continue;
      const target = `${DEFAULT_BACKUP_DIR}/${applyId}/${path}`;
      const check = await checkNoSymlinks(root, target);
      if (!check.ok) throw new Error(check.reason);
      await cp(join(root, path), join(root, target), { recursive: true, verbatimSymlinks: true });
    }
  }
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
