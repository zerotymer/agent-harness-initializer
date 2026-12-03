import type { SkillRequest } from '../external/skills.js';
import type { BlockSyntax } from './managed-block.js';
import type { ChangeAction, ChangeSpec, ConflictResolution, Plan, PlannedChange } from './plan.js';

/**
 * The reviewed plan saved as `.harness/plan.json` before applying
 * (SPEC §5, BUNDLE_SPEC §7). An interrupted or partly failed run is retried
 * from this same plan: only items that did not finish run again, each still
 * guarded by its baseline hash. It is local state, never shared.
 */
export const PLAN_FILE = '.harness/plan.json';
export const STORED_PLAN_VERSION = 1;

export type StoredOutcome = 'pending' | 'done' | 'skipped' | 'failed';

export interface StoredItem {
  readonly id: string;
  readonly kind: ChangeSpec['kind'];
  readonly path: string;
  readonly action: ChangeAction;
  /** As in PlannedChange: null "must not exist", absent "not checked". */
  readonly baseline?: string | null;
  readonly next?: string;
  readonly resolution?: ConflictResolution;
  readonly outcome: StoredOutcome;
  readonly error?: string;
  /** History line (without time) appended when the item is done. */
  readonly history?: Readonly<Record<string, unknown>>;
}

/**
 * `running` left behind means the run stopped while the external command
 * was going: its result is unknown and must be confirmed before a retry.
 */
export type ExternalStatus =
  'pending' | 'running' | 'installed' | 'failed' | 'cancelled' | 'skipped';

export interface StoredExternal {
  readonly id: string;
  readonly kind: 'skill';
  readonly request: SkillRequest;
  readonly status: ExternalStatus;
  readonly message?: string;
}

export interface StoredPlan {
  readonly schemaVersion: number;
  /** The first apply's ID; retries use their own IDs for backups. */
  readonly applyId: string;
  readonly createdAt: string;
  readonly items: readonly StoredItem[];
  readonly external: readonly StoredExternal[];
}

/** Saves a reviewed plan. Unresolved conflicts cannot be saved (applyPlan refuses them too). */
export function storePlan(
  plan: Plan,
  options: {
    applyId: string;
    now?: Date;
    history?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
    skills?: readonly SkillRequest[];
  },
): StoredPlan {
  const items = plan.changes.map((change): StoredItem => {
    const skipped = change.action === 'skip' || change.resolution === 'skip';
    const history = options.history?.get(change.spec.id);
    return {
      id: change.spec.id,
      kind: change.spec.kind,
      path: change.path,
      action: change.action,
      ...(change.baseline === undefined ? {} : { baseline: change.baseline }),
      ...(change.next === undefined || skipped ? {} : { next: change.next }),
      ...(change.resolution === undefined ? {} : { resolution: change.resolution }),
      outcome: skipped ? 'skipped' : 'pending',
      ...(history === undefined ? {} : { history }),
    };
  });
  return {
    schemaVersion: STORED_PLAN_VERSION,
    applyId: options.applyId,
    createdAt: (options.now ?? new Date()).toISOString(),
    items,
    external: (options.skills ?? []).map((request) => ({
      id: request.id,
      kind: 'skill' as const,
      request,
      status: 'pending' as const,
    })),
  };
}

export const unfinishedItems = (stored: StoredPlan) =>
  stored.items.filter((item) => item.outcome === 'pending' || item.outcome === 'failed');

export const unfinishedExternal = (stored: StoredPlan) =>
  stored.external.filter((item) => item.status !== 'installed' && item.status !== 'skipped');

export const unknownExternal = (stored: StoredPlan) =>
  stored.external.filter((item) => item.status === 'running');

export function isComplete(stored: StoredPlan): boolean {
  return unfinishedItems(stored).length === 0 && unfinishedExternal(stored).length === 0;
}

/**
 * The unfinished items as a plan for applyPlan. Specs are rebuilt from the
 * stored data: apply only needs the kind, the ID and the saved text.
 */
export function remainingPlan(root: string, stored: StoredPlan): Plan {
  const changes = unfinishedItems(stored).map((item): PlannedChange => {
    const spec = storedSpec(item);
    return {
      spec,
      path: item.path,
      action: item.action,
      overwritable: false,
      ...(item.baseline === undefined ? {} : { baseline: item.baseline }),
      ...(item.next === undefined ? {} : { next: item.next }),
      ...(item.resolution === undefined ? {} : { resolution: item.resolution }),
    };
  });
  return { root, changes };
}

function storedSpec(item: StoredItem): ChangeSpec {
  const { id, path } = item;
  const content = item.next ?? '';
  switch (item.kind) {
    case 'directory':
    case 'database':
      return { kind: item.kind, id, path };
    case 'file':
      return { kind: 'file', id, path, content };
    case 'omitted':
      return { kind: 'omitted', id, path, reason: '' };
    case 'managed-block':
      return { kind: 'managed-block', id, path, syntax: 'markdown' as BlockSyntax, content };
    case 'json-merge':
      return {
        kind: 'json-merge',
        id,
        path,
        merge: () => ({ ok: false, reason: '저장된 계획은 다시 병합하지 않습니다.' }),
      };
  }
}

const OUTCOMES: readonly string[] = ['pending', 'done', 'skipped', 'failed'];
const STATUSES: readonly string[] = [
  'pending',
  'running',
  'installed',
  'failed',
  'cancelled',
  'skipped',
];
const KINDS: readonly string[] = [
  'directory',
  'file',
  'database',
  'omitted',
  'json-merge',
  'managed-block',
];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parses `.harness/plan.json`; a damaged file is reported, never guessed at. */
export function parseStoredPlan(text: string): StoredPlan | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: 'JSON으로 읽을 수 없습니다.' };
  }
  if (!isObject(value) || value.schemaVersion !== STORED_PLAN_VERSION) {
    return { error: '지원하지 않는 형식입니다.' };
  }
  const { applyId, createdAt, items, external } = value;
  if (typeof applyId !== 'string' || typeof createdAt !== 'string') {
    return { error: 'applyId·createdAt이 없습니다.' };
  }
  if (!Array.isArray(items) || !Array.isArray(external)) return { error: '항목 목록이 없습니다.' };
  for (const item of items) {
    if (
      !isObject(item) ||
      typeof item.id !== 'string' ||
      typeof item.path !== 'string' ||
      typeof item.kind !== 'string' ||
      !KINDS.includes(item.kind) ||
      typeof item.outcome !== 'string' ||
      !OUTCOMES.includes(item.outcome) ||
      (item.next !== undefined && typeof item.next !== 'string') ||
      (item.baseline !== undefined && item.baseline !== null && typeof item.baseline !== 'string')
    ) {
      return { error: '잘못된 항목이 있습니다.' };
    }
  }
  for (const item of external) {
    if (
      !isObject(item) ||
      typeof item.id !== 'string' ||
      item.kind !== 'skill' ||
      !isObject(item.request) ||
      typeof item.status !== 'string' ||
      !STATUSES.includes(item.status)
    ) {
      return { error: '잘못된 외부 설치 항목이 있습니다.' };
    }
  }
  return value as unknown as StoredPlan;
}
