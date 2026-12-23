import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import { permissionHistory } from '../src/apply/history.js';
import {
  type LoadedPreset,
  PresetError,
  loadPreset,
  readRegistry,
} from '../src/collect/preset/repository.js';
import { parseManifest } from '../src/collect/preset/schema.js';
import {
  BUILTIN_BUNDLES,
  CLAUDE_PERMISSIONS,
  CODEX_PERMISSIONS,
  CODEX_RULES_FILE,
  checkRule,
  codexRulesFile,
} from '../src/external/permissions.js';
import {
  PermissionPlanError,
  defaultPermissions,
  permissionSpecs,
  resolvePermissions,
} from '../src/plan/permissions.js';
import { planChanges } from '../src/plan/plan.js';
import { harnessConfig, harnessLock, presetDefaults, presetSpecs } from '../src/plan/preset.js';

const TEAM_A = join(import.meta.dirname, '../examples/presets-team-a');

async function loadFrom(root: string, id: string): Promise<LoadedPreset> {
  const entry = (await readRegistry(root)).find((item) => item.id === id);
  if (entry === undefined) throw new Error(`no preset ${id}`);
  return loadPreset(root, entry);
}

let dir: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ahi-perm-'));
  root = join(dir, '권한 project');
  await mkdir(root);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('rule model', () => {
  it('accepts narrow rules and rejects broad allows, shell syntax and escaping paths', () => {
    expect(checkRule({ decision: 'allow', command: ['git', 'status'] })).toBeUndefined();
    expect(checkRule({ decision: 'deny', command: ['sudo'] })).toBeUndefined();
    expect(checkRule({ decision: 'deny', read: '{{paths.references}}/비밀/**' })).toBeUndefined();
    expect(checkRule({ decision: 'allow', command: ['git'] })).toMatch(/범위가 너무 넓음/);
    expect(checkRule({ decision: 'deny', command: ['rm', '-rf;'] })).toMatch(/토큰/);
    expect(checkRule({ decision: 'deny', command: ['git', '*'] })).toMatch(/토큰/);
    expect(checkRule({ decision: 'deny', read: '../x' })).toMatch(/상대 경로/);
    expect(checkRule({ decision: 'deny', edit: '/etc/passwd' })).toMatch(/상대 경로/);
  });

  it('keeps every built-in bundle valid', () => {
    for (const bundle of BUILTIN_BUNDLES) {
      for (const rule of bundle.rules) expect(checkRule(rule), bundle.id).toBeUndefined();
    }
  });

  it('renders the common model per agent', () => {
    expect(CLAUDE_PERMISSIONS.render({ decision: 'allow', command: ['git', 'status'] })).toBe(
      'Bash(git status *)',
    );
    expect(CLAUDE_PERMISSIONS.render({ decision: 'deny', read: '.env' })).toBe('Read(./.env)');
    expect(CLAUDE_PERMISSIONS.render({ decision: 'deny', edit: 'docs/**' })).toBe(
      'Edit(./docs/**)',
    );
    expect(CODEX_PERMISSIONS.render({ decision: 'ask', command: ['git', 'push'] })).toBe(
      'prefix_rule(pattern = ["git", "push"], decision = "prompt")',
    );
    expect(CODEX_PERMISSIONS.render({ decision: 'deny', read: '.env' })).toBeUndefined();
    expect(
      codexRulesFile([{ rule: { decision: 'deny', command: ['sudo'] }, source: 'bundle:x' }]),
    ).toContain(
      'prefix_rule(\n    pattern = ["sudo"],\n    decision = "forbidden",\n    justification = "agent-harness-initializer: bundle:x",\n)',
    );
  });
});

describe('preset format (v1 optional field)', () => {
  const base = async () =>
    JSON.parse(await readFile(join(TEAM_A, 'presets/basic/harness-preset.json'), 'utf8')) as Record<
      string,
      unknown
    >;

  it('still accepts manifests without permissions', async () => {
    const manifest = await base();
    delete manifest.permissions;
    expect(parseManifest(manifest).ok).toBe(true);
  });

  it('rejects a set with both or neither of bundle and rules, and unknown fields', async () => {
    for (const set of [
      { id: 'a', selected: true },
      { id: 'a', selected: true, bundle: 'git-read', rules: [{ decision: 'deny', read: 'x' }] },
      { id: 'a', selected: true, rules: [{ decision: 'deny', read: 'x', edit: 'y' }] },
      { id: 'a', selected: true, rules: [{ decision: 'maybe', read: 'x' }] },
      { id: 'a', selected: true, bundle: 'git-read', extra: 1 },
    ]) {
      expect(parseManifest({ ...(await base()), permissions: [set] }).ok, JSON.stringify(set)).toBe(
        false,
      );
    }
  });

  it('rejects unknown bundles, invalid rules and template variables on load', async () => {
    const repo = join(dir, 'repo');
    await mkdir(join(repo, 'p'), { recursive: true });
    await writeFile(
      join(repo, 'harness-registry.json'),
      JSON.stringify({
        schemaVersion: 1,
        presets: [{ id: 'p', name: 'P', description: 'd', manifest: 'p/harness-preset.json' }],
      }),
    );
    const manifest = {
      ...(await base()),
      id: 'p',
      files: [],
      guidance: [],
      permissions: [
        { id: 'x', bundle: 'nope', selected: true },
        { id: 'y', selected: true, rules: [{ decision: 'allow', command: ['curl'] }] },
        { id: 'z', selected: true, rules: [{ decision: 'deny', read: '{{secret}}' }] },
      ],
    };
    await writeFile(join(repo, 'p', 'harness-preset.json'), JSON.stringify(manifest));
    const error = await loadFrom(repo, 'p').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PresetError);
    const messages = (error as PresetError).errors.join('\n');
    expect(messages).toMatch(/bundle을 찾을 수 없습니다: nope/);
    expect(messages).toMatch(/범위가 너무 넓음/);
    expect(messages).toMatch(/템플릿 변수/);
  });
});

