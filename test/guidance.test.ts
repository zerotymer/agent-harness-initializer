import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import type { AgentId } from '../src/external/agents.js';
import { type GuidanceInput, guidanceSpecs } from '../src/plan/guidance.js';
import { planChanges } from '../src/plan/plan.js';
import { DEFAULT_PATHS, structureSpecs } from '../src/plan/structure.js';

const dirs: string[] = [];

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'ahi 안내 '));
  dirs.push(root);
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const input = (agents: AgentId[], extra: Partial<GuidanceInput> = {}): GuidanceInput => ({
  selection: DEFAULT_PATHS,
  database: false,
  agents,
  ...extra,
});

async function setup(root: string, guidance: GuidanceInput): Promise<void> {
  const specs = [
    ...(await structureSpecs(root, guidance.selection, { database: guidance.database })),
    ...guidanceSpecs(guidance),
  ];
  const result = await applyPlan(await planChanges(root, specs));
  expect(result.complete).toBe(true);
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
const count = (text: string, part: string) => text.split(part).length - 1;

describe('guidance files (§11-15)', () => {
  it('creates only CLAUDE.md for Claude alone', async () => {
    const root = project();
    await setup(root, input(['claude']));

    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(false);
    const text = read(root, 'CLAUDE.md');
    expect(text).toContain('<!-- BEGIN agent-harness-initializer:guidance -->');
    expect(text).toContain('<!-- BEGIN agent-harness-initializer:agent-claude -->');
    expect(text).toContain('`instructions/README.md`를 따릅니다');
  });

  it('creates only AGENTS.md for another agent alone', async () => {
    const root = project();
    await setup(root, input(['codex']));
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(false);
    expect(read(root, 'AGENTS.md')).toContain('## Codex');
  });

  it('writes the shared AGENTS.md policy once with one block per agent', async () => {
    const root = project();
    await setup(root, input(['claude', 'antigravity', 'codex', 'pi']));

    const agents = read(root, 'AGENTS.md');
    expect(count(agents, 'BEGIN agent-harness-initializer:guidance')).toBe(1);
    expect(count(agents, '## 경로와 Git 정책')).toBe(1);
    for (const id of ['antigravity', 'codex', 'pi']) {
      expect(count(agents, `BEGIN agent-harness-initializer:agent-${id} `)).toBe(1);
    }
    expect(agents).not.toContain('agent-claude');

    // Both files come from the same settings.
    const claude = read(root, 'CLAUDE.md');
    const common = (text: string) =>
      /<!-- BEGIN agent-harness-initializer:guidance -->\n([\s\S]*?)\n<!-- END/.exec(text)?.[1];
    expect(common(claude)).toBe(common(agents));
  });

  it('does not repeat the instruction rules and leaves out paths that were not created', async () => {
    const root = project();
    await setup(
      root,
      input(['claude'], { selection: { instructions: '작업 지시', output: '결과물' } }),
    );
    const text = read(root, 'CLAUDE.md');
    expect(text).not.toContain('순번 | UUID');
    expect(text).toContain('`작업 지시/README.md`');
    expect(text).toContain('`결과물/`');
    expect(text).not.toContain('references');
    expect(text).not.toContain('.scripts');
    expect(text).not.toContain('agents.db');
  });

  it('mentions the database only when created', async () => {
    const root = project();
    await setup(root, input(['pi'], { database: true }));
    expect(read(root, 'AGENTS.md')).toContain('`instructions/agents.db`');
  });

  it('lists installed skills and hooks under the agents they belong to', async () => {
    const root = project();
    await setup(
      root,
      input(['claude', 'codex'], {
        skills: [{ name: 'review', location: '.claude/skills/review', agents: ['claude'] }],
        hooks: [{ name: 'start', location: '.codex/hooks.json', agents: ['codex'] }],
      }),
    );
    const claude = read(root, 'CLAUDE.md');
    expect(claude).toContain('- review: `.claude/skills/review` (Claude)');
    expect(claude).toContain('- skills: `.claude/skills/review`');
    expect(read(root, 'AGENTS.md')).toContain('- hooks: `.codex/hooks.json`');
  });

  it('does nothing without agents', () => {
    expect(guidanceSpecs(input([]))).toEqual([]);
  });
});

describe('project README (§11-15, 16)', () => {
  it('describes agents, paths, how to start and unfinished installs', async () => {
    const root = project();
    await setup(root, input(['claude', 'codex'], { incomplete: ['skill review: 네트워크 오류'] }));
    const readme = read(root, 'README.md');

    expect(readme).toContain('- Claude: 안내 파일 `CLAUDE.md`, 실행 `claude`');
    expect(readme).toContain('- Codex: 안내 파일 `AGENTS.md`, 실행 `codex`');
    expect(readme).toContain('| `.output/` |');
    expect(readme).toContain('`CLAUDE.md`·`AGENTS.md`');
    expect(readme).toContain('`references/`에 둡니다');
    expect(readme).toContain('- skill review: 네트워크 오류');
    // No invented stack or run commands.
    expect(readme).not.toMatch(/npm (run|install)|pnpm|yarn|make /);
  });

  it('keeps the user text of existing guidance files and README', async () => {
    const root = project();
    writeFileSync(join(root, 'README.md'), '# 내 프로젝트\n\n설명입니다.\n');
    writeFileSync(join(root, 'CLAUDE.md'), '# 직접 쓴 규칙\r\n\r\n- 테스트 먼저\r\n');
    await setup(root, input(['claude']));

    expect(read(root, 'README.md').startsWith('# 내 프로젝트\n\n설명입니다.\n\n<!-- BEGIN')).toBe(
      true,
    );
    const claude = read(root, 'CLAUDE.md');
    expect(claude.startsWith('# 직접 쓴 규칙\r\n\r\n- 테스트 먼저\r\n\r\n<!-- BEGIN')).toBe(true);
    expect(claude).not.toMatch(/[^\r]\n/);
  });

  it('changes nothing when planned again with the same settings', async () => {
    const root = project();
    const guidance = input(['claude', 'pi'], { database: true });
    await setup(root, guidance);
    const plan = await planChanges(root, [
      ...(await structureSpecs(root, guidance.selection, { database: true })),
      ...guidanceSpecs(guidance),
    ]);
    expect(plan.changes.filter((change) => change.action !== 'skip')).toEqual([]);
  });

  it('updates only its blocks when settings change, keeping user edits around them', async () => {
    const root = project();
    await setup(root, input(['codex']));
    writeFileSync(join(root, 'AGENTS.md'), `${read(root, 'AGENTS.md')}\n사용자 메모\n`);

    await setup(root, input(['codex', 'pi']));

    const text = read(root, 'AGENTS.md');
    expect(text).toContain('## Pi');
    expect(text).toContain('사용자 메모');
    expect(count(text, 'BEGIN agent-harness-initializer:guidance')).toBe(1);
  });
});
