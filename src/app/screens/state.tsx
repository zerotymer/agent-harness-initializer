import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { ProjectState } from '../../collect/project-state.js';
import { RESTART_COMMAND } from '../../external/agents.js';
import { PLAN_FILE } from '../../plan/stored-plan.js';
import { Help, Pointer, moveCursor } from '../ui.js';

const FILE_LABELS = {
  ok: '일치',
  modified: '수정됨',
  missing: '없음',
  invalid: '마커 손상',
} as const;

const list = (value: unknown) =>
  Array.isArray(value) && value.length > 0 ? value.map(String).join(', ') : '없음';

/**
 * SPEC §5: a completed project only gets a summary and a read-only check
 * against the lock. The only changes offered are to its hooks and skills, and
 * only when the user asks with `h` or `s` (instructions 0019 and 0020).
 */
export function InitializedScreen(props: {
  readonly state: Extract<ProjectState, { kind: 'initialized' }>;
  readonly onHooks: () => void;
  readonly onSkills: () => void;
  readonly onExit: () => void;
}) {
  useInput((input, key) => {
    if (input === 'h') props.onHooks();
    else if (input === 's') props.onSkills();
    else if (key.return || key.escape || input === 'q') props.onExit();
  });
  const { config, verification, localState } = props.state;
  const paths = (config.paths ?? {}) as Record<string, unknown>;
  const differing = [
    ...verification.files.filter((file) => file.status !== 'ok'),
    ...verification.blocks.filter((block) => block.status !== 'ok'),
  ];
  return (
    <Box flexDirection="column">
      <Text bold color="green">
        이미 초기 설정을 마친 프로젝트입니다. 읽기 전용으로 확인만 합니다.
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text>preset: {String(config.preset)}</Text>
        <Text>agent: {list(config.agents)}</Text>
        <Text>
          경로:{' '}
          {Object.entries(paths)
            .map(([key, value]) => `${key}=${String(value)}`)
            .join(', ')}
        </Text>
        <Text>DB: {config.database === true ? '사용' : '사용 안 함'}</Text>
        <Text>skills: {list(config.skills)}</Text>
        <Text>hooks: {list(config.hooks)}</Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>검증</Text>
        <Text>
          lock 파일:{' '}
          {verification.lock === 'present'
            ? '있음'
            : verification.lock === 'missing'
              ? '없음'
              : '읽을 수 없음'}
          {' · '}파일 {String(verification.files.length)}개 · 관리 블록{' '}
          {String(verification.blocks.length)}개
        </Text>
        <Text>
          DB:{' '}
          {verification.database === 'present'
            ? '있음'
            : verification.database === 'absent'
              ? '없음 (DB는 공유되지 않으므로 이 환경의 agent가 만듭니다)'
              : '선택하지 않음'}
        </Text>
        {differing.length === 0 ? (
          <Text color="green">lock과 일치합니다.</Text>
        ) : (
          <Box flexDirection="column">
            <Text color="yellow">
              lock과 다른 항목 {String(verification.conflicts)}개 (수정하지 않음):
            </Text>
            {differing.map((item) => (
              <Text key={`${item.path}#${item.id}`} color="yellow">
                - {item.path} ({item.id}): {FILE_LABELS[item.status]}
              </Text>
            ))}
          </Box>
        )}
        {localState ? null : (
          <Text dimColor>.harness/(설치 이력·백업)가 없습니다. clone한 환경에서는 정상입니다.</Text>
        )}
      </Box>
      <Text dimColor>
        hook은 h, skill은 s를 눌러 추가하거나 제거할 수 있습니다. 경로 변경·agent 설치·문서 갱신은
        제공하지 않습니다. 아무것도 바꾸지 않았습니다.
      </Text>
      <Help>h hook 관리 · s skill 관리 · Enter/q 종료</Help>
    </Box>
  );
}

export function BrokenScreen(props: {
  readonly file: string;
  readonly reason: string;
  readonly onExit: () => void;
}) {
  useInput((input, key) => {
    if (key.return || key.escape || input === 'q') props.onExit();
  });
  return (
    <Box flexDirection="column">
      <Text bold color="red">
        설정 파일을 읽을 수 없어 진행하지 않습니다.
      </Text>
      <Text>
        {props.file}: {props.reason}
      </Text>
      <Text dimColor>
        파일을 직접 고치거나 원래대로 되돌린 뒤 다시 실행하세요. 도구는 이 파일을 고치거나 덮어쓰지
        않습니다. 아무것도 바꾸지 않았습니다.
      </Text>
      <Help>Enter/q 종료</Help>
    </Box>
  );
}

export type ExternalDecision = 'installed' | 'retry' | 'skip';

/**
 * SPEC §5 and §11-9: an unfinished stored plan. Only an explicit retry of
 * the unfinished items is offered; installs whose result is unknown are
 * confirmed first.
 */
