import { randomBytes } from 'node:crypto';
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATABASE_SCHEMA } from '../plan/database.js';
import { checkNoSymlinks } from '../plan/paths.js';
import { type Plan, type PlannedChange, readTarget, unresolvedConflicts } from '../plan/plan.js';

export type ItemOutcome = 'done' | 'skipped' | 'failed' | 'pending';

export interface ItemResult {
  readonly id: string;
  readonly path: string;
  readonly outcome: ItemOutcome;
  readonly error?: string;
  /** Project-relative path of the copy taken before the file was changed. */
  readonly backup?: string;
}

export interface ApplyResult {
  readonly applyId: string;
  readonly items: readonly ItemResult[];
  /** True when nothing is left pending or failed. */
  readonly complete: boolean;
}

export interface ApplyOptions {
  /** Aborting stops before the next item; finished items stay as they are. */
  readonly signal?: AbortSignal;
  /** Project-relative directory for backups. */
  readonly backupDir?: string;
  readonly applyId?: string;
  readonly onItem?: (result: ItemResult) => void;
  /** Awaited before the next item starts, so its result can be saved. A rejection stops the run. */
  readonly afterItem?: (result: ItemResult) => Promise<void>;
}

export const DEFAULT_BACKUP_DIR = '.harness/backups';

export function newApplyId(now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

export class UnresolvedConflictError extends Error {
  constructor(readonly ids: readonly string[]) {
    super(`unresolved conflicts: ${ids.join(', ')}`);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Removes temporary files a killed run left next to `path`. Only names this
 * tool generates (`<file>.ahi-<8 hex>.tmp`, and SQLite's journal of one) match.
 */
export async function removeLeftovers(root: string, path: string): Promise<void> {
  if (!(await checkNoSymlinks(root, path)).ok) return;
  const directory = dirname(join(root, path));
  const prefix = `${basename(path)}.ahi-`;
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return; // No directory yet, so nothing was left there.
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    if (!/^[0-9a-f]{8}\.tmp(-journal)?$/.test(name.slice(prefix.length))) continue;
    await rm(join(directory, name), { force: true });
  }
}

/** Writes through a temporary file in the same directory, then renames over the target. */
async function writeAtomic(
  absolute: string,
  content: string,
  mode: number | undefined,
  validate?: (written: string) => void,
): Promise<void> {
  const temporary = `${absolute}.ahi-${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
    validate?.(await readFile(temporary, 'utf8'));
    if (mode !== undefined) await chmod(temporary, mode);
    await rename(temporary, absolute);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Builds the database in a temporary file, then renames it into place. */
async function createDatabase(absolute: string): Promise<void> {
  const temporary = `${absolute}.ahi-${randomBytes(4).toString('hex')}.tmp`;
  try {
    const db = new DatabaseSync(temporary);
    try {
      db.exec(DATABASE_SCHEMA);
    } finally {
      db.close();
    }
    await rename(temporary, absolute);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function backup(
  root: string,
  backupDir: string,
  applyId: string,
  path: string,
): Promise<string> {
  const relative = `${backupDir}/${applyId}/${path}`;
  const link = await checkNoSymlinks(root, relative);
  if (!link.ok) throw new Error(link.reason);
  const absolute = join(root, relative);
  await mkdir(dirname(absolute), { recursive: true });
  await copyFile(join(root, path), absolute);
  return relative;
}

async function applyChange(
  root: string,
  change: PlannedChange,
  backupDir: string,
  applyId: string,
  backedUp: Map<string, string>,
): Promise<{ backup?: string }> {
  const link = await checkNoSymlinks(root, change.path);
  if (!link.ok) throw new Error(link.reason);
  const absolute = join(root, change.path);

  if (change.spec.kind === 'directory') {
    await mkdir(absolute, { recursive: true });
    return {};
  }

  // The project may have changed between review and apply.
  const target = await readTarget(root, change.path);
  const actual =
    target.kind === 'file' ? target.hash : target.kind === 'missing' ? null : 'not-a-file';
  if (actual !== change.baseline)
    throw new Error('계획을 만든 뒤 파일이 바뀌었습니다. 다시 계획하세요.');
  if (change.spec.kind === 'database') {
    await mkdir(dirname(absolute), { recursive: true });
    await createDatabase(absolute);
    return {};
  }
  if (change.spec.kind === 'delete') {
    const copy = await backup(root, backupDir, applyId, change.path);
    await rm(absolute);
    return { backup: copy };
  }
  if (change.next === undefined) throw new Error('적용할 내용이 없습니다.');

  let copy: string | undefined;
  let mode: number | undefined;
  if (actual === null) {
    await mkdir(dirname(absolute), { recursive: true });
  } else {
    // Several changes may touch one file; only the first copy holds the original.
    copy = backedUp.get(change.path);
    if (copy === undefined) {
      copy = await backup(root, backupDir, applyId, change.path);
      backedUp.set(change.path, copy);
    }
    mode = (await stat(absolute)).mode & 0o7777;
  }
  // Agent settings are checked in the temporary file before they replace the original.
  const validate =
    change.spec.kind === 'json-merge'
      ? (written: string) => {
          JSON.parse(written);
        }
      : undefined;
  await writeAtomic(absolute, change.next, mode, validate);
  return copy === undefined ? {} : { backup: copy };
}

/**
 * Applies a reviewed plan in order. Refuses to start while a conflict is
 * unresolved, so a cancelled review changes nothing. Stops at the first
 * failure or abort and reports the rest as pending.
 */
export async function applyPlan(plan: Plan, options: ApplyOptions = {}): Promise<ApplyResult> {
  const unresolved = unresolvedConflicts(plan);
  if (unresolved.length > 0) throw new UnresolvedConflictError(unresolved.map((c) => c.spec.id));

  const applyId = options.applyId ?? newApplyId();
  const backupDir = options.backupDir ?? DEFAULT_BACKUP_DIR;
  const items: ItemResult[] = [];
  let stopped = false;
  const backedUp = new Map<string, string>();

  for (const change of plan.changes) {
    const base = { id: change.spec.id, path: change.path };
    let result: ItemResult;
    if (stopped || options.signal?.aborted === true) {
      stopped = true;
      result = { ...base, outcome: 'pending' };
    } else if (change.action === 'skip' || change.resolution === 'skip') {
      result = { ...base, outcome: 'skipped' };
    } else {
      try {
        const { backup: copy } = await applyChange(plan.root, change, backupDir, applyId, backedUp);
        result = { ...base, outcome: 'done', ...(copy === undefined ? {} : { backup: copy }) };
      } catch (error) {
        stopped = true;
        result = { ...base, outcome: 'failed', error: message(error) };
      }
    }
    items.push(result);
    await options.afterItem?.(result);
    options.onItem?.(result);
  }

  return {
    applyId,
    items,
    complete: items.every((item) => item.outcome === 'done' || item.outcome === 'skipped'),
  };
}
