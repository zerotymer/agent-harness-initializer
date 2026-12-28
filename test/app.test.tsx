import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App.js';
import { parseRuleInput } from '../src/app/screens/extras.js';
import type { Services } from '../src/app/services.js';
import { fetchGitRepository } from '../src/collect/preset/source.js';
import { readProjectState } from '../src/collect/project-state.js';
import type { AgentId, Detection, InstallResult } from '../src/external/agents.js';
import { PLAN_FILE } from '../src/plan/stored-plan.js';
import { fakeCommand, platformWith } from './fake-command.js';

const TEAM_A = join(import.meta.dirname, '../examples/presets-team-a');

const ENTER = '\r';
const SPACE = ' ';
const DOWN = '\u001B[B';
const ESC = '\u001B';
const BACKSPACE = '\u007F';

vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ahi-app-'));
  root = join(dir, '내 프로젝트 dir');
  await mkdir(root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

type Rendered = ReturnType<typeof render>;

/** Waits until the screen shows the text; fails with the last frame otherwise. */
async function until(app: Rendered, text: string, timeoutMs = 5000): Promise<string> {
  const start = Date.now();
  for (;;) {
    const frame = app.lastFrame() ?? '';
    if (frame.includes(text)) {
      // Input handlers attach in effects after the frame is drawn.
      await new Promise((resolve) => setTimeout(resolve, 40));
      return frame;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`화면에 "${text}"가 나오지 않았습니다:\n${frame}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** Sends keys one at a time, letting React update in between. */
async function keys(app: Rendered, ...sequence: string[]): Promise<void> {
  for (const key of sequence) {
    app.stdin.write(key);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

async function type(app: Rendered, text: string): Promise<void> {
  app.stdin.write(text);
  await new Promise((resolve) => setTimeout(resolve, 30));
}

/** Detection without running anything: the listed agents are installed. */
function fakeAgents(installed: readonly AgentId[]): Partial<Services> {
  return {
    detectAgent: (id: AgentId) =>
      Promise.resolve<Detection>(
        installed.includes(id)
          ? { id, status: 'installed', path: `/usr/bin/${id}`, version: '1.2.3' }
          : { id, status: 'not-installed' },
      ),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(join(root, path));
    return true;
  } catch {
    return false;
  }
}

async function snapshot(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const data = await readFile(path);
        result[relative(root, path)] =
          `${createHash('sha256').update(data).digest('hex')}@${String((await stat(path)).mtimeMs)}`;
      }
    }
  };
  await walk(root);
  return result;
}

describe('App first screen', () => {
  it('shows the working directory, the source and four agents with their status', async () => {
    const services = fakeAgents(['claude']);
    const app = render(<App cwd={root} services={services} />);
    const frame = await until(app, '설치됨 1.2.3');
    expect(frame).toContain(root);
    expect(frame).toContain('설정 출처');
    for (const label of ['Claude', 'Antigravity(Gemini)', 'Codex', 'Pi']) {
      expect(frame).toContain(label);
    }
    expect(frame).toContain('미설치');
    app.unmount();
  });
});

describe('paths-only flow without agents (SPEC §11-14)', () => {
  it('creates only directories, keep files, instructions/README.md and .gitignore', async () => {
    const services = fakeAgents([]);
    const app = render(<App cwd={root} services={services} />);
    await until(app, '미설치');
    await keys(app, ENTER);
    const paths = await until(app, '잠김: preset 선택');
    expect(paths).toContain('잠김: DB 생성');
    expect(paths).toContain('잠김 — agent가 필요합니다');
    // Down to "다음 →" (4 paths, DB, next) and continue.
    await keys(app, DOWN, DOWN, DOWN, DOWN, DOWN, ENTER);
    const review = await until(app, '변경 계획 검토');
    expect(review).not.toContain('CLAUDE.md');
    await keys(app, ENTER);
    expect(await until(app, '초기 설정을 마쳤습니다.')).not.toContain('agent를 처음 실행할 때');

    expect(await exists('instructions/README.md')).toBe(true);
    expect(await exists('instructions/.completed/.gitkeep')).toBe(true);
    expect(await exists('references/.gitkeep')).toBe(true);
    expect(await exists('.gitignore')).toBe(true);
    for (const absent of [
      'CLAUDE.md',
      'AGENTS.md',
      'README.md',
      'harness.json',
      'instructions/agents.db',
    ]) {
      expect(await exists(absent)).toBe(false);
    }
    app.unmount();

    // After installing an agent, a rerun offers the normal flow again.
    const again = render(<App cwd={root} services={fakeAgents(['claude'])} />);
    await until(again, '사용할 agent를 선택하세요');
    await keys(again, SPACE, ENTER);
    await until(again, '초기 설정 출처를 선택하세요');
    again.unmount();
  });
});

describe('full flow with a local preset (SPEC §3, §11-1, 2, 10, 15)', () => {
  it('initializes with renamed Korean paths, then a rerun only verifies', async () => {
    const services = fakeAgents(['claude', 'codex']);
    const app = render(<App cwd={root} services={services} />);
    await until(app, '설치됨 1.2.3');
    // Claude (row 1) and Codex (row 3).
    await keys(app, SPACE, DOWN, DOWN, SPACE, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, DOWN, DOWN, ENTER);
    await until(app, 'preset 저장소 폴더');
    await type(app, TEAM_A);
    await keys(app, ENTER);
    await until(app, 'Basic Harness');
    await keys(app, ENTER);
    await until(app, '생성할 경로와 DB');
    // Rename instructions to a Korean path with a space; turn output off.
    await keys(app, ENTER);
    await until(app, '지시서 경로');
    for (let i = 0; i < 'instructions'.length; i += 1) await keys(app, BACKSPACE);
    await type(app, '작업 지시');
    await keys(app, ENTER);
    await until(app, '작업 지시/');
    // A second field starts from its own value, not the previous field's text.
    await keys(app, DOWN, ENTER);
    const second = await until(app, '참고 문서 경로');
    expect(second).toContain('참고 문서 경로: references');
    await keys(app, ESC, 'k');
    await keys(app, DOWN, DOWN, SPACE);
    await keys(app, DOWN, DOWN, DOWN, ENTER);
    await until(app, '설치할 skills');
    await keys(app, ENTER);
    await until(app, '설치할 hooks');
    await keys(app, ENTER);
    const permissions = await until(app, '권한 규칙');
    expect(permissions).toContain('protect-secrets');
    expect(permissions).toContain('주의: allow 규칙');
    await keys(app, ENTER);
    const review = await until(app, '변경 계획 검토');
    expect(review).toContain('Enter를 누르면 적용합니다');
    await keys(app, ENTER);
    const result = await until(app, '초기 설정을 마쳤습니다.');
    expect(result).toContain('참고 문서는 직접 내려받아');
    expect(result).toContain('Claude: 처음 실행할 때 폴더를 신뢰해야');
    expect(result).toContain('Codex: 폴더를 신뢰하기 전에는 거부 규칙을 포함한');
    // No hook was chosen, so nothing about /hooks.
    expect(result).not.toContain('/hooks에서도');
    app.unmount();

    expect(await exists('작업 지시/README.md')).toBe(true);
    expect(await exists('작업 지시/agents.db')).toBe(true);
    expect(await exists('.output')).toBe(false);
    expect(await exists('.scripts/task-helper.mjs')).toBe(true);
    const claude = await readFile(join(root, 'CLAUDE.md'), 'utf8');
    expect(claude).toContain('작업 지시/README.md');
    const agentsMd = await readFile(join(root, 'AGENTS.md'), 'utf8');
    expect(agentsMd.match(/# 프로젝트 안내/g)).toHaveLength(1);
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toContain('/작업 지시/*');
    const config = JSON.parse(await readFile(join(root, 'harness.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(config.agents).toEqual(['claude', 'codex']);
    expect(config.source).toEqual({ type: 'local' });
    expect(await exists(PLAN_FILE)).toBe(true);
    expect((await readProjectState(root)).kind).toBe('initialized');

    // Rerun: summary and read-only verification, nothing changes (SPEC §11-5).
    const before = await snapshot();
    const again = render(<App cwd={root} services={services} />);
    const frame = await until(again, '읽기 전용으로 확인만 합니다');
    expect(frame).toContain('lock과 일치합니다.');
    expect(frame).not.toContain('사용할 agent를 선택하세요');
    await keys(again, ENTER);
    again.unmount();
    expect(await snapshot()).toEqual(before);
  });
});

describe('default presets shipped with the tool (instruction 0017)', () => {
  it('applies basic offline with every agent and no optional paths', async () => {
    const services: Partial<Services> = {
      ...fakeAgents(['claude', 'antigravity', 'codex', 'pi']),
      fetchGitRepository: () => Promise.reject(new Error('no network expected')),
    };
    const app = render(<App cwd={root} services={services} />);
    await until(app, '설치됨 1.2.3');
    await keys(app, SPACE, DOWN, SPACE, DOWN, SPACE, DOWN, SPACE, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, ENTER);
    expect(await until(app, 'preset을 선택하세요')).toContain('Research');
    await keys(app, ENTER);
    expect(await until(app, '생성할 경로와 DB')).toContain('기본 preset');
    // Turn references, output and scripts off: nothing may depend on them.
    await keys(app, DOWN, SPACE, DOWN, SPACE, DOWN, SPACE, DOWN, DOWN, ENTER);
    expect(await until(app, '설치할 skills')).toContain('find-skills');
    await keys(app, ENTER);
    await until(app, '설치할 hooks');
    await keys(app, ENTER);
    await until(app, '권한 규칙');
    await keys(app, ENTER);
    await until(app, 'Enter를 누르면 적용합니다');
    await keys(app, ENTER);
    await until(app, '초기 설정을 마쳤습니다.');
    app.unmount();

    expect(await exists('references')).toBe(false);
    expect(await exists('.scripts')).toBe(false);
    const config = JSON.parse(await readFile(join(root, 'harness.json'), 'utf8')) as object;
    // Skills and hooks run foreign or extra code, so they are opt-in.
    expect(config).toMatchObject({
      source: { type: 'builtin' },
      preset: 'basic',
      skills: [],
      hooks: [],
      permissions: { sets: ['git-read', 'git-write-ask', 'no-destructive'] },
    });

    const again = render(<App cwd={root} services={services} />);
    const frame = await until(again, '읽기 전용으로 확인만 합니다');
    expect(frame).toContain('기본 preset');
    expect(frame).toContain('lock과 일치합니다.');
    again.unmount();
  });
});

describe('agent install and cancel (SPEC §11-9, 13)', () => {
  it('installs a missing agent with npm, reports it and cancels without project changes', async () => {
    let installed = false;
    const calls: AgentId[] = [];
    const services: Partial<Services> = {
      detectAgent: (id: AgentId) =>
        Promise.resolve<Detection>(
          id === 'claude' || (id === 'codex' && installed)
            ? { id, status: 'installed', path: `/bin/${id}`, version: '2.0.0' }
            : { id, status: 'not-installed' },
        ),
      installAgent: (id: AgentId) => {
        calls.push(id);
        installed = true;
        return Promise.resolve<InstallResult>({
          outcome: 'installed',
          detection: { id, status: 'installed', path: `/bin/${id}`, version: '2.0.0' },
          output: '',
        });
      },
    };
    const app = render(<App cwd={root} services={services} />);
    await until(app, '설치됨 2.0.0');
    await keys(app, SPACE, DOWN, DOWN, SPACE, ENTER);
    const waiting = await until(app, '설치·확인이 필요한 항목');
    expect(waiting).toContain('Codex: 미설치');
    await keys(app, 'i');
    const confirm = await until(app, '@openai/codex');
    expect(confirm).toContain('npm install --global @openai/codex@latest');
    await keys(app, 'y');
    const done = await until(app, '모든 선택 agent가 설치·확인되었습니다');
    expect(done).toContain('이 실행에서 한 agent 설치');
    expect(calls).toEqual(['codex']);
    await keys(app, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, 'q');
    app.unmount();
    expect(await readdir(root)).toEqual([]);
  });

  it('a failed install offers retry or deselect before going on', async () => {
    const services: Partial<Services> = {
      ...fakeAgents(['claude']),
      installAgent: () =>
        Promise.resolve<InstallResult>({
          outcome: 'failed',
          reason: 'npm 레지스트리 오류',
          output: '',
        }),
    };
    const app = render(<App cwd={root} services={services} />);
    await until(app, '설치됨 1.2.3');
    await keys(app, SPACE, DOWN, DOWN, SPACE, ENTER);
    await until(app, 'Codex: 미설치');
    await keys(app, 'i', 'y');
    await until(app, '실패 — npm 레지스트리 오류');
    // Enter does not go on while Codex is selected and missing.
    await keys(app, ENTER);
    expect(app.lastFrame()).toContain('Codex: 미설치');
    await keys(app, 'd');
    await until(app, '모든 선택 agent가 설치·확인되었습니다');
    await keys(app, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    app.unmount();
  });
});

/** A stand-in for `npx skills add`: installs `ok/*` sources, fails `net/*` like a network error. */
const FAKE_NPX = `
const { writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const source = args[3];
const names = args.flatMap((a, i) => (a === '--skill' ? [args[i + 1]] : []));
if (source.startsWith('net/')) { console.error('fatal: Could not resolve host: github.com'); process.exit(1); }
writeFileSync('skills-lock.json', JSON.stringify({ version: 2, skills: Object.fromEntries(names.map((n) => [n, { source, commit: 'a'.repeat(40) }])) }));
console.log(JSON.stringify(names.map((name) => ({ name, status: 'installed', source, ref: null, hash: 'h', path: '.claude/skills/' + name, scope: 'project', agents: ['Claude Code'] }))));
`;

describe('skills failure and retry (SPEC §11-6, 9)', () => {
  it('reports a failed skill apart from local items and retries only it', async () => {
    const bin = join(dir, 'bin');
    await mkdir(bin);
    fakeCommand(bin, 'npx', FAKE_NPX);
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
    const platform = platformWith(bin);

    // A local preset repository with two skills and a Claude hook.
    const repo = join(dir, 'presets');
    await mkdir(join(repo, 'p/hooks'), { recursive: true });
    await writeFile(
      join(repo, 'harness-registry.json'),
      JSON.stringify({
        schemaVersion: 1,
        presets: [
          {
            id: 'skills',
            name: 'Skills Preset',
            description: 'skills',
            manifest: 'p/harness-preset.json',
          },
        ],
      }),
    );
    await writeFile(join(repo, 'p/hooks/start.mjs'), 'console.log("start");\n');
    await writeFile(
      join(repo, 'p/harness-preset.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'skills',
        version: '1.0.0',
        name: 'Skills Preset',
        description: 'skills',
        license: 'MIT',
        agents: ['claude'],
        defaults: { paths: { instructions: 'instructions' }, database: false },
        skills: [
          { id: 'good', source: 'ok/repo', names: ['alpha'], selected: true },
          { id: 'offline', source: 'net/repo', names: ['beta'], selected: true },
        ],
        hooks: [
          {
            id: 'start',
            agent: 'claude',
            event: 'SessionStart',
            source: 'hooks/start.mjs',
            selected: true,
          },
        ],
        files: [],
        guidance: [],
        referenceLinks: [],
      }),
    );

    const services = fakeAgents(['claude']);
    const app = render(<App cwd={root} services={services} skillOptions={{ platform }} />);
    await until(app, '설치됨 1.2.3');
    await keys(app, SPACE, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, DOWN, DOWN, ENTER);
    await until(app, 'preset 저장소 폴더');
    await type(app, repo);
    await keys(app, ENTER);
    await until(app, 'Skills Preset');
    await keys(app, ENTER);
    await until(app, '생성할 경로와 DB');
    await keys(app, DOWN, DOWN, DOWN, DOWN, DOWN, ENTER);
    const skills = await until(app, '설치할 skills');
    expect(skills).toContain(
      'npx --yes skills@1.10.0 add ok/repo --skill alpha --agent claude-code --yes --json',
    );
    await keys(app, ENTER);
    const hooks = await until(app, '설치할 hooks');
    expect(hooks).toContain('.claude/settings.json');
    await keys(app, ENTER);
    await until(app, '권한 규칙');
    await keys(app, ENTER);
    await until(app, '외부 설치 (로컬 항목이 모두 끝난 뒤 실행)');
    await keys(app, ENTER);
    const result = await until(app, '초기 설정이 끝나지 않았습니다.', 15000);
    expect(result).toContain('good: 설치됨');
    expect(result).toContain('offline: 실패');
    expect(result).toContain('실패 0');
    expect(result).toContain('재시도 방법');
    app.unmount();

    const history = await readFile(join(root, '.harness/history.jsonl'), 'utf8');
    expect(history).toContain('"kind":"skill"');
    expect(history).toContain('"kind":"hook"');
    const settings = await readFile(join(root, '.claude/settings.json'), 'utf8');
    expect(settings).toContain('SessionStart');

    // Rerun: only the failed skill is retried.
    const state = await readProjectState(root);
    expect(state.kind).toBe('interrupted');
    fakeCommand(bin, 'npx', FAKE_NPX.replace("source.startsWith('net/')", 'false'));
    const again = render(<App cwd={root} services={services} skillOptions={{ platform }} />);
    const frame = await until(again, '이전 적용이 끝나지 않았습니다');
    expect(frame).toContain('재시도할 로컬 항목 0개');
    expect(frame).toContain('skill offline: failed');
    await keys(again, ENTER);
    const retried = await until(again, '초기 설정을 마쳤습니다.', 15000);
    expect(retried).toContain('설정 출처 저장된 계획');
    again.unmount();
    expect((await readProjectState(root)).kind).toBe('initialized');
  });
});

describe('broken settings', () => {
  it('shows the file and reason and offers nothing else', async () => {
    await writeFile(join(root, 'harness.json'), '{ broken');
    const app = render(<App cwd={root} services={fakeAgents([])} />);
    const frame = await until(app, '설정 파일을 읽을 수 없어 진행하지 않습니다.');
    expect(frame).toContain('harness.json');
    app.unmount();
  });
});

describe('ESC goes back', () => {
  it('returns from the source screen to agent selection', async () => {
    const app = render(<App cwd={root} services={fakeAgents(['claude'])} />);
    await until(app, '설치됨 1.2.3');
    await keys(app, SPACE, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, ESC);
    await until(app, '사용할 agent를 선택하세요');
    app.unmount();
  });
});

describe('plan errors (SPEC §11-12)', () => {
  it('refuses a template that needs a path that is turned off, before writing', async () => {
    const app = render(<App cwd={root} services={fakeAgents(['claude'])} />);
    await until(app, '설치됨 1.2.3');
    await keys(app, SPACE, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, DOWN, DOWN, ENTER);
    await until(app, 'preset 저장소 폴더');
    await type(app, TEAM_A);
    await keys(app, ENTER);
    await until(app, 'Basic Harness');
    await keys(app, ENTER);
    await until(app, '생성할 경로와 DB');
    // Turn scripts off; the Claude template uses {{paths.scripts}}.
    await keys(app, DOWN, DOWN, DOWN, SPACE, DOWN, DOWN, ENTER);
    await until(app, '설치할 skills');
    await keys(app, ENTER, ENTER, ENTER);
    const frame = await until(app, '변경 계획을 만들 수 없습니다');
    expect(frame).toContain('{{paths.scripts}}');
    app.unmount();
    expect(await readdir(root)).toEqual([]);
  });
});

describe('permission rule input', () => {
  it('parses the three rule kinds and rejects bad input', () => {
    expect(parseRuleInput('deny edit secrets/**')).toEqual({
      decision: 'deny',
      edit: 'secrets/**',
    });
    expect(parseRuleInput('allow command npm run lint')).toEqual({
      decision: 'allow',
      command: ['npm', 'run', 'lint'],
    });
    expect(parseRuleInput('ask read docs/*.md')).toEqual({ decision: 'ask', read: 'docs/*.md' });
    expect(parseRuleInput('maybe read x')).toHaveProperty('error');
    expect(parseRuleInput('allow command git')).toHaveProperty('error');
    expect(parseRuleInput('deny edit ../outside')).toHaveProperty('error');
  });
});

describe('git source (SPEC §11-11, 12)', () => {
  it('fetches a repository, lists its presets and records the commit, not the local path', async () => {
    const remote = join(dir, 'team-b');
    await cp(join(import.meta.dirname, '../examples/presets-team-b'), remote, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: remote, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    git('add', '-A');
    git('commit', '-qm', 'presets');
    const commit = git('rev-parse', 'HEAD');
    const url = pathToFileURL(remote).href;

    const services: Partial<Services> = {
      ...fakeAgents(['claude']),
      // Tests only: a file:// remote instead of HTTPS, so no network is needed.
      fetchGitRepository: (source, ref) => fetchGitRepository(source, ref, { allowFileUrls: true }),
    };
    const app = render(<App cwd={root} services={services} />);
    await until(app, '설치됨 1.2.3');
    await keys(app, SPACE, ENTER);
    await until(app, '초기 설정 출처를 선택하세요');
    await keys(app, DOWN, DOWN, DOWN, ENTER);
    await until(app, 'Git 저장소 URL');
    await type(app, url);
    await keys(app, ENTER);
    await until(app, '브랜치·태그');
    await keys(app, ENTER);
    const list = await until(app, 'Minimal');
    expect(list).toContain('다른 배포자의 최소 설정');
    await keys(app, ENTER);
    const paths = await until(app, '생성할 경로와 DB');
    expect(paths).toContain(commit.slice(0, 12));
    await keys(app, DOWN, DOWN, DOWN, DOWN, DOWN, ENTER);
    await until(app, '설치할 skills');
    await keys(app, ENTER);
    await until(app, '설치할 hooks');
    await keys(app, ENTER);
    await until(app, '권한 규칙');
    await keys(app, ENTER);
    await until(app, 'Enter를 누르면 적용합니다');
    await keys(app, ENTER);
    await until(app, '초기 설정을 마쳤습니다.');
    app.unmount();

    const lock = await readFile(join(root, 'harness.lock.json'), 'utf8');
    expect(JSON.parse(lock)).toMatchObject({ source: { type: 'git', url, commit } });
    const config = await readFile(join(root, 'harness.json'), 'utf8');
    expect(config).not.toContain(tmpdir() + '/ahi-preset-');
  });
});
