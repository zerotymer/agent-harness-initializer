import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillInstallResult, SkillRequest } from '../external/skills.js';
import { SKILLS_CLI } from '../external/skills.js';
import { type HookPreview, hookRegistrationId } from '../plan/hooks.js';
import { checkNoSymlinks, isNotFound } from '../plan/paths.js';
import { type PermissionPreview, permissionSpecId } from '../plan/permissions.js';
import { sha256 } from '../plan/plan.js';
import { HARNESS_DIR } from '../plan/structure.js';
import type { ApplyResult } from './apply.js';

/** Install history (BUNDLE_SPEC §7): local, append-only, one JSON object per line. */
export const HISTORY_FILE = `${HARNESS_DIR}/history.jsonl`;

export interface SkillHistoryEntry {
  readonly time: string;
  readonly kind: 'skill';
  /** The preset's skill entry. */
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly scope: 'project' | 'global';
  readonly agents: readonly string[];
  readonly ref: string | null;
  /** Resolved commit from the skills CLI's project lock, when it recorded one. */
  readonly commit: string | null;
  readonly hash: string | null;
  readonly via: string;
}

export interface HookHistoryEntry {
  readonly time: string;
  readonly kind: 'hook';
  readonly id: string;
  readonly agent: string;
  readonly event: string;
  readonly config: string;
  readonly script: string;
  readonly sha256: string;
}

/** A registration removed later; `deleted` tells whether the script was to go too. */
export interface HookRemovalEntry {
  readonly time: string;
  readonly kind: 'hook-removed';
  readonly id: string;
  readonly agent: string;
  readonly config: string;
  readonly script: string;
  readonly deleted: boolean;
}

export interface PermissionHistoryEntry {
  readonly time: string;
  readonly kind: 'permission';
  readonly agent: string;
  readonly config: string;
  /** Rules in the agent's own form, as registered. */
  readonly rules: readonly string[];
}

/** A skill removed later through the skills CLI. */
export interface SkillRemovalEntry {
  readonly time: string;
  readonly kind: 'skill-removed';
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly agents: readonly string[];
  readonly via: string;
}

export type HistoryEntry =
  | SkillHistoryEntry
  | SkillRemovalEntry
  | HookHistoryEntry
  | HookRemovalEntry
  | PermissionHistoryEntry;

/** History lines for agents whose permission rules this apply wrote. */
export function permissionHistory(
  previews: readonly PermissionPreview[],
  result: ApplyResult,
  now = new Date(),
): PermissionHistoryEntry[] {
  const done = new Set(
    result.items.filter((item) => item.outcome === 'done').map((item) => item.id),
  );
  return previews
    .filter((preview) => done.has(permissionSpecId(preview.agent)))
    .map((preview) => ({
      time: now.toISOString(),
      kind: 'permission' as const,
      agent: preview.agent,
      config: preview.configFile,
      rules: preview.entries.map((entry) => entry.text),
    }));
}

/**
 * History lines for hooks whose registration this apply wrote. Hooks that
 * were already registered, skipped or failed are not recorded.
 */
export function hookHistory(
  previews: readonly HookPreview[],
  result: ApplyResult,
  now = new Date(),
): HookHistoryEntry[] {
  const done = new Set(
    result.items.filter((item) => item.outcome === 'done').map((item) => item.id),
  );
  return previews
    .filter((preview) => done.has(hookRegistrationId(preview.id)))
    .map((preview) => ({
      time: now.toISOString(),
      kind: 'hook' as const,
      id: preview.id,
      agent: preview.agent,
      event: preview.event,
      config: preview.configFile,
      script: preview.script,
      sha256: sha256(preview.code),
    }));
}

/** History lines for the skills a run actually installed. Failures are not recorded. */
export function skillHistory(
  results: readonly SkillInstallResult[],
  sources: ReadonlyMap<string, string>,
  now = new Date(),
): SkillHistoryEntry[] {
  return results.flatMap((result) =>
    result.installed.map((skill) => ({
      time: now.toISOString(),
      kind: 'skill' as const,
      id: result.id,
      name: skill.name,
      source: skill.source ?? sources.get(result.id) ?? '',
      scope: result.scope,
      agents: skill.agents ?? [],
      ref: skill.ref ?? null,
      commit: skill.commit ?? null,
      hash: skill.hash ?? null,
      via: SKILLS_CLI,
    })),
  );
}

/** History lines for the names a removal actually removed. */
export const skillRemovalHistory = (
  request: SkillRequest,
  removed: readonly string[],
  now = new Date(),
): SkillRemovalEntry[] =>
  removed.map((name) => ({
    time: now.toISOString(),
    kind: 'skill-removed' as const,
    id: request.id,
    name,
    source: request.source,
    agents: request.agents,
    via: SKILLS_CLI,
  }));

/** An entry without its time, to compare lines of one plan. */
function entryKey(entry: object): string {
  const rest = Object.entries(entry).filter(([key]) => key !== 'time');
  return JSON.stringify(rest.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Appends entries; never rewrites what is already there. With `since` (the
 * plan's creation time), entries that plan already recorded are left out: a
 * run killed between writing history and saving the plan does not repeat them.
 */
export async function appendHistory(
  root: string,
  all: readonly HistoryEntry[],
  since?: string,
): Promise<void> {
  if (all.length === 0) return;
  const check = await checkNoSymlinks(root, HISTORY_FILE);
  if (!check.ok) throw new Error(check.reason);
  let existing = '';
  try {
    existing = await readFile(join(root, HISTORY_FILE), 'utf8');
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  const recorded = since === undefined ? new Set<string>() : recordedSince(existing, since);
  const entries = all.filter((entry) => !recorded.has(entryKey(entry)));
  if (entries.length === 0) return;
  await mkdir(join(root, HARNESS_DIR), { recursive: true });
  const lines = entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
  // A killed run may have left a cut-off line; do not glue a new one to it.
  const separator = existing === '' || existing.endsWith('\n') ? '' : '\n';
  await appendFile(join(root, HISTORY_FILE), separator + lines, 'utf8');
}

function recordedSince(text: string, since: string): Set<string> {
  const keys = new Set<string>();
  for (const line of text.split('\n')) {
    try {
      const entry: unknown = JSON.parse(line);
      if (typeof entry !== 'object' || entry === null || !('time' in entry)) continue;
      if (typeof entry.time === 'string' && entry.time >= since) keys.add(entryKey(entry));
    } catch {
      // An empty or cut-off line records nothing.
    }
  }
  return keys;
}
