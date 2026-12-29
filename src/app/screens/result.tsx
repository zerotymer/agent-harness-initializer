import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { GitReport } from '../../collect/git.js';
import { RESTART_COMMAND } from '../../external/agents.js';
import { HOOK_ADAPTERS } from '../../external/hooks.js';
import { PERMISSION_ADAPTERS } from '../../external/permissions.js';
import {
  type ChangePurpose,
  PLAN_FILE,
  type StoredExternal,
  type StoredItem,
  type StoredPlan,
} from '../../plan/stored-plan.js';
import { HISTORY_FILE } from '../../apply/history.js';
import { type AgentInstallRecord, InstallLog } from './agents.js';
import { Help } from '../ui.js';

/**
 * What the agents ignore until the user trusts the folder (instruction 0018).
 * Codex silently runs without its rules, deny rules included.
 */
function trustNotes(paths: readonly string[]): string[] {
  const has = (path: string | undefined) => path !== undefined && paths.includes(path);
  const codexHooks = has(HOOK_ADAPTERS.codex?.configFile);
  const notes: string[] = [];
  if (has(PERMISSION_ADAPTERS.claude?.configFile)) {
    notes.push('Claude: 처음 실행할 때 폴더를 신뢰해야 hook과 허용 규칙이 적용됩니다.');
  }
  if (codexHooks || has(PERMISSION_ADAPTERS.codex?.configFile)) {
    notes.push(
      `Codex: 폴더를 신뢰하기 전에는 거부 규칙을 포함한 권한 규칙과 hook이 모두 적용되지 않습니다.${codexHooks ? ' hook은 /hooks에서도 신뢰해야 합니다.' : ''}`,
    );
  }
  return notes;
}

const OUTCOME_LABELS: Record<StoredItem['outcome'], string> = {
  done: '완료',
  skipped: '건너뜀',
  failed: '실패',
  pending: '미완료',
};

const externalLabel = (item: StoredExternal) =>
  item.kind === 'skill-removal' && item.status === 'installed'
    ? '제거됨'
    : `${item.kind === 'skill-removal' ? '제거 ' : ''}${EXTERNAL_LABELS[item.status]}`;

const EXTERNAL_LABELS: Record<StoredExternal['status'], string> = {
  pending: '미실행',
  running: '결과 모름',
  installed: '설치됨',
  failed: '실패',
  cancelled: '취소됨',
  skipped: '건너뜀',
};

export const purposeLabel = (purpose: ChangePurpose | undefined) =>
  purpose === undefined ? '초기 설정' : purpose === 'hooks' ? 'hook 변경' : 'skill 변경';

/** Progress while a plan is applied. Ctrl+C stops before the next item. */
export function ApplyingScreen(props: {
  readonly lines: readonly { readonly text: string; readonly color?: string }[];
  readonly stopping: boolean;
}) {
  const shown = props.lines.slice(-14);
  return (
    <Box flexDirection="column">
      <Text bold>적용하는 중…</Text>
      <Box flexDirection="column" marginTop={1}>
        {shown.map((line, index) => (
          <Text key={index} {...(line.color === undefined ? {} : { color: line.color })}>
            {line.text}
          </Text>
        ))}
      </Box>
      {props.stopping ? (
        <Text color="yellow">중단 요청을 받았습니다. 진행 중인 항목이 끝나면 멈춥니다.</Text>
      ) : (
        <Help>Ctrl+C 중단 (완료한 항목은 남고, 다시 실행하면 미완료 항목만 재시도합니다)</Help>
      )}
    </Box>
  );
}

function GitLines(props: { readonly report: GitReport | undefined }) {
  const { report } = props;
  if (report === undefined) return null;
  if (report.status === 'no-repo') {
    return <Text dimColor>Git 저장소가 아니어서 ignore 규칙을 확인하지 않았습니다.</Text>;
  }
  if (report.status === 'unavailable') {
    return <Text color="yellow">Git 확인을 하지 못했습니다: {report.reason}</Text>;
  }
  const clean =
    report.ignoredShared.length === 0 &&
    report.notExcluded.length === 0 &&
    report.trackedExcluded.length === 0;
  return (
    <Box flexDirection="column">
      {clean ? <Text color="green">Git ignore 규칙을 확인했습니다. 문제 없음.</Text> : null}
      {report.ignoredShared.map((item) => (
        <Text key={item.path} color="yellow">
          공유해야 하지만 다른 규칙이 제외함: {item.path} ({item.rule})
        </Text>
      ))}
      {report.notExcluded.map((path) => (
        <Text key={path} color="yellow">
          제외되어야 하지만 규칙이 적용되지 않음: {path}
        </Text>
      ))}
      {report.trackedExcluded.map((path) => (
        <Text key={path} color="yellow">
          이미 Git이 추적 중인 제외 대상 (직접 git rm --cached 필요): {path}
        </Text>
      ))}
    </Box>
  );
}