export function InterruptedScreen(props: {
  readonly state: Extract<ProjectState, { kind: 'interrupted' }>;
  readonly onDecide: (id: string, decision: ExternalDecision) => Promise<void>;
  readonly onRetry: () => void;
  readonly onExit: () => void;
}) {
  const { plan, check } = props.state;
  const unknown = check.unknownExternal;
  // Failed ones may never succeed; without giving up nothing else could be changed.
  const stuck = plan.external
    .filter((item) => item.status === 'failed' || item.status === 'cancelled')
    .map((item) => item.id);
  const asked = unknown.length > 0 ? unknown : stuck;
  const removal = (id: string) =>
    plan.external.some((item) => item.id === id && item.kind === 'skill-removal');
  const [cursor, setCursor] = useState(0);
  useInput((input, key) => {
    setCursor((value) => moveCursor(value, asked.length, input, key));
    const id = unknown[cursor];
    if (id !== undefined) {
      if (input === 'i') void props.onDecide(id, 'installed');
      if (input === 'r') void props.onDecide(id, 'retry');
      if (input === 's') void props.onDecide(id, 'skip');
      return;
    }
    const failed = stuck[cursor];
    if (failed !== undefined && input === 's') void props.onDecide(failed, 'skip');
    if (key.return) props.onRetry();
    if (input === 'q' || key.escape) props.onExit();
  });
  const pendingExternal = plan.external.filter(
    (item) => item.status !== 'installed' && item.status !== 'skipped',
  );
  const notReady = check.retry.filter((item) => !item.ready);
  return (
    <Box flexDirection="column">
      <Text bold color="yellow">
        이전 적용이 끝나지 않았습니다 ({plan.createdAt})
      </Text>
      <Text dimColor>
        저장된 계획 {PLAN_FILE}에서 완료하지 않은 항목만 다시 시도합니다. 완료한{' '}
        {String(plan.items.length - check.retry.length)}개 항목은 그대로 둡니다.
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>재시도할 로컬 항목 {String(check.retry.length)}개</Text>
        {check.retry.map((item) => (
          <Text key={item.id} {...(item.ready ? {} : { color: 'red' })}>
            - {item.path} ({item.id})
            {item.ready ? '' : ' — 계획 이후 파일이 바뀌어 재시도하면 실패합니다'}
          </Text>
        ))}
      </Box>
      {check.alreadyApplied.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text>중단 직전에 이미 적용된 항목 (다시 쓰지 않고 완료로 기록):</Text>
          {check.alreadyApplied.map((item) => (
            <Text key={item.id}>
              - {item.path} ({item.id})
            </Text>
          ))}
        </Box>
      )}
      {pendingExternal.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>남은 외부 작업</Text>
          {pendingExternal.map((item) => (
            <Text key={item.id}>
              {unknown.length === 0 && stuck.length > 0 ? (
                <Pointer active={stuck[cursor] === item.id} />
              ) : (
                '- '
              )}
              skill {item.id}
              {item.kind === 'skill-removal' ? ' 제거' : ''}: {item.status}
              {item.message === undefined ? '' : ` — ${item.message}`}
            </Text>
          ))}
        </Box>
      )}
      {check.changedSinceDone.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text color="yellow">완료 후 바뀐 파일 (다시 실행하지 않음):</Text>
          {check.changedSinceDone.map((item) => (
            <Text key={item.id} color="yellow">
              - {item.path} ({item.id})
            </Text>
          ))}
        </Box>
      )}
      {unknown.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color="yellow">
            중단될 때 실행 중이던 외부 작업입니다. 결과를 확인해 알려주세요.
          </Text>
          {unknown.map((id, index) => (
            <Text key={id}>
              <Pointer active={index === cursor} />
              skill {id}
              {removal(id) ? ' 제거' : ' 설치'}
            </Text>
          ))}
          <Help>↑↓ 이동 · i 완료되어 있음 · r 다시 실행 · s 건너뛰기 · Ctrl+C 종료</Help>
        </Box>
      ) : (
        <Box flexDirection="column">
          {notReady.length > 0 ? (
            <Text color="red">
              바뀐 파일은 원래대로 되돌리거나, 그대로 두고 재시도해 해당 항목을 실패로 남길 수
              있습니다.
            </Text>
          ) : null}
          {stuck.length === 0 ? null : (
            <Text dimColor>
              s를 누르면 선택한 외부 작업을 포기합니다. 설정 파일과 안내 문서는 되돌리지 않습니다.
            </Text>
          )}
          <Help>
            Enter 미완료 항목 재시도{stuck.length === 0 ? '' : ' · ↑↓ 이동 · s 포기'} · q 종료
            (나중에 {RESTART_COMMAND}로 재시도)
          </Help>
        </Box>
      )}
    </Box>
  );
}
