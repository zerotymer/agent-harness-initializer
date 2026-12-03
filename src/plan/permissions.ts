import type { LoadedPreset } from '../collect/preset/repository.js';
import type { AgentId } from '../external/agents.js';
import {
  CODEX_RULES_FILE,
  DEFAULT_BUNDLES,
  PERMISSION_ADAPTERS,
  type PermissionDecision,
  type PermissionRule,
  checkRule,
  codexRulesFile,
  findBundle,
  mergeClaudePermissions,
} from '../external/permissions.js';
import type { ChangeSpec } from './plan.js';
import type { PathSelection } from './structure.js';
import { renderTemplate } from './template.js';

/** What the user picked: built-in bundles, the preset's sets and rules of their own. */
export interface PermissionChoice {
  readonly bundles: readonly string[];
  readonly sets: readonly string[];
  readonly custom: readonly PermissionRule[];
}

/** Starting point for the permissions screen: default bundles and the preset's selected sets. */
export function defaultPermissions(preset: LoadedPreset): PermissionChoice {
  return {
    bundles: [...DEFAULT_BUNDLES],
    sets: (preset.manifest.permissions ?? []).filter((set) => set.selected).map((set) => set.id),
    custom: [],
  };
}

export interface ResolvedRule {
  readonly rule: PermissionRule;
  /** `bundle:<id>`, `preset:<id>` or `custom`. */
  readonly source: string;
}

export class PermissionPlanError extends Error {
  constructor(readonly errors: readonly string[]) {
    super(errors.join('\n'));
  }
}

const ruleKey = (rule: PermissionRule) => JSON.stringify(rule);

/**
 * The chosen rules with `{{paths.*}}` filled in, duplicates removed (first
 * source wins). Throws before anything changes when a rule is invalid.
 */
export function resolvePermissions(
  preset: LoadedPreset,
  choice: PermissionChoice,
  selection: PathSelection,
): ResolvedRule[] {
  const errors: string[] = [];
  const collected: ResolvedRule[] = [];
  for (const id of choice.bundles) {
    const bundle = findBundle(id);
    if (bundle === undefined) errors.push(`알 수 없는 권한 묶음입니다: ${id}`);
    else collected.push(...bundle.rules.map((rule) => ({ rule, source: `bundle:${id}` })));
  }
  for (const id of choice.sets) {
    const set = (preset.manifest.permissions ?? []).find((item) => item.id === id);
    if (set === undefined) {
      errors.push(`preset에 없는 권한 설정입니다: ${id}`);
      continue;
    }
    const rules =
      set.bundle === undefined ? (set.rules ?? []) : (findBundle(set.bundle)?.rules ?? []);
    collected.push(...rules.map((rule) => ({ rule, source: `preset:${id}` })));
  }
  for (const rule of choice.custom) {
    const problem = checkRule(rule);
    if (problem === undefined) collected.push({ rule, source: 'custom' });
    else errors.push(`사용자 규칙: ${problem}`);
  }

  const resolved: ResolvedRule[] = [];
  const seen = new Set<string>();
  for (const item of collected) {
    const rule = renderRule(item.rule, selection);
    if ('errors' in rule) {
      errors.push(...rule.errors.map((error) => `${item.source}: ${error}`));
      continue;
    }
    const key = ruleKey(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push({ rule, source: item.source });
  }
  if (errors.length > 0) throw new PermissionPlanError(errors);
  return resolved;
}

function renderRule(
  rule: PermissionRule,
  selection: PathSelection,
): PermissionRule | { errors: readonly string[] } {
  if ('command' in rule) return rule;
  const path = 'read' in rule ? rule.read : rule.edit;
  const rendered = renderTemplate(path, selection);
  if (!rendered.ok) return { errors: rendered.errors };
  return 'read' in rule
    ? { decision: rule.decision, read: rendered.text }
    : { decision: rule.decision, edit: rendered.text };
}

/** What the user reviews for one agent before applying. */
export interface PermissionPreview {
  readonly agent: AgentId;
  readonly configFile: string;
  readonly entries: readonly {
    readonly decision: PermissionDecision;
    readonly text: string;
    readonly source: string;
  }[];
  /** Rules this agent cannot express; not applied to it. */
  readonly unsupported: readonly ResolvedRule[];
  readonly notes: string;
}

export const permissionSpecId = (agent: AgentId) => `permissions-${agent}`;

/**
 * Specs and previews for the selected agents that have a permission adapter
 * (Claude, Codex). Claude rules merge into the shared settings; Codex gets a
 * rules file of its own. Other agents get nothing.
 */
export function permissionSpecs(
  rules: readonly ResolvedRule[],
  agents: readonly AgentId[],
): { specs: ChangeSpec[]; previews: PermissionPreview[] } {
  const specs: ChangeSpec[] = [];
  const previews: PermissionPreview[] = [];
  if (rules.length === 0) return { specs, previews };

  for (const agent of agents) {
    const adapter = PERMISSION_ADAPTERS[agent];
    if (adapter === undefined) continue;
    const entries: { decision: PermissionDecision; text: string; source: string }[] = [];
    const unsupported: ResolvedRule[] = [];
    for (const item of rules) {
      const text = adapter.render(item.rule);
      if (text === undefined) unsupported.push(item);
      else entries.push({ decision: item.rule.decision, text, source: item.source });
    }
    previews.push({
      agent,
      configFile: adapter.configFile,
      entries,
      unsupported,
      notes: adapter.notes,
    });
    if (entries.length === 0) continue;

    if (agent === 'claude') {
      const wanted = entries.map((entry) => ({ decision: entry.decision, rule: entry.text }));
      specs.push({
        kind: 'json-merge',
        id: permissionSpecId(agent),
        path: adapter.configFile,
        merge: (config) => mergeClaudePermissions(config, wanted),
      });
    } else if (agent === 'codex') {
      const supported = rules.filter((item) => !unsupported.includes(item));
      specs.push({
        kind: 'file',
        id: permissionSpecId(agent),
        path: CODEX_RULES_FILE,
        content: codexRulesFile(supported),
      });
    }
  }
  return { specs, previews };
}
