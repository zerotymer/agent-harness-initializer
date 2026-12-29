import type { LoadedPreset } from '../collect/preset/repository.js';
import { AGENTS, type AgentId } from '../external/agents.js';
import { hookSpecs } from './hooks.js';
import { type PermissionChoice, permissionSpecs, resolvePermissions } from './permissions.js';
import { type BlockSyntax, normalizeContent } from './managed-block.js';
import { sha256 } from './plan.js';
import type { ChangeSpec } from './plan.js';
import type { PathSelection } from './structure.js';
import { renderTemplate } from './template.js';

/** What the user ends up with after adjusting the preset defaults. */
export interface PresetChoice {
  readonly preset: LoadedPreset;
  readonly selection: PathSelection;
  readonly database: boolean;
  /** Installed, selected agents. A preset never changes these. */
  readonly agents: readonly AgentId[];
  readonly skills: readonly string[];
  readonly hooks: readonly string[];
  /** Permission rules; absent means none (instruction 0013). */
  readonly permissions?: PermissionChoice;
}

/** The preset's defaults as a starting point for the path and DB screen. */
export function presetDefaults(preset: LoadedPreset): {
  selection: PathSelection;
  database: boolean;
  skills: string[];
  hooks: string[];
} {
  const { paths, database } = preset.manifest.defaults;
  const unsupportedHooks = new Set(
    preset.unsupported.filter((item) => item.kind === 'hook').map((item) => item.id),
  );
  return {
    selection: {
      instructions: paths.instructions,
      references: paths.references,
      output: paths.output,
      scripts: paths.scripts,
    },
    database,
    skills: preset.manifest.skills.filter((skill) => skill.selected).map((skill) => skill.id),
    hooks: preset.manifest.hooks
      .filter((hook) => hook.selected && !unsupportedHooks.has(hook.id))
      .map((hook) => hook.id),
  };
}

export class PresetPlanError extends Error {
  constructor(readonly errors: readonly string[]) {
    super(errors.join('\n'));
  }
}

/**
 * Change specs for the preset's own files and guidance templates. Files go
 * under the scripts path only; when it is not created they are shown as
 * skipped. Guidance goes into an extra block of the agent's guidance file.
 * Selected hooks of selected agents add their scripts and registrations.
 * Throws before anything changes when a template cannot be rendered.
 */
export function presetSpecs(choice: PresetChoice): ChangeSpec[] {
  const { preset, selection } = choice;
  const specs: ChangeSpec[] = [];
  const errors: string[] = [];
  const file = (source: string) => {
    const found = preset.files.get(source);
    if (found === undefined) throw new Error(`preset file was not loaded: ${source}`);
    return found;
  };

  for (const item of preset.manifest.files) {
    const scripts = selection.scripts;
    if (scripts === undefined) {
      specs.push({
        kind: 'omitted',
        id: `preset-file-${item.id}`,
        path: `scripts/${item.destination.path}`,
        reason: 'scripts 경로를 만들지 않아 설치하지 않습니다.',
      });
      continue;
    }
    specs.push({
      kind: 'file',
      id: `preset-file-${item.id}`,
      path: `${scripts}/${item.destination.path}`,
      content: file(item.source).text,
    });
  }

  const unsupported = new Set(
    preset.unsupported.filter((item) => item.kind === 'guidance').map((item) => item.id),
  );
  // Agents that share a guidance file (AGENTS.md) get a shared template once.
  const inserted = new Set<string>();
  for (const item of preset.manifest.guidance) {
    if (unsupported.has(item.id)) continue;
    const agent = item.agent as AgentId;
    if (!choice.agents.includes(agent)) continue;
    const key = `${AGENTS[agent].guidanceFile}\n${item.source}`;
    if (inserted.has(key)) continue;
    inserted.add(key);
    const rendered = renderTemplate(file(item.source).text, selection);
    if (!rendered.ok) {
      errors.push(...rendered.errors.map((error) => `${file(item.source).path}: ${error}`));
      continue;
    }
    specs.push({
      kind: 'managed-block',
      id: `preset-guidance-${item.id}`,
      path: AGENTS[agent].guidanceFile,
      syntax: 'markdown',
      blockId: `preset-${item.id}`,
      content: rendered.text,
    });
  }

  if (errors.length > 0) throw new PresetPlanError(errors);
  specs.push(...hookSpecs(preset, selection, choice.agents, choice.hooks).specs);
  if (choice.permissions !== undefined) {
    const rules = resolvePermissions(preset, choice.permissions, selection);
    specs.push(...permissionSpecs(rules, choice.agents).specs);
  }
  return specs;
}

/** How the source is recorded in shared files: no absolute paths, no credentials. */
export type RecordedSource =
  | { readonly type: 'builtin' }
  | { readonly type: 'local' }
  | { readonly type: 'git'; readonly url: string; readonly ref?: string; readonly commit: string };

export const HARNESS_CONFIG_FILE = 'harness.json';
export const HARNESS_LOCK_FILE = 'harness.lock.json';
export const SETTINGS_SCHEMA_VERSION = 1;

