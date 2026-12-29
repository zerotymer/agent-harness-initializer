import { AGENTS, type AgentId } from '../external/agents.js';
import { SKILLS_LOCK_FILE } from '../external/skills.js';
import { guidanceFiles } from '../collect/agent-selection.js';
import type { ChangeSpec } from './plan.js';
import { DATABASE_FILE, HARNESS_DIR, type PathSelection } from './structure.js';

/**
 * Agent guidance files (`CLAUDE.md`, `AGENTS.md`) and the project
 * `README.md` (SPEC §3). Built-in templates only; everything goes into
 * managed blocks so the user's own text is kept.
 */
export interface InstalledItem {
  readonly name: string;
  /** Project-relative location, or a description such as a settings file. */
  readonly location: string;
  /** Agents the item was installed for. */
  readonly agents: readonly AgentId[];
}

export interface GuidanceInput {
  readonly selection: PathSelection;
  readonly database: boolean;
  /** Selected agents, all installed and checked. Empty means this step does not run. */
  readonly agents: readonly AgentId[];
  readonly skills?: readonly InstalledItem[];
  readonly hooks?: readonly InstalledItem[];
  /** Selected installs that did not finish, described for the README. */
  readonly incomplete?: readonly string[];
}

/** How an installed skill entry is listed. Its files belong to the skills CLI, so its lock is named. */
export const skillItem = (request: {
  readonly source: string;
  readonly names?: readonly string[] | undefined;
  readonly agents: readonly AgentId[];
}): InstalledItem => ({
  name:
    request.names === undefined
      ? request.source
      : `${request.source} (${request.names.join(', ')})`,
  location: SKILLS_LOCK_FILE,
  agents: request.agents,
});

const code = (text: string) => `\`${text}\``;

interface Row {
  readonly path: string;
  readonly meaning: string;
  readonly git: '포함' | '제외';
}

/** One source for paths and Git policy, shared by every generated document. */
function pathRows(input: GuidanceInput): Row[] {
  const { selection } = input;
  const ins = selection.instructions;
  const rows: Row[] = [
    {
      path: `${ins}/`,
      meaning: `진행 중인 지시서. 작성·완료 규약은 ${code(`${ins}/README.md`)}를 따른다`,
      git: '제외',
    },
    { path: `${ins}/README.md`, meaning: '지시서 폴더 규칙', git: '포함' },
    { path: `${ins}/completed.log`, meaning: '완료 기록', git: '포함' },
    { path: `${ins}/.completed/`, meaning: '완료된 지시서', git: '포함' },
  ];
  if (input.database) {
    rows.push({
      path: `${ins}/${DATABASE_FILE}`,
      meaning: `백로그 DB. 관리 규칙은 ${code(`${ins}/README.md`)}를 따른다`,
      git: '제외',
    });
  }
  if (selection.references !== undefined) {
    rows.push({
      path: `${selection.references}/`,
      meaning: '참고 문서. 사용자가 직접 내려받아 배치한다',
      git: '포함',
    });
  }
  if (selection.output !== undefined) {
    rows.push({
      path: `${selection.output}/`,
      meaning: '산출물. clone한 환경에는 없을 수 있다',
      git: '제외',
    });
  }
  if (selection.scripts !== undefined) {
    rows.push({ path: `${selection.scripts}/`, meaning: '스크립트', git: '포함' });
  }
  rows.push(
    { path: 'harness.json', meaning: '초기 설정 선택 결과', git: '포함' },
    { path: 'harness.lock.json', meaning: '설정 출처·리비전·해시', git: '포함' },
  );
  rows.push({
    path: `${HARNESS_DIR}/`,
    meaning: '초기화 도구의 로컬 설치 이력과 백업',
    git: '제외',
  });
  return rows;
}

function table(rows: readonly Row[]): string[] {
  return [
    '| 경로 | 용도 | Git |',
    '|---|---|---|',
    ...rows.map((row) => `| ${code(row.path)} | ${row.meaning} | ${row.git} |`),
  ];
}

const HOOKS_TITLE = '설치한 hooks';
const SKILLS_TITLE = '설치한 skills';

