import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import { AGENTS } from '../../external/agents.js';
import { displayCommand, skillCommand, skillRemoveCommand } from '../../external/skills.js';
import {
  type ChangeAction,
  type ConflictResolution,
  type Plan,
  type PlannedChange,
  unresolvedConflicts,
} from '../../plan/plan.js';
import type { InitBuild } from '../initialize.js';
import { type AgentInstallRecord, InstallLog } from './agents.js';
import { Help, Pointer, moveCursor, visibleWindow } from '../ui.js';

export const ACTION_LABELS: Record<ChangeAction, string> = {
  create: '생성',
  append: '추가',
  update: '갱신',
  delete: '삭제',
  skip: '건너뜀',
  conflict: '충돌',
};

const ACTION_COLORS: Record<ChangeAction, string> = {
  create: 'green',
  append: 'cyan',
  update: 'yellow',
  delete: 'magenta',
  skip: 'gray',
  conflict: 'red',
};

function ChangeRow(props: { readonly change: PlannedChange; readonly active: boolean }) {
  const { change } = props;
  const resolved =
    change.resolution === undefined
      ? ''
      : change.resolution === 'overwrite'
        ? change.spec.kind === 'delete'
          ? ' → 삭제'
          : ' → 덮어쓰기'
        : ' → 건너뛰기';
  return (
    <Box flexDirection="column">
      <Text>
        <Pointer active={props.active} />
        <Text color={ACTION_COLORS[change.action]}>[{ACTION_LABELS[change.action]}]</Text>{' '}
        {change.path} <Text dimColor>({change.spec.id})</Text>
        <Text bold>{resolved}</Text>
      </Text>
      {change.reason !== undefined && (change.action === 'conflict' || props.active) ? (
        <Text dimColor> {change.reason}</Text>
      ) : null}
    </Box>
  );
}

/**
 * SPEC §3-5: every planned change and conflict, before anything is written.
 * Conflicts must be resolved (overwrite where allowed, or skip) to apply.
 */
export function ReviewScreen(props: {
  readonly build: InitBuild;
  readonly plan: Plan;
  readonly installs: readonly AgentInstallRecord[];
  readonly onResolve: (id: string, resolution: ConflictResolution) => void;
  readonly onApply: () => void;
  readonly onBack: () => void;
}) {
  const changes = props.plan.changes;
  const removals = props.build.skillRemovals ?? [];
  const external = [
    ...removals.map((request) => ({ request, removal: true })),
    ...props.build.skillRequests.map((request) => ({ request, removal: false })),
  ];
  const [cursor, setCursor] = useState(0);
  const unresolved = unresolvedConflicts(props.plan);
  useInput((input, key) => {
    setCursor((value) => moveCursor(value, changes.length, input, key));
    const change = changes[cursor];
    if (key.escape) {
      props.onBack();
      return;
    }
    if (change?.action === 'conflict') {
      if (input === 'o' && change.overwritable) props.onResolve(change.spec.id, 'overwrite');
      if (input === 's') props.onResolve(change.spec.id, 'skip');
    }
    if (input === 'a' || key.return) {
      if (unresolved.length === 0) props.onApply();
    }
  });

  const counts = new Map<ChangeAction, number>();
  for (const change of changes) counts.set(change.action, (counts.get(change.action) ?? 0) + 1);
  const [start, end] = visibleWindow(changes.length, cursor, 16);
  return (
    <Box flexDirection="column">
      <Text bold>변경 계획 검토</Text>
      <Text dimColor>
        {[...counts]
          .map(([action, count]) => `${ACTION_LABELS[action]} ${String(count)}`)
          .join(' · ')}
        {start > 0 || end < changes.length
          ? `  (${String(start + 1)}–${String(end)} / ${String(changes.length)})`
          : ''}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {changes.slice(start, end).map((change, offset) => (
          <ChangeRow key={change.spec.id} change={change} active={start + offset === cursor} />
        ))}
      </Box>
      {external.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>
            외부 {removals.length > 0 ? '작업' : '설치'} (로컬 항목이 모두 끝난 뒤 실행)
          </Text>
          {external.map(({ request, removal }) => {
            const command = removal ? skillRemoveCommand(request) : skillCommand(request);
            return (
              <Text key={request.id}>
                - skill {request.id}
                {removal ? ' 제거' : ''}:{' '}
                <Text color="cyan">
                  {'error' in command ? command.error : displayCommand(command.args)}
                </Text>
              </Text>
            );
          })}
        </Box>
      ) : null}
      {props.build.permissionPreviews.some((preview) => preview.unsupported.length > 0) ? (
        <Box flexDirection="column" marginTop={1}>
          {props.build.permissionPreviews.map((preview) =>
            preview.unsupported.length === 0 ? null : (
              <Text key={preview.agent} color="yellow">
                {AGENTS[preview.agent].label}에 적용하지 않는 규칙{' '}
                {String(preview.unsupported.length)}개 ({preview.notes})
              </Text>
            ),
          )}
        </Box>
      ) : null}
      {(props.build.warnings ?? []).map((warning) => (
        <Text key={warning} color="yellow">
          {warning}
        </Text>
      ))}
      <InstallLog installs={props.installs} />
      {unresolved.length > 0 ? (
        <Text color="red">
          충돌 {String(unresolved.length)}개를 처리해야 적용할 수 있습니다 (o 덮어쓰기 또는 삭제 · s
          건너뛰기).
        </Text>
      ) : (
        <Text color="green">
          Enter를 누르면 적용합니다. 그 전에 취소하면 프로젝트 파일은 바뀌지 않습니다.
        </Text>
      )}
      <Help>↑↓ 이동 · o 덮어쓰기/삭제 · s 건너뛰기 · Enter 적용 · Esc 뒤로 · q 취소하고 종료</Help>
    </Box>
  );
}
