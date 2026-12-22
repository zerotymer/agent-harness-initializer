import type { AgentId } from './agents.js';
import type { JsonObject, Merged } from './hooks.js';

/**
 * Permission rules (instruction 0013). Presets and users write rules in one
 * common model; adapters turn them into each agent's own format. Only Claude
 * Code (`permissions` in .claude/settings.json) and Codex (`.codex/rules/`)
 * are supported; both checked against the official docs on 2026-12-03.
 */
export type PermissionDecision = 'allow' | 'ask' | 'deny';
export const PERMISSION_DECISIONS: readonly PermissionDecision[] = ['allow', 'ask', 'deny'];

export type PermissionRule =
  /** A command whose leading words are exactly these tokens. */
  | { readonly decision: PermissionDecision; readonly command: readonly string[] }
  /** Reading files matching a project-relative glob. */
  | { readonly decision: PermissionDecision; readonly read: string }
  /** Editing files matching a project-relative glob. */
  | { readonly decision: PermissionDecision; readonly edit: string };

const TOKEN = /^[^\s*"'`$;&|<>()\\{}[\]]+$/;
const GLOB = /^[\w.\-*/{}@+À-￿ ]+$/u;

/** Why a rule is not acceptable, or undefined. Paths may still hold {{paths.*}} variables. */
export function checkRule(rule: PermissionRule): string | undefined {
  if (!PERMISSION_DECISIONS.includes(rule.decision))
    return `잘못된 decision입니다: ${rule.decision}`;
  if ('command' in rule) {
    if (rule.command.length === 0) return '명령이 비어 있습니다.';
    const bad = rule.command.find((token) => !TOKEN.test(token));
    if (bad !== undefined) return `명령 토큰으로 쓸 수 없는 값입니다: ${JSON.stringify(bad)}`;
    if (rule.decision === 'allow' && rule.command.length < 2) {
      return `허용 규칙은 하위 명령까지 지정해야 합니다(범위가 너무 넓음): ${rule.command.join(' ')}`;
    }
    return undefined;
  }
  const path = 'read' in rule ? rule.read : rule.edit;
  if (
    path === '' ||
    path.startsWith('/') ||
    path.startsWith('~') ||
    path.split('/').includes('..') ||
    !GLOB.test(path)
  ) {
    return `프로젝트 상대 경로 패턴이어야 합니다: ${JSON.stringify(path)}`;
  }
  return undefined;
}

export function describeRule(rule: PermissionRule): string {
  const target =
    'command' in rule
      ? `명령 ${rule.command.join(' ')}`
      : 'read' in rule
        ? `읽기 ${rule.read}`
        : `수정 ${rule.edit}`;
  return `${rule.decision} ${target}`;
}

export interface PermissionBundle {
  readonly id: string;
  readonly name: string;
  readonly rules: readonly PermissionRule[];
}

/** Built-in bundles. Provisional: the list and defaults will be revised (instruction 0013). */
export const BUILTIN_BUNDLES: readonly PermissionBundle[] = [
  {
    id: 'git-read',
    name: 'Git 조회 명령 허용',
    // Not all of `git branch`: it also deletes and renames.
    rules: [
      ['git', 'status'],
      ['git', 'diff'],
      ['git', 'log'],
      ['git', 'show'],
      ['git', 'branch', '--list'],
      ['git', 'branch', '--show-current'],
    ].map((command) => ({ decision: 'allow' as const, command })),
  },
  {
    id: 'git-write-ask',
    name: 'Git 변경 명령은 확인',
    rules: ['commit', 'push', 'reset', 'rebase'].map((sub) => ({
      decision: 'ask' as const,
      command: ['git', sub],
    })),
  },
  {
    id: 'npm-scripts',
    name: 'npm 검사·빌드 스크립트 허용',
    rules: [
      ['npm', 'test'],
      ['npm', 'run', 'test'],
      ['npm', 'run', 'lint'],
      ['npm', 'run', 'build'],
      ['npm', 'run', 'typecheck'],
    ].map((command) => ({ decision: 'allow' as const, command })),
  },
  {
    id: 'protect-secrets',
    name: '비밀 파일 읽기·수정 거부',
    rules: ['.env', '.env.*', '**/*.pem', '**/*.key'].flatMap((path) => [
      { decision: 'deny' as const, read: path },
      { decision: 'deny' as const, edit: path },
    ]),
  },
  {
    id: 'no-destructive',
    name: '파괴적 명령 거부',
    rules: [
      ['rm', '-rf'],
      ['rm', '-fr'],
      ['sudo'],
      ['git', 'push', '--force'],
      ['git', 'push', '-f'],
      ['git', 'clean', '-fdx'],
    ].map((command) => ({ decision: 'deny' as const, command })),
  },
];

/** Provisional default selection. */
export const DEFAULT_BUNDLES: readonly string[] = ['protect-secrets'];

export function findBundle(id: string): PermissionBundle | undefined {
  return BUILTIN_BUNDLES.find((bundle) => bundle.id === id);
}

export interface PermissionAdapter {
  readonly agent: AgentId;
  readonly docsUrl: string;
  readonly configFile: string;
  /** Shown before applying: when rules apply and their limits. */
  readonly notes: string;
  /** The agent's form of a rule, or undefined when the agent cannot express it. */
  readonly render: (rule: PermissionRule) => string | undefined;
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Claude Code: permissions.allow/ask/deny in .claude/settings.json, evaluated
// deny, then ask, then allow. https://code.claude.com/docs/en/permissions
export const CLAUDE_PERMISSIONS: PermissionAdapter = {
  agent: 'claude',
  docsUrl: 'https://code.claude.com/docs/en/permissions',
  configFile: '.claude/settings.json',
  notes:
    '거부(deny)·확인(ask)은 바로, 허용(allow)은 작업 공간을 신뢰한 뒤 적용됩니다. 규칙은 deny → ask → allow 순으로 평가됩니다. Bash 거부 규칙은 절대 경로 실행이나 sh -c 같은 우회를 막지 못합니다.',
  render(rule) {
    if ('command' in rule) return `Bash(${rule.command.join(' ')} *)`;
    if ('read' in rule) return `Read(./${rule.read})`;
    return `Edit(./${rule.edit})`;
  },
};

/** Adds Claude rule strings to permissions.<decision>, keeping everything else. */
export function mergeClaudePermissions(
  config: JsonObject,
  entries: readonly { decision: PermissionDecision; rule: string }[],
): Merged {
  const permissions = config.permissions ?? {};
  if (!isObject(permissions)) return { ok: false, reason: '"permissions"가 객체가 아닙니다.' };
  const next: JsonObject = { ...permissions };
  let changed = false;
  for (const decision of PERMISSION_DECISIONS) {
    const wanted = entries.filter((entry) => entry.decision === decision).map((e) => e.rule);
    if (wanted.length === 0) continue;
    const list = permissions[decision] ?? [];
    if (!Array.isArray(list)) {
      return { ok: false, reason: `"permissions.${decision}"가 배열이 아닙니다.` };
    }
    const missing = [...new Set(wanted)].filter((rule) => !list.includes(rule));
    if (missing.length === 0) continue;
    next[decision] = [...(list as unknown[]), ...missing];
    changed = true;
  }
  return changed
    ? { ok: true, value: { ...config, permissions: next }, changed }
    : { ok: true, value: config, changed };
}

// Codex: Starlark prefix_rule in .codex/rules/*.rules; the most restrictive
// matching decision wins. https://developers.openai.com/codex/rules
export const CODEX_RULES_FILE = '.codex/rules/agent-harness-initializer.rules';
const CODEX_DECISIONS: Readonly<Record<PermissionDecision, string>> = {
  allow: 'allow',
  ask: 'prompt',
  deny: 'forbidden',
};

export const CODEX_PERMISSIONS: PermissionAdapter = {
  agent: 'codex',
  docsUrl: 'https://developers.openai.com/codex/rules',
  configFile: CODEX_RULES_FILE,
  notes:
    '신뢰한 프로젝트에서만 읽힙니다. 여러 규칙이 맞으면 가장 엄격한 결정(forbidden > prompt > allow)이 적용되고, allow는 샌드박스 밖에서 확인 없이 실행합니다. 파일 읽기·수정 규칙은 Codex에 없어 적용하지 않습니다.',
  render(rule) {
    if (!('command' in rule)) return undefined;
    const pattern = rule.command.map((token) => JSON.stringify(token)).join(', ');
    return `prefix_rule(pattern = [${pattern}], decision = "${CODEX_DECISIONS[rule.decision]}")`;
  },
};

/** The whole rules file the tool owns. User rules belong in other files. */
export function codexRulesFile(rules: readonly { rule: PermissionRule; source: string }[]): string {
  const lines = [
    '# Generated by agent-harness-initializer. Put your own rules in another .rules file.',
    '',
  ];
  for (const { rule, source } of rules) {
    if (!('command' in rule)) continue;
    lines.push(
      'prefix_rule(',
      `    pattern = [${rule.command.map((token) => JSON.stringify(token)).join(', ')}],`,
      `    decision = "${CODEX_DECISIONS[rule.decision]}",`,
      `    justification = ${JSON.stringify(`agent-harness-initializer: ${source}`)},`,
      ')',
      '',
    );
  }
  return lines.join('\n');
}

export const PERMISSION_ADAPTERS: Readonly<Partial<Record<AgentId, PermissionAdapter>>> = {
  claude: CLAUDE_PERMISSIONS,
  codex: CODEX_PERMISSIONS,
};
