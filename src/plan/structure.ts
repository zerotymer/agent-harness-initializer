import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKLOG_STATUSES, DATABASE_SCHEMA } from './database.js';
import type { ChangeSpec } from './plan.js';
import { findPathOverlaps, isNotFound, normalizeRelativePath } from './paths.js';

/**
 * Directory choices (SPEC §4). `instructions` is required; the others are
 * optional and independent: `undefined` means "do not create".
 */
export interface PathSelection {
  readonly instructions: string;
  readonly references?: string | undefined;
  readonly output?: string | undefined;
  readonly scripts?: string | undefined;
}

export interface StructureOptions {
  /** Whether a database is created (0005). Only then does the README describe it. */
  readonly database?: boolean;
}

export const DEFAULT_PATHS = {
  instructions: 'instructions',
  references: 'references',
  output: '.output',
  scripts: '.scripts',
} as const satisfies Required<PathSelection>;

/** Local state directory; reserved, so selected paths may not overlap it. */
export const HARNESS_DIR = '.harness';
export const DATABASE_FILE = 'agents.db';

const LABELS: Record<keyof PathSelection, string> = {
  instructions: '지시서',
  references: '참고 문서',
  output: '산출물',
  scripts: '스크립트',
};

export type SelectionCheck =
  | { readonly ok: true; readonly selection: PathSelection }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Normalizes the chosen paths and rejects invalid, identical or nested ones. */
export function validateSelection(input: PathSelection): SelectionCheck {
  const errors: string[] = [];
  const normalized: Partial<Record<keyof PathSelection, string>> = {};
  for (const key of Object.keys(LABELS) as (keyof PathSelection)[]) {
    const value = input[key];
    if (value === undefined) continue;
    const checked = normalizeRelativePath(value);
    if (checked.ok) normalized[key] = checked.path;
    else errors.push(`${LABELS[key]} 경로: ${checked.reason}`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const named = Object.entries(normalized).map(([key, path]) => ({
    label: LABELS[key as keyof PathSelection],
    path,
  }));
  named.push({ label: '로컬 상태', path: HARNESS_DIR });
  const labelOf = (path: string) => named.find((entry) => entry.path === path)?.label ?? path;
  for (const overlap of findPathOverlaps(named.map((entry) => entry.path))) {
    const relation = overlap.kind === 'same' ? '같습니다' : '서로 겹칩니다';
    errors.push(
      `${labelOf(overlap.a)}(${overlap.a})와 ${labelOf(overlap.b)}(${overlap.b}) 경로가 ${relation}.`,
    );
  }
  if (errors.length > 0) return { ok: false, errors };
  const { instructions, references, output, scripts } = normalized;
  if (instructions === undefined) return { ok: false, errors: ['지시서 경로는 필수입니다.'] };
  return { ok: true, selection: { instructions, references, output, scripts } };
}

/** Rules for the `.gitignore` managed block; only paths actually created get a rule. */
export function gitignoreRules(selection: PathSelection): string {
  const ins = selection.instructions;
  const lines = [
    `/${ins}/*`,
    `!/${ins}/README.md`,
    `!/${ins}/completed.log`,
    `!/${ins}/.completed/`,
    `!/${ins}/.completed/**`,
  ];
  if (selection.output !== undefined) lines.push(`/${selection.output}/`);
  lines.push(`/${HARNESS_DIR}/`);
  return lines.join('\n');
}

/** The managed block of `instructions/README.md` (SPEC §6). Only created items are described. */
export function instructionsReadme(
  selection: PathSelection,
  options: StructureOptions = {},
): string {
  const ins = selection.instructions;
  const lines = [
    `# ${ins}`,
    '',
    '이 폴더는 진행 중인 작업 지시서를 둡니다. 사람과 모든 agent가 읽는 지시서 규칙의 기준 문서입니다.',
    '이 README는 지시서가 아니므로 순번 규칙과 완료 처리 대상에서 제외합니다.',
    '',
    '## 지시서 작성',
    '',
    `- 지시서 하나를 \`${ins}/NNNN_TITLE.md\` 파일 하나로 만듭니다. \`NNNN\`은 \`0000\`부터 시작하는 4자리 순번입니다.`,
    '- 순번은 이 작업 사본 안의 로컬 순서이며 브랜치 사이의 전역 번호가 아닙니다.',
    '- 만들 때 머리말에 UUID를 기록합니다. UUID는 독립된 작업 사본 사이에서도 고유해야 합니다.',
    '',
    '```markdown',
    '# 0000 — <제목>',
    '',
    '> UUID: <uuid>',
    '```',
    '',
    '## 완료 처리',
    '',
    `- 완료한 지시서는 파일 이름을 \`<UUID>.md\`로 바꾸어 \`${ins}/.completed/\`로 옮깁니다.`,
    `- \`${ins}/completed.log\`에 한 줄을 추가합니다. 추가만 하며 기존 줄을 수정·삭제·재정렬하지 않습니다.`,
    '',
    '```text',
    '순번 | UUID | 제목 | 상태 | 변경일',
    '0000 | 550e8400-e29b-41d4-a716-446655440000 | 초기 구조 정리 | DONE | 2026-11-30 12:00:00 +0900',
    '```',
    '',
    '- 상태는 항상 `DONE`입니다. 진행 중인 지시서와 그 상태는 로컬 정보이므로 기록하지 않습니다.',
    '- 제목은 한 줄 텍스트이며 `|`와 줄바꿈을 넣지 않습니다.',
    '- 변경일은 시간대 오프셋을 포함한 로컬 시각입니다.',
    '',
    '## Git 정책',
    '',
    '| 경로 | Git |',
    '|---|---|',
    `| \`${ins}/README.md\` | 포함 |`,
    `| \`${ins}/completed.log\` | 포함 |`,
    `| \`${ins}/.completed/\` | 포함 |`,
    `| \`${ins}/NNNN_TITLE.md\` (진행 중인 지시서) | 제외 |`,
  ];
  if (options.database === true) {
    lines.push(`| \`${ins}/${DATABASE_FILE}\`와 SQLite 보조 파일 | 제외 |`);
  }
  lines.push('', `\`${ins}/\` 아래의 그 밖의 파일도 Git에서 제외됩니다.`);
  if (options.database === true) {
    lines.push(
      '',
      '## 데이터베이스',
      '',
      `- \`${ins}/${DATABASE_FILE}\`는 백로그를 담는 SQLite3 DB입니다.`,
      '- 초기화 도구는 빈 DB와 초기 스키마만 만듭니다. 이후 내용 갱신은 로컬 agent가 합니다.',
      `- \`backlog\` 테이블: 순번(\`seq\`), 제목(\`title\`), 내용(\`content\`), 상태(\`status\`). 상태는 ${BACKLOG_STATUSES.map((s) => `\`${s}\``).join(', ')} 중 하나를 씁니다.`,
      '- 기존 데이터를 지우거나 스키마를 바꾸지 않습니다.',
      '- Git에서 제외되므로 clone한 환경에는 없을 수 있습니다. 없으면 로컬 agent가 아래 SQL로 만듭니다.',
      '',
      '```sql',
      DATABASE_SCHEMA,
      '```',
    );
  }
  return lines.join('\n');
}

