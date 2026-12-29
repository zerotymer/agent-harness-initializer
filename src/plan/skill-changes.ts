import type { ManagedSkill, SkillState } from '../collect/skill-state.js';
import { SKILLS_LOCK_FILE, type SkillRequest } from '../external/skills.js';
import { editAgentSkills, editCommonSkills, skillItem } from './guidance.js';
import type { ChangeSpec } from './plan.js';
import { HARNESS_CONFIG_FILE, HARNESS_LOCK_FILE, lockedSkill } from './preset.js';
import { entries, guidanceEdits, merged, rehashedBlocks } from './settings-edit.js';

/**
 * Adding and removing skills after the first setup (B-002, instruction 0020).
 * Skill files and `skills-lock.json` belong to the skills CLI: only its
 * commands change them. This plans the guidance lines and the shared settings.
 */
export type SkillTarget = 'install' | 'remove';

export interface SkillChanges {
  readonly specs: ChangeSpec[];
  readonly installs: readonly SkillRequest[];
  readonly removals: readonly SkillRequest[];
  /** Edited names that will be deleted (a copy is kept in the backups). */
  readonly modified: readonly string[];
  /** Names that only leave the settings: another entry or the user has them. */
  readonly kept: readonly string[];
}

/** Listed, with every known name in place. */
export const isInstalled = (skill: ManagedSkill): boolean =>
  skill.listed && skill.parts.every((part) => part.status === 'ok' || part.status === 'modified');

/** Reads the project only for the guidance blocks. */
export async function skillChanges(
  root: string,
  state: SkillState,
  targets: ReadonlyMap<string, SkillTarget>,
): Promise<SkillChanges> {
  const removed = state.skills.filter(
    (skill) => skill.listed && targets.get(skill.id) === 'remove',
  );
  const installed = state.skills.filter((skill) => targets.get(skill.id) === 'install');
  for (const skill of removed) if (skill.noRemove !== undefined) throw new Error(skill.noRemove);
  for (const skill of installed)
    if (skill.noInstall !== undefined) throw new Error(skill.noInstall);

  const request = (skill: ManagedSkill, names = skill.names): SkillRequest => ({
    id: skill.id,
    source: skill.source,
    ...(names === undefined ? {} : { names }),
    agents: state.agents,
    scope: 'project',
  });
  const staying = new Set(
    state.skills
      .filter((skill) => !removed.includes(skill) && (skill.listed || installed.includes(skill)))
      .flatMap((skill) => skill.names ?? []),
  );
  const removals: SkillRequest[] = [];
  const modified: string[] = [];
  const kept: string[] = [];
  for (const skill of removed) {
    const gone: string[] = [];
    for (const part of skill.parts) {
      if (part.status === 'foreign' || staying.has(part.name)) kept.push(part.name);
      else {
        // Also a missing one: the CLI's lock may still list it.
        gone.push(part.name);
        if (part.status === 'modified') modified.push(part.name);
      }
    }
    if (gone.length > 0) removals.push(request(skill, gone));
  }

  const added = installed.filter((skill) => !skill.listed);
  const remaining = state.skills.some(
    (skill) => installed.includes(skill) || (skill.listed && !removed.includes(skill)),
  );
  const items = added.map((skill) => skillItem(request(skill)));
  // Names found in the history were not known when the line was written.
  const lines = removed.flatMap((skill) => [
    skillItem(request(skill)).name,
    skillItem({ ...request(skill), names: undefined }).name,
  ]);
  const blocks = await guidanceEdits(root, state.agents, {
    common: (text) => editCommonSkills(text, items, lines),
    agent: (text) =>
      items.length === 0 && removed.length === 0
        ? text
        : editAgentSkills(text, SKILLS_LOCK_FILE, remaining),
  });

  const drop = new Set(removed.map((skill) => skill.id));
  const specs: ChangeSpec[] = [
    ...blocks,
    {
      kind: 'json-merge',
      id: 'harness-config',
      path: HARNESS_CONFIG_FILE,
      unchanged: '바뀐 내용이 없습니다.',
      merge: (config) => {
        const current = Array.isArray(config.skills) ? (config.skills as unknown[]) : [];
        const left = current.filter((id) => !drop.has(id as string));
        const ids = added.map((skill) => skill.id).filter((id) => !left.includes(id));
        return merged(config, { ...config, skills: [...left, ...ids] });
      },
    },
    {
      kind: 'json-merge',
      id: 'harness-lock',
      path: HARNESS_LOCK_FILE,
      unchanged: '바뀐 내용이 없습니다.',
      merge: (lock) =>
        merged(lock, {
          ...lock,
          skills: [
            ...entries(lock.skills).filter((entry) => !drop.has(entry.id as string)),
            ...added.map(lockedSkill),
          ],
          blocks: rehashedBlocks(lock, blocks),
        }),
    },
  ];
  return { specs, installs: installed.map((skill) => request(skill)), removals, modified, kept };
}