function itemLine(item: InstalledItem): string {
  const agents = item.agents.map((id) => AGENTS[id].label).join(', ');
  return `- ${item.name}: ${code(item.location)} (${agents})`;
}

function itemLines(title: string, items: readonly InstalledItem[]): string[] {
  if (items.length === 0) return [];
  return ['', `## ${title}`, '', ...items.map(itemLine)];
}

/** Common policy written once per guidance file. */
export function commonGuidance(input: GuidanceInput): string {
  const ins = input.selection.instructions;
  const lines = [
    '# 프로젝트 안내',
    '',
    '이 블록은 agent-harness-initializer가 만들었습니다. 블록 밖의 내용은 이 프로젝트에서 직접 작성한 안내입니다.',
    '',
    '## 지시서',
    '',
    `- 지시서 작성·완료 규약은 ${code(`${ins}/README.md`)}를 따릅니다. 그 문서가 기준이며 여기서 다시 정의하지 않습니다.`,
    '',
    '## 경로와 Git 정책',
    '',
    ...table(pathRows(input)),
  ];
  if (input.selection.references !== undefined) {
    lines.push(
      '',
      `참고 문서는 도구가 내려받지 않습니다. 필요한 문서는 사용자가 ${code(`${input.selection.references}/`)}에 직접 배치합니다.`,
    );
  }
  lines.push(...itemLines(SKILLS_TITLE, input.skills ?? []));
  lines.push(...itemLines(HOOKS_TITLE, input.hooks ?? []));
  return lines.join('\n');
}

/**
 * Changes only the hook list of an existing common block (instruction 0019):
 * lines naming a removed script go, new ones are added at the end of the list.
 */
export function editCommonHooks(
  text: string,
  added: readonly InstalledItem[],
  removed: readonly string[],
): string {
  const gone = [...removed, ...added.map((item) => item.location)].map(code);
  return editItems(text, HOOKS_TITLE, added, (line) => gone.some((path) => line.includes(path)));
}

/** The same for the skill list; skills are told apart by name, as they share one location. */
export function editCommonSkills(
  text: string,
  added: readonly InstalledItem[],
  removed: readonly string[],
): string {
  const gone = [...removed, ...added.map((item) => item.name)].map((name) => `- ${name}: `);
  return editItems(text, SKILLS_TITLE, added, (line) => gone.some((name) => line.startsWith(name)));
}

function editItems(
  text: string,
  title: string,
  added: readonly InstalledItem[],
  gone: (line: string) => boolean,
): string {
  const lines = text.split('\n');
  const heading = `## ${title}`;
  const start = lines.indexOf(heading);
  if (start === -1) {
    if (added.length === 0) return text;
    // Skills are listed before hooks.
    const hooks = title === HOOKS_TITLE ? -1 : lines.indexOf(`## ${HOOKS_TITLE}`);
    if (hooks === -1) return [text, ...itemLines(title, added)].join('\n');
    return [
      ...lines.slice(0, hooks),
      ...itemLines(title, added).slice(1),
      '',
      ...lines.slice(hooks),
    ].join('\n');
  }
  const next = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line));
  const end = next === -1 ? lines.length : next;
  const body = lines.slice(start + 1, end).filter((line) => !(line.startsWith('- ') && gone(line)));
  while (body.at(-1) === '') body.pop();
  const kept = [...body, ...added.map(itemLine)];
  const before = lines.slice(0, start);
  const after = lines.slice(end);
  if (kept.every((line) => line === '')) {
    while (before.at(-1) === '') before.pop();
    return [...before, ...(after.length === 0 ? [] : ['', ...after])].join('\n');
  }
  if (kept[0] !== '') kept.unshift('');
  return [...before, heading, ...kept, ...(after.length === 0 ? [] : ['', ...after])].join('\n');
}