/** `harness.json`: the selections only (SPEC §5, BUNDLE_SPEC §7). */
export function harnessConfig(choice: PresetChoice, source: RecordedSource): string {
  const { selection } = choice;
  const config = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    source:
      source.type === 'git'
        ? { type: 'git', url: source.url, ...(source.ref === undefined ? {} : { ref: source.ref }) }
        : { type: source.type },
    preset: choice.preset.manifest.id,
    paths: {
      instructions: selection.instructions,
      ...(selection.references === undefined ? {} : { references: selection.references }),
      ...(selection.output === undefined ? {} : { output: selection.output }),
      ...(selection.scripts === undefined ? {} : { scripts: selection.scripts }),
    },
    database: choice.database,
    agents: choice.agents,
    skills: choice.skills,
    hooks: choice.hooks,
    ...(choice.permissions === undefined ? {} : { permissions: choice.permissions }),
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** A skill as the lock records it. The names let a later run remove it without the preset. */
export const lockedSkill = (skill: {
  readonly id: string;
  readonly source: string;
  readonly names?: readonly string[] | undefined;
}) => ({
  id: skill.id,
  source: skill.source,
  ...(skill.names === undefined ? {} : { names: skill.names }),
  revision: null,
});

/**
 * `harness.lock.json`: source revision, preset version and hashes of the
 * manifest and selected files. Never install results. With the plan's specs
 * it also hashes the tool-owned files and managed blocks, which a rerun
 * verifies read-only (instruction 0011).
 */
export function harnessLock(
  choice: PresetChoice,
  source: RecordedSource,
  specs: readonly ChangeSpec[] = [],
): string {
  const { preset } = choice;
  const hashed = (id: string, source: string) => {
    const found = preset.files.get(source);
    return { id, source: found?.path ?? source, sha256: found?.sha256 ?? null };
  };
  const filesInstalled = choice.selection.scripts !== undefined;
  const lock = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    source:
      source.type === 'git'
        ? { type: 'git', url: source.url, commit: source.commit }
        : { type: source.type },
    preset: {
      id: preset.manifest.id,
      version: preset.manifest.version,
      manifest: preset.manifestPath,
      manifestSha256: preset.manifestSha256,
    },
    files: filesInstalled
      ? preset.manifest.files.map((item) => ({
          ...hashed(item.id, item.source),
          destination: `${choice.selection.scripts ?? ''}/${item.destination.path}`,
        }))
      : [],
    guidance: preset.manifest.guidance
      .filter((item) => choice.agents.includes(item.agent as AgentId))
      .map((item) => hashed(item.id, item.source)),
    hooks: preset.manifest.hooks
      .filter((item) => choice.hooks.includes(item.id))
      .map((item) => hashed(item.id, item.source)),
    // Written before skills are installed, so revisions are unknown here; the skills
    // CLI records resolved commits in skills-lock.json and the tool in .harness/history.jsonl.
    skills: preset.manifest.skills
      .filter((item) => choice.skills.includes(item.id))
      .map(lockedSkill),
    ...(choice.permissions === undefined
      ? {}
      : {
          permissions: {
            sha256: sha256(
              JSON.stringify(resolvePermissions(preset, choice.permissions, choice.selection)),
            ),
          },
        }),
  };
  return `${JSON.stringify({ ...lock, ...lockedOutputs(specs) }, null, 2)}\n`;
}

/**
 * Whole files the tool owns (not kept-existing files such as the completion
 * log, not the settings files themselves, not preset files already listed)
 * and managed blocks, with content hashes.
 */
function lockedOutputs(specs: readonly ChangeSpec[]): {
  generated: { id: string; path: string; sha256: string }[];
  blocks: { id: string; path: string; syntax: BlockSyntax; block: string; sha256: string }[];
} {
  const generated = specs.flatMap((spec) =>
    spec.kind === 'file' &&
    spec.keepExisting !== true &&
    spec.path !== HARNESS_CONFIG_FILE &&
    spec.path !== HARNESS_LOCK_FILE &&
    !spec.id.startsWith('preset-file-')
      ? [{ id: spec.id, path: spec.path, sha256: sha256(spec.content) }]
      : [],
  );
  const blocks = specs.flatMap((spec) =>
    spec.kind === 'managed-block'
      ? [
          {
            id: spec.id,
            path: spec.path,
            syntax: spec.syntax,
            block: spec.blockId ?? '',
            sha256: sha256(normalizeContent(spec.content)),
          },
        ]
      : [],
  );
  return { generated, blocks };
}

/**
 * Shared settings files. Not written without agents (SPEC §5). Pass the
 * rest of the plan's specs so the lock covers what a rerun verifies.
 */
export function settingsSpecs(
  choice: PresetChoice,
  source: RecordedSource,
  specs: readonly ChangeSpec[] = [],
): ChangeSpec[] {
  if (choice.agents.length === 0) return [];
  return [
    {
      kind: 'file',
      id: 'harness-config',
      path: HARNESS_CONFIG_FILE,
      content: harnessConfig(choice, source),
    },
    {
      kind: 'file',
      id: 'harness-lock',
      path: HARNESS_LOCK_FILE,
      content: harnessLock(choice, source, specs),
    },
  ];
}