describe('resolving and registering', () => {
  it('combines default bundles, preset sets and user rules without duplicates', async () => {
    const basic = await loadFrom(TEAM_A, 'basic');
    const choice = defaultPermissions(basic);
    expect(choice).toEqual({
      bundles: ['protect-secrets'],
      sets: ['team-git', 'refs-readonly'],
      custom: [],
    });
    const selection = presetDefaults(basic).selection;
    const rules = resolvePermissions(
      basic,
      {
        ...choice,
        bundles: [...choice.bundles, 'git-read'],
        custom: [
          { decision: 'ask', command: ['npm', 'publish'] },
          { decision: 'allow', command: ['git', 'status'] },
        ],
      },
      selection,
    );
    const sources = rules.map((item) => item.source);
    // git-read rules appear once, from the first source.
    expect(sources.filter((source) => source === 'bundle:git-read')).toHaveLength(6);
    expect(sources).not.toContain('preset:team-git');
    expect(rules).toContainEqual({
      rule: { decision: 'deny', edit: 'references/**' },
      source: 'preset:refs-readonly',
    });
    expect(rules).toContainEqual({
      rule: { decision: 'ask', command: ['npm', 'publish'] },
      source: 'custom',
    });
  });

  it('fails before changes for invalid user rules or a path that is not created', async () => {
    const basic = await loadFrom(TEAM_A, 'basic');
    const selection = { ...presetDefaults(basic).selection, references: undefined };
    expect(() => resolvePermissions(basic, defaultPermissions(basic), selection)).toThrow(
      PermissionPlanError,
    );
    expect(() =>
      resolvePermissions(
        basic,
        { bundles: [], sets: [], custom: [{ decision: 'allow', command: ['bash'] }] },
        presetDefaults(basic).selection,
      ),
    ).toThrow(/사용자 규칙/);
  });

  it('merges into .claude/settings.json and writes the Codex rules file (shared files)', async () => {
    await mkdir(join(root, '.claude'));
    const existing = {
      model: 'opus',
      permissions: { allow: ['Bash(make *)'], deny: ['Read(./.env)'], defaultMode: 'plan' },
    };
    await writeFile(join(root, '.claude', 'settings.json'), JSON.stringify(existing));

    const basic = await loadFrom(TEAM_A, 'basic');
    const rules = resolvePermissions(
      basic,
      defaultPermissions(basic),
      presetDefaults(basic).selection,
    );
    const { specs, previews } = permissionSpecs(rules, ['claude', 'codex', 'pi']);
    expect(previews.map((preview) => preview.agent)).toEqual(['claude', 'codex']);
    const result = await applyPlan(await planChanges(root, specs));
    expect(result.complete).toBe(true);

    const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as {
      model: string;
      permissions: Record<string, unknown>;
    };
    expect(settings.model).toBe('opus');
    expect(settings.permissions.defaultMode).toBe('plan');
    expect(settings.permissions.allow).toEqual([
      'Bash(make *)',
      'Bash(git status *)',
      'Bash(git diff *)',
      'Bash(git log *)',
      'Bash(git show *)',
      'Bash(git branch --list *)',
      'Bash(git branch --show-current *)',
    ]);
    // Already present rules are not added twice.
    const deny = settings.permissions.deny as string[];
    expect(deny.filter((rule) => rule === 'Read(./.env)')).toHaveLength(1);
    expect(deny).toContain('Edit(./references/**)');
    expect(deny).toContain('Edit(./**/*.pem)');

    const codex = await readFile(join(root, CODEX_RULES_FILE), 'utf8');
    expect(codex).toContain('pattern = ["git", "status"]');
    expect(codex).not.toContain('.env');
    const codexPreview = previews.find((preview) => preview.agent === 'codex');
    expect(codexPreview?.unsupported.length).toBeGreaterThan(0);

    expect(permissionHistory(previews, result, new Date(0))).toEqual([
      expect.objectContaining({ kind: 'permission', agent: 'claude' }),
      expect.objectContaining({ kind: 'permission', agent: 'codex', config: CODEX_RULES_FILE }),
    ]);

    // Running again changes nothing.
    const again = await planChanges(root, permissionSpecs(rules, ['claude', 'codex']).specs);
    expect(again.changes.map((change) => change.action)).toEqual(['skip', 'skip']);
  });

  it('adds nothing for Pi and Antigravity or without rules', () => {
    const rules = [{ rule: { decision: 'deny' as const, command: ['sudo'] }, source: 'custom' }];
    expect(permissionSpecs(rules, ['pi', 'antigravity'])).toEqual({ specs: [], previews: [] });
    expect(permissionSpecs([], ['claude'])).toEqual({ specs: [], previews: [] });
  });

  it('records the choice in harness.json and a hash in the lock', async () => {
    const basic = await loadFrom(TEAM_A, 'basic');
    const defaults = presetDefaults(basic);
    const choice = {
      preset: basic,
      ...defaults,
      agents: ['claude' as const],
      permissions: defaultPermissions(basic),
    };
    const config = JSON.parse(harnessConfig(choice, { type: 'local' })) as Record<string, unknown>;
    expect(config.permissions).toEqual(defaultPermissions(basic));
    const lock = JSON.parse(harnessLock(choice, { type: 'local' })) as {
      permissions: { sha256: string };
    };
    expect(lock.permissions.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(presetSpecs(choice).map((spec) => spec.id)).toContain('permissions-claude');
  });
});