/** The same for the `- hooks:` line of one agent's block. */
export function editAgentHooks(
  text: string,
  added: readonly string[],
  removed: readonly string[],
): string {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => line.startsWith('- hooks: '));
  const current = [...(lines[index] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
  const kept = current.filter((path) => !removed.includes(path) && !added.includes(path));
  const paths = [...kept, ...added];
  const line = `- hooks: ${paths.map(code).join(', ')}`;
  if (index === -1) return paths.length === 0 ? text : [...lines, line].join('\n');
  return [
    ...lines.slice(0, index),
    ...(paths.length === 0 ? [] : [line]),
    ...lines.slice(index + 1),
  ].join('\n');
}

/** The `- skills:` line of one agent's block names where skills are recorded, once. */
export function editAgentSkills(text: string, location: string, any: boolean): string {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => line.startsWith('- skills: '));
  const line = `- skills: ${code(location)}`;
  if (index !== -1) lines.splice(index, 1, ...(any ? [line] : []));
  else if (any) {
    const hooks = lines.findIndex((item) => item.startsWith('- hooks: '));
    lines.splice(hooks === -1 ? lines.length : hooks, 0, line);
  }
  return lines.join('\n');
}

/** What only one agent needs, in its own block so shared files stay separable. */
export function agentGuidance(id: AgentId, input: GuidanceInput): string {
  const adapter = AGENTS[id];
  const mine = (items: readonly InstalledItem[] | undefined) =>
    (items ?? []).filter((item) => item.agents.includes(id));
  const lines = [`## ${adapter.label}`, '', `- 실행: ${code(adapter.executable)}`];
  const skills = mine(input.skills);
  const hooks = mine(input.hooks);
  if (skills.length > 0) {
    const locations = [...new Set(skills.map((item) => code(item.location)))];
    lines.push(`- skills: ${locations.join(', ')}`);
  }
  if (hooks.length > 0) {
    lines.push(`- hooks: ${hooks.map((item) => code(item.location)).join(', ')}`);
  }
  return lines.join('\n');
}

/** The managed block of the project `README.md`. Does not describe the project's own stack. */
export function projectReadme(input: GuidanceInput): string {
  const lines = [
    '## Agent 하네스',
    '',
    '이 저장소는 agent-harness-initializer로 agent 작업 구조를 준비했습니다.',
    '',
    '### 선택한 agent',
    '',
    ...input.agents.map((id) => {
      const adapter = AGENTS[id];
      return `- ${adapter.label}: 안내 파일 ${code(adapter.guidanceFile)}, 실행 ${code(adapter.executable)}`;
    }),
    '',
    '### 준비한 경로',
    '',
    ...table(pathRows(input)),
    '',
    '### 시작하기',
    '',
    `1. 지시서 규칙은 ${code(`${input.selection.instructions}/README.md`)}를 읽습니다.`,
    `2. 선택한 agent를 프로젝트 루트에서 실행합니다. agent는 ${guidanceFiles(input.agents).map(code).join('·')}의 안내를 따릅니다.`,
  ];
  if (input.selection.references !== undefined) {
    lines.push(
      `3. 참고 문서는 직접 내려받아 ${code(`${input.selection.references}/`)}에 둡니다. 도구는 문서를 가져오지 않습니다.`,
    );
  }
  const incomplete = input.incomplete ?? [];
  if (incomplete.length > 0) {
    lines.push('', '### 설치 미완료 항목', '', ...incomplete.map((item) => `- ${item}`));
  }
  return lines.join('\n');
}

/**
 * Change specs for the guidance files and README. Returns nothing without
 * agents (SPEC §3 "agent가 없는 경우").
 */
export function guidanceSpecs(input: GuidanceInput): ChangeSpec[] {
  if (input.agents.length === 0) return [];
  const specs: ChangeSpec[] = [];
  const common = commonGuidance(input);
  for (const file of guidanceFiles(input.agents)) {
    const key = file === 'CLAUDE.md' ? 'claude-md' : 'agents-md';
    specs.push({
      kind: 'managed-block',
      id: `${key}-common`,
      path: file,
      syntax: 'markdown',
      blockId: 'guidance',
      content: common,
    });
    for (const id of input.agents.filter((agent) => AGENTS[agent].guidanceFile === file)) {
      specs.push({
        kind: 'managed-block',
        id: `${key}-${id}`,
        path: file,
        syntax: 'markdown',
        blockId: `agent-${id}`,
        content: agentGuidance(id, input),
      });
    }
  }
  specs.push({
    kind: 'managed-block',
    id: 'readme',
    path: 'README.md',
    syntax: 'markdown',
    blockId: 'readme',
    content: projectReadme(input),
  });
  return specs;
}
