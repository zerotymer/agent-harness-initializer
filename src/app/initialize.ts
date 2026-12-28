import type { LoadedPreset } from '../collect/preset/repository.js';
import type { AgentId } from '../external/agents.js';
import { SKILLS_AGENT_TARGETS, SKILLS_LOCK_FILE, type SkillRequest } from '../external/skills.js';
import { type InstalledItem, guidanceSpecs } from '../plan/guidance.js';
import { type HookPreview, hookRegistrationId, hookSpecs } from '../plan/hooks.js';
import {
  type PermissionChoice,
  type PermissionPreview,
  permissionSpecId,
  permissionSpecs,
  resolvePermissions,
} from '../plan/permissions.js';
import {
  type PresetChoice,
  type RecordedSource,
  presetSpecs,
  settingsSpecs,
} from '../plan/preset.js';
import { type ChangeSpec, sha256 } from '../plan/plan.js';
import { type PathSelection, structureSpecs } from '../plan/structure.js';

/**
 * Everything the user chose on the screens, ready to turn into a plan
 * (SPEC §3 steps 3–5). `agents` holds only installed, checked agents; empty
 * means the paths-only flow (SPEC §3 "agent가 없는 경우").
 */
export interface InitChoices {
  readonly preset: LoadedPreset;
  readonly source: RecordedSource;
  readonly selection: PathSelection;
  readonly database: boolean;
  readonly agents: readonly AgentId[];
  readonly skills: readonly string[];
  readonly hooks: readonly string[];
  readonly permissions?: PermissionChoice;
}

export interface InitBuild {
  readonly specs: ChangeSpec[];
  readonly hookPreviews: readonly HookPreview[];
  readonly permissionPreviews: readonly PermissionPreview[];
  readonly skillRequests: readonly SkillRequest[];
  /** History lines (without time) keyed by spec ID, recorded when the item is done. */
  readonly history: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** Set for a hook change in an initialized project. */
  readonly purpose?: 'hooks';
}

/** Skills install for every selected agent the skills CLI can target, in the project. */
export function skillRequests(
  preset: LoadedPreset,
  skills: readonly string[],
  agents: readonly AgentId[],
): SkillRequest[] {
  const targets = agents.filter((agent) => SKILLS_AGENT_TARGETS[agent] !== undefined);
  if (targets.length === 0) return [];
  return preset.manifest.skills
    .filter((skill) => skills.includes(skill.id))
    .map((skill) => ({
      id: skill.id,
      source: skill.source,
      ...(skill.names === undefined ? {} : { names: skill.names }),
      agents: targets,
      scope: 'project' as const,
    }));
}

/**
 * All change specs of one initialization, in apply order: structure,
 * guidance and README, preset files, hooks and permissions, then the shared
 * settings files whose lock hashes everything before them. Reads the project
 * only to decide where `.gitkeep` is needed. Throws (PresetPlanError,
 * PermissionPlanError) before anything changes.
 */
export async function buildInitialization(root: string, choices: InitChoices): Promise<InitBuild> {
  const pathsOnly = choices.agents.length === 0;
  const database = !pathsOnly && choices.database;
  const structure = await structureSpecs(root, choices.selection, { database });
  if (pathsOnly) {
    return {
      specs: structure,
      hookPreviews: [],
      permissionPreviews: [],
      skillRequests: [],
      history: new Map(),
    };
  }

  const choice: PresetChoice = {
    preset: choices.preset,
    selection: choices.selection,
    database,
    agents: choices.agents,
    skills: choices.skills,
    hooks: choices.hooks,
    ...(choices.permissions === undefined ? {} : { permissions: choices.permissions }),
  };
  const hookPreviews = hookSpecs(
    choices.preset,
    choices.selection,
    choices.agents,
    choices.hooks,
  ).previews;
  const permissionPreviews =
    choices.permissions === undefined
      ? []
      : permissionSpecs(
          resolvePermissions(choices.preset, choices.permissions, choices.selection),
          choices.agents,
        ).previews;
  const requests = skillRequests(choices.preset, choices.skills, choices.agents);

  const skillItems: InstalledItem[] = requests.map((request) => ({
    name:
      request.names === undefined
        ? request.source
        : `${request.source} (${request.names.join(', ')})`,
    location: SKILLS_LOCK_FILE,
    agents: request.agents,
  }));
  const hookItems: InstalledItem[] = hookPreviews.map((preview) => ({
    name: `${preview.id} (${preview.event})`,
    location: preview.script,
    agents: [preview.agent],
  }));

  const specs = [
    ...structure,
    ...guidanceSpecs({
      selection: choices.selection,
      database,
      agents: choices.agents,
      skills: skillItems,
      hooks: hookItems,
    }),
    ...presetSpecs(choice),
  ];

  const history = new Map<string, Readonly<Record<string, unknown>>>();
  for (const preview of hookPreviews) {
    history.set(hookRegistrationId(preview.id), {
      kind: 'hook',
      id: preview.id,
      agent: preview.agent,
      event: preview.event,
      config: preview.configFile,
      script: preview.script,
      sha256: sha256(preview.code),
    });
  }
  for (const preview of permissionPreviews) {
    if (preview.entries.length === 0) continue;
    history.set(permissionSpecId(preview.agent), {
      kind: 'permission',
      agent: preview.agent,
      config: preview.configFile,
      rules: preview.entries.map((entry) => entry.text),
    });
  }

  return {
    specs: [...specs, ...settingsSpecs(choice, choices.source, specs)],
    hookPreviews,
    permissionPreviews,
    skillRequests: requests,
    history,
  };
}
