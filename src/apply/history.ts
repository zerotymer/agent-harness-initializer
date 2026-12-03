import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SkillInstallResult } from '../external/skills.js';
import { SKILLS_CLI } from '../external/skills.js';
import { checkNoSymlinks } from '../plan/paths.js';
import { HARNESS_DIR } from '../plan/structure.js';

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

export type HistoryEntry = SkillHistoryEntry;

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

/** Appends entries; never rewrites what is already there. */
export async function appendHistory(root: string, entries: readonly HistoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const check = await checkNoSymlinks(root, HISTORY_FILE);
  if (!check.ok) throw new Error(check.reason);
  await mkdir(join(root, HARNESS_DIR), { recursive: true });
  const lines = entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
  await appendFile(join(root, HISTORY_FILE), lines, 'utf8');
}