async function isEmptyOrMissing(root: string, path: string): Promise<boolean> {
  try {
    return (await readdir(join(root, path))).length === 0;
  } catch (error) {
    if (isNotFound(error)) return true;
    // A file in the way or an unreadable directory: let planning report it.
    return false;
  }
}

/**
 * Change specs for the directory structure, `.gitignore` block and
 * `instructions/README.md`. Reads only to decide where `.gitkeep` is needed.
 * `selection` must come from `validateSelection`.
 */
export async function structureSpecs(
  root: string,
  selection: PathSelection,
  options: StructureOptions = {},
): Promise<ChangeSpec[]> {
  const ins = selection.instructions;
  const completed = `${ins}/.completed`;
  const specs: ChangeSpec[] = [
    { kind: 'directory', id: 'instructions', path: ins },
    { kind: 'directory', id: 'instructions-completed', path: completed },
    {
      kind: 'file',
      id: 'instructions-log',
      path: `${ins}/completed.log`,
      content: '',
      keepExisting: true,
    },
    {
      kind: 'managed-block',
      id: 'instructions-readme',
      path: `${ins}/README.md`,
      syntax: 'markdown',
      blockId: 'instructions',
      content: instructionsReadme(selection, options),
    },
  ];

  const keep = async (id: string, path: string) => {
    if (await isEmptyOrMissing(root, path)) {
      specs.push({
        kind: 'file',
        id: `${id}-gitkeep`,
        path: `${path}/.gitkeep`,
        content: '',
        keepExisting: true,
      });
    }
  };
  await keep('instructions-completed', completed);

  if (selection.references !== undefined) {
    specs.push({ kind: 'directory', id: 'references', path: selection.references });
    await keep('references', selection.references);
  }
  if (selection.output !== undefined) {
    specs.push({ kind: 'directory', id: 'output', path: selection.output });
  }
  if (selection.scripts !== undefined) {
    specs.push({ kind: 'directory', id: 'scripts', path: selection.scripts });
    await keep('scripts', selection.scripts);
  }

  if (options.database === true) {
    specs.push({ kind: 'database', id: 'database', path: `${ins}/${DATABASE_FILE}` });
  }

  specs.push({
    kind: 'managed-block',
    id: 'gitignore',
    path: '.gitignore',
    syntax: 'hash',
    content: gitignoreRules(selection),
  });
  return specs;
}
