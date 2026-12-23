import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../src/apply/apply.js';
import { type LoadedPreset, loadPreset, readRegistry } from '../src/collect/preset/index.js';
import { AGENT_IDS } from '../src/external/agents.js';
import { defaultPermissions } from '../src/plan/permissions.js';
import { planChanges } from '../src/plan/plan.js';
import { presetDefaults, presetSpecs, settingsSpecs } from '../src/plan/preset.js';
import { type PathSelection, structureSpecs } from '../src/plan/structure.js';
import { BUNDLED_PRESETS_DIR } from '../src/version.js';

const UUID = '550e8400-e29b-41d4-a716-446655440000';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ahi 기본 '));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function load(id: string): Promise<LoadedPreset> {
  const entry = (await readRegistry(BUNDLED_PRESETS_DIR)).find((item) => item.id === id);
  if (entry === undefined) throw new Error(`no preset ${id}`);
  return loadPreset(BUNDLED_PRESETS_DIR, entry);
}

/** Applies a default preset for all agents, with every hook selected. */
async function apply(id: string, change: Partial<PathSelection> = {}) {
  const preset = await load(id);
  const defaults = presetDefaults(preset);
  const choice = {
    preset,
    agents: AGENT_IDS,
    ...defaults,
    selection: { ...defaults.selection, ...change },
    hooks: preset.manifest.hooks.map((hook) => hook.id),
    permissions: defaultPermissions(preset),
  };
  const specs = [
    ...(await structureSpecs(root, choice.selection, { database: choice.database })),
    ...presetSpecs(choice),
  ];
  specs.push(...settingsSpecs(choice, { type: 'builtin' }, specs));
  const result = await applyPlan(await planChanges(root, specs));
  expect(result.complete).toBe(true);
}