/**
 * SPEC §3-7: per-item success, failure and skip, external installs, agent
 * installs, result paths, how to retry and the manual references step.
 */
export function ResultScreen(props: {
  readonly stored: StoredPlan | undefined;
  readonly error?: string;
  readonly git: GitReport | undefined;
  readonly installs: readonly AgentInstallRecord[];
  readonly references: string | undefined;
  readonly onExit: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  useInput((input, key) => {
    if (input === 'v') setShowAll((value) => !value);
    else if (key.return || input === 'q' || key.escape) props.onExit();
  });
  const items = props.stored?.items ?? [];
  const external = props.stored?.external ?? [];
  const count = (outcome: StoredItem['outcome']) =>
    items.filter((item) => item.outcome === outcome).length;
  const problems = items.filter((item) => item.outcome === 'failed' || item.outcome === 'pending');
  const externalProblems = external.filter(
    (item) => item.status !== 'installed' && item.status !== 'skipped',
  );
  const complete =
    props.error === undefined && problems.length === 0 && externalProblems.length === 0;
  const paths = [
    ...new Set(items.filter((item) => item.outcome === 'done').map((item) => item.path)),
  ];
  const listed = showAll ? items : problems;
  const purpose = props.stored?.purpose;
  const subject = purposeLabel(purpose);
  // Turning hooks off needs no trust.
  const registered = items.some(
    (item) => item.outcome === 'done' && item.id.startsWith('hook-register-'),
  );
  const trust = purpose !== undefined && !registered ? [] : trustNotes(paths);

  return (
    <Box flexDirection="column">
      <Text bold color={complete ? 'green' : 'yellow'}>
        {complete ? `${subject}을 마쳤습니다.` : `${subject}이 끝나지 않았습니다.`}
      </Text>
      {props.error === undefined ? null : <Text color="red">{props.error}</Text>}
      <Text>
        로컬 항목: 완료 {String(count('done'))} · 건너뜀 {String(count('skipped'))} · 실패{' '}
        {String(count('failed'))} · 미완료 {String(count('pending'))}
      </Text>
      {listed.length === 0 ? null : (
        <Box flexDirection="column">
          {listed.map((item) => (
            <Text
              key={item.id}
              color={
                item.outcome === 'failed'
                  ? 'red'
                  : item.outcome === 'pending'
                    ? 'yellow'
                    : undefined
              }
            >
              - [{OUTCOME_LABELS[item.outcome]}] {item.path}
              {item.error === undefined ? '' : ` — ${item.error}`}
            </Text>
          ))}
        </Box>
      )}
      {external.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>외부 작업 (skills)</Text>
          {external.map((item) => (
            <Text
              key={item.id}
              color={
                item.status === 'installed'
                  ? 'green'
                  : item.status === 'skipped'
                    ? undefined
                    : 'yellow'
              }
            >
              - {item.id}: {externalLabel(item)}
              {item.message === undefined ? '' : ` — ${item.message}`}
            </Text>
          ))}
        </Box>
      )}
      <InstallLog installs={props.installs} />
      {paths.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>결과 경로</Text>
          <Text dimColor>
            {paths.slice(0, 12).join(', ')}
            {paths.length > 12 ? ` 외 ${String(paths.length - 12)}개` : ''}
          </Text>
          <Text dimColor>설치 이력: {HISTORY_FILE} · 백업: .harness/backups/</Text>
        </Box>
      )}
      <Box flexDirection="column" marginTop={1}>
        <GitLines report={props.git} />
      </Box>
      {complete ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>재시도 방법</Text>
          <Text>
            같은 폴더에서 <Text color="cyan">{RESTART_COMMAND}</Text>를 다시 실행하면 저장된 계획(
            {PLAN_FILE})의 미완료 항목만 다시 시도합니다. 완료한 항목은 다시 실행하지 않습니다.
          </Text>
          <Text dimColor>외부 설치 명령이 바꾼 내용까지 모두 되돌린다고 보장하지 않습니다.</Text>
        </Box>
      )}
      {trust.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>agent를 처음 실행할 때</Text>
          {trust.map((note) => (
            <Text key={note} color="yellow">
              - {note}
            </Text>
          ))}
        </Box>
      )}
      {props.references === undefined ? null : (
        <Box marginTop={1}>
          <Text>
            참고 문서는 직접 내려받아 <Text color="cyan">{props.references}/</Text>에 배치하세요.
            도구는 문서를 내려받거나 압축을 풀지 않습니다.
          </Text>
        </Box>
      )}
      <Help>v 전체 항목 보기 · Enter/q 종료</Help>
    </Box>
  );
}