const run = (script: string, args: string[], cwd = root) => {
  const result = spawnSync(process.execPath, [join(root, script), ...args], {
    cwd,
    encoding: 'utf8',
    input: '{}',
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
};

describe('default preset repository', () => {
  it('ships in the package', () => {
    const { files } = JSON.parse(readFileSync('package.json', 'utf8')) as { files: string[] };
    expect(files).toEqual(expect.arrayContaining(['harness-registry.json', 'presets']));
  });

  it('offers basic and research, fully supported, with skills and hooks off', async () => {
    expect((await readRegistry(BUNDLED_PRESETS_DIR)).map((entry) => entry.id)).toEqual([
      'basic',
      'research',
    ]);
    for (const id of ['basic', 'research']) {
      const preset = await load(id);
      expect(preset.unsupported).toEqual([]);
      expect(presetDefaults(preset)).toMatchObject({ skills: [], hooks: [] });
    }
    // A manifest cannot reach outside its folder, so the hook is kept twice.
    expect((await load('research')).files.get('hooks/open-instructions.mjs')?.sha256).toBe(
      (await load('basic')).files.get('hooks/open-instructions.mjs')?.sha256,
    );
  });

  it.each(['basic', 'research'])('plans %s whichever optional paths are off', async (id) => {
    const preset = await load(id);
    const defaults = presetDefaults(preset);
    for (let mask = 0; mask < 8; mask += 1) {
      const selection = {
        instructions: '작업',
        references: mask & 1 ? 'references' : undefined,
        output: mask & 2 ? '.output' : undefined,
        scripts: mask & 4 ? '.scripts' : undefined,
      };
      const choice = { ...defaults, preset, selection, agents: AGENT_IDS };
      expect(() =>
        presetSpecs({ ...choice, permissions: defaultPermissions(preset) }),
      ).not.toThrow();
    }
  });

  it('puts the shared guidance into AGENTS.md once', async () => {
    await apply('basic');
    for (const file of ['AGENTS.md', 'CLAUDE.md']) {
      const text = readFileSync(join(root, file), 'utf8');
      expect(text.match(/작업 방식 \(Basic\)/g)).toHaveLength(1);
    }
  });
});

describe('session start hook', () => {
  it.each(['.claude', '.codex'])('lists open instructions through the %s runner', async (dir) => {
    await apply('research', { instructions: '작업 지시' });
    const agent = dir.slice(1);
    const hook = () =>
      run(`${dir}/hooks/agent-harness-initializer/run.mjs`, [`open-instructions-${agent}`]);
    expect(hook()).toEqual({ code: 0, out: '', err: '' });

    writeFileSync(join(root, '작업 지시/0001_login.md'), '# 0001 — 로그인 정리\n');
    writeFileSync(join(root, '작업 지시/memo.md'), '# 메모\n');
    expect(hook()).toEqual({
      code: 0,
      out: '진행 중인 지시서 1개 (작업 지시/):\n- 0001_login.md — 로그인 정리\n',
      err: '',
    });

    rmSync(join(root, '작업 지시'), { recursive: true });
    expect(hook()).toEqual({ code: 0, out: '', err: '' });
  });
});

describe('complete-instruction script', () => {
  const SCRIPT = '도구/complete-instruction.mjs';
  const INS = '작업 지시';
  const path = (name: string) => join(root, INS, name);
  const log = () => readFileSync(path('completed.log'), 'utf8');
  const write = (name: string, title = '로그인 정리', uuid = UUID) => {
    writeFileSync(path(name), `# ${name.slice(0, 4)} — ${title}\r\n\r\n> UUID: ${uuid}\r\n`);
  };
  beforeEach(async () => {
    await apply('basic', { instructions: INS, scripts: '도구' });
  });

  it('logs and moves the instruction, from any working directory', () => {
    write('0001_login.md', '로그인 정리', UUID.toUpperCase());
    writeFileSync(path('completed.log'), '0000 | x | 이전 | DONE | 날짜');
    const result = run(SCRIPT, ['0001'], tmpdir());
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(existsSync(path('0001_login.md'))).toBe(false);
    expect(readFileSync(path(`.completed/${UUID}.md`), 'utf8')).toContain('로그인 정리');
    const [before, line, end] = log().split('\n');
    expect(before).toBe('0000 | x | 이전 | DONE | 날짜');
    expect(line).toMatch(
      new RegExp(
        `^0001 \\| ${UUID} \\| 로그인 정리 \\| DONE \\| \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d [+-]\\d{4}$`,
      ),
    );
    expect(end).toBe('');
  });

  it('refuses a UUID that is already used and bad input, changing nothing', () => {
    write('0001_a.md');
    expect(run(SCRIPT, ['0001_a.md']).code).toBe(0);
    const before = log();
    write('0002_same-uuid.md', '다른 일');
    write('0003_pipe.md', 'a | b', UUID.replace('550e', '550f'));
    write('0004_x.md');
    write('0004_y.md');
    writeFileSync(path('0005_no-uuid.md'), '# 0005 — 제목\n');
    for (const [args, message] of [
      [['0002'], '같은 UUID'],
      [['0003'], '"|"'],
      [['0004'], '여러 개'],
      [['0005'], 'UUID'],
      [['0001'], '진행 중인 지시서가 없습니다'],
      [['../0002_same-uuid.md'], '진행 중인 지시서가 없습니다'],
      [[], '사용법'],
    ] as const) {
      const result = run(SCRIPT, [...args]);
      expect(result.code).toBe(1);
      expect(result.err).toContain(message);
    }
    // Logged under another number, but the file is gone.
    rmSync(path(`.completed/${UUID}.md`));
    expect(run(SCRIPT, ['0002']).err).toContain('다른 지시서');
    expect(log()).toBe(before);
    expect(readdirSync(path('.')).filter((name) => /^\d{4}_/.test(name))).toHaveLength(5);
  });

  it('finishes a run that stopped after writing the log', () => {
    write('0001_a.md');
    const line = `0001 | ${UUID} | 로그인 정리 | DONE | 2026-12-23 10:00:00 +0900\n`;
    writeFileSync(path('completed.log'), line);
    expect(run(SCRIPT, ['0001']).code).toBe(0);
    expect(log()).toBe(line);
    expect(existsSync(path(`.completed/${UUID}.md`))).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says how to go on when the move fails',
    () => {
      write('0001_a.md');
      mkdirSync(path('.completed'), { recursive: true });
      chmodSync(path('.completed'), 0o500);
      const failed = run(SCRIPT, ['0001']);
      chmodSync(path('.completed'), 0o700);
      expect(failed.code).toBe(1);
      expect(failed.err).toContain('다시 실행하세요');
      expect(run(SCRIPT, ['0001']).code).toBe(0);
      expect(log().match(new RegExp(UUID, 'g'))).toHaveLength(1);
    },
  );
});
