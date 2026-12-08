import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import { evaluateSelection } from '../../collect/agent-selection.js';
import {
  AGENTS,
  AGENT_IDS,
  type AgentId,
  type Detection,
  STATUS_LABELS,
  installPlan,
} from '../../external/agents.js';
import { Check, Help, Pointer, TextField, moveCursor } from '../ui.js';

/** An agent install the user ran from this tool; reported apart from project changes (SPEC §3). */
export interface AgentInstallRecord {
  readonly id: AgentId;
  readonly outcome: 'installed' | 'failed';
  readonly detail: string;
}

const STATUS_COLORS: Record<Detection['status'], string> = {
  checking: 'gray',
  installed: 'green',
  'not-installed': 'yellow',
  'check-failed': 'red',
  unsupported: 'red',
};

function StatusText(props: { readonly detection: Detection | undefined }) {
  const { detection } = props;
  if (detection === undefined) return <Text dimColor>확인 전</Text>;
  const label = STATUS_LABELS[detection.status];
  const extra =
    detection.status === 'installed'
      ? ` ${detection.version}`
      : detection.status === 'check-failed' || detection.status === 'unsupported'
        ? ` — ${detection.reason}`
        : '';
  return (
    <Text color={STATUS_COLORS[detection.status]}>
      {label}
      {extra}
    </Text>
  );
}

/** First screen (SPEC §3-1): multi-select of the four agents with their install status. */
export function AgentsScreen(props: {
  readonly detections: ReadonlyMap<AgentId, Detection>;
  readonly selected: readonly AgentId[];
  readonly onToggle: (id: AgentId) => void;
  readonly onRecheck: () => void;
  readonly onNext: () => void;
}) {
  const [cursor, setCursor] = useState(0);
  useInput((input, key) => {
    setCursor((current) => moveCursor(current, AGENT_IDS.length, input, key));
    const id = AGENT_IDS[cursor];
    if (input === ' ' && id !== undefined) props.onToggle(id);
    if (input === 'r') props.onRecheck();
    if (key.return) props.onNext();
  });
  const checking = [...props.detections.values()].some((item) => item.status === 'checking');
  return (
    <Box flexDirection="column">
      <Text bold>사용할 agent를 선택하세요 (선택하지 않아도 됩니다)</Text>
      <Box flexDirection="column" marginTop={1}>
        {AGENT_IDS.map((id, index) => {
          const selected = props.selected.includes(id);
          const detection = props.detections.get(id);
          return (
            <Box key={id} flexDirection="column">
              <Text>
                <Pointer active={index === cursor} />
                <Check checked={selected} />
                {AGENTS[id].label.padEnd(20)} <StatusText detection={detection} />
              </Text>
              {selected && detection?.status === 'installed' ? (
                <Text dimColor> 로그인: {AGENTS[id].loginHint}</Text>
              ) : null}
            </Box>
          );
        })}
      </Box>
      {props.selected.length === 0 ? (
        <Text dimColor>
          agent 없이 진행하면 경로만 선택하며, DB·안내 파일·README·preset·skills·hooks는 만들지
          않습니다.
        </Text>
      ) : null}
      <Help>
        ↑↓ 이동 · Space 선택 · r 다시 확인 · Enter 다음{checking ? ' (확인 중…)' : ''} · q 종료
      </Help>
    </Box>
  );
}

type InstallMode =
  | { readonly kind: 'list' }
  | { readonly kind: 'confirm'; readonly id: AgentId }
  | { readonly kind: 'running'; readonly id: AgentId }
  | { readonly kind: 'path'; readonly id: AgentId };

/**
 * SPEC §3-2: selected agents that are not installed must be installed and
 * re-checked, or deselected, before going on. Install is npm only; manual
 * install copies the official command and leaves the TUI.
 */
export function AgentInstallScreen(props: {
  readonly detections: ReadonlyMap<AgentId, Detection>;
  readonly selected: readonly AgentId[];
  readonly installs: readonly AgentInstallRecord[];
  readonly onInstall: (id: AgentId) => Promise<void>;
  readonly onManual: (id: AgentId) => void;
  readonly onRecheck: (id: AgentId, executablePath?: string) => void;
  readonly onDeselect: (id: AgentId) => void;
  readonly onNext: () => void;
  readonly onBack: () => void;
}) {
  const gate = evaluateSelection(props.selected, props.detections);
  const waiting = gate.mode === 'blocked' ? gate.waiting : [];
  const [cursor, setCursor] = useState(0);
  const [mode, setMode] = useState<InstallMode>({ kind: 'list' });
  const current = waiting[Math.min(cursor, Math.max(0, waiting.length - 1))];

  useInput(
    (input, key) => {
      if (mode.kind === 'confirm') {
        if (input === 'y' || key.return) {
          setMode({ kind: 'running', id: mode.id });
          void props.onInstall(mode.id).finally(() => {
            setMode({ kind: 'list' });
          });
        } else if (input === 'n' || key.escape) {
          setMode({ kind: 'list' });
        }
        return;
      }
      if (mode.kind !== 'list') return;
      setCursor((value) => moveCursor(value, waiting.length, input, key));
      if (key.escape) {
        props.onBack();
        return;
      }
      if (key.return && gate.mode !== 'blocked') {
        props.onNext();
        return;
      }
      if (current === undefined) return;
      const detection = props.detections.get(current.id);
      if (input === 'i' && AGENTS[current.id].install.kind === 'npm') {
        if (detection?.status === 'not-installed') setMode({ kind: 'confirm', id: current.id });
      } else if (input === 'm') {
        props.onManual(current.id);
      } else if (input === 'r') {
        props.onRecheck(current.id);
      } else if (input === 'p') {
        setMode({ kind: 'path', id: current.id });
      } else if (input === 'd') {
        props.onDeselect(current.id);
      }
    },
    { isActive: mode.kind !== 'path' },
  );

  if (mode.kind === 'path') {
    return (
      <TextField
        key={mode.id}
        label={`${AGENTS[mode.id].label} 실행 파일 경로`}
        hint="설치 위치를 직접 지정해 다시 확인합니다."
        onSubmit={(value) => {
          setMode({ kind: 'list' });
          if (value.trim() !== '') props.onRecheck(mode.id, value.trim());
        }}
        onCancel={() => {
          setMode({ kind: 'list' });
        }}
      />
    );
  }

  if (mode.kind === 'confirm' || mode.kind === 'running') {
    const plan = installPlan(AGENTS[mode.id]);
    return (
      <Box flexDirection="column">
        <Text bold>{AGENTS[mode.id].label} 자동 설치</Text>
        {plan === undefined ? null : (
          <Box flexDirection="column" marginTop={1}>
            <Text>패키지: {packageName(mode.id)}</Text>
            <Text>대상 버전: {plan.version}</Text>
            <Text>설치 범위: {plan.scope}</Text>
            <Text>
              실행 명령: <Text color="cyan">{plan.display}</Text>
            </Text>
          </Box>
        )}
        {mode.kind === 'running' ? (
          <Text color="yellow">설치하는 중입니다… 완료 후 다시 확인합니다.</Text>
        ) : (
          <Help>y/Enter 설치 실행 · n/Esc 취소</Help>
        )}
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Text bold>선택한 agent 중 설치·확인이 필요한 항목</Text>
      {waiting.length === 0 ? (
        <Text color="green">모든 선택 agent가 설치·확인되었습니다. Enter로 진행하세요.</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {waiting.map((item, index) => (
            <Text key={item.id}>
              <Pointer active={index === cursor} />
              {item.reason}
            </Text>
          ))}
        </Box>
      )}
      {current === undefined ? null : (
        <Box flexDirection="column" marginTop={1}>
          {noNpmReason(current.id) === undefined ? null : (
            <Text dimColor>{noNpmReason(current.id)} 수동 설치만 가능합니다.</Text>
          )}
        </Box>
      )}
      <InstallLog installs={props.installs} />
      <Help>
        ↑↓ 이동 · i 자동 설치(npm) · m 수동 설치(명령 복사 후 종료) · r 다시 확인 · p 경로 지정 · d
        선택 해제 · Enter 다음 · Esc 뒤로
      </Help>
    </Box>
  );
}

export function InstallLog(props: { readonly installs: readonly AgentInstallRecord[] }) {
  if (props.installs.length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>이 실행에서 한 agent 설치 (시스템에 이미 반영됨)</Text>
      {props.installs.map((item, index) => (
        <Text key={index} color={item.outcome === 'installed' ? 'green' : 'red'}>
          - {AGENTS[item.id].label}: {item.outcome === 'installed' ? '설치됨' : '실패'} —{' '}
          {item.detail}
        </Text>
      ))}
    </Box>
  );
}

function packageName(id: AgentId): string {
  const install = AGENTS[id].install;
  return install.kind === 'npm' ? install.packageName : '';
}

function noNpmReason(id: AgentId): string | undefined {
  const install = AGENTS[id].install;
  return install.kind === 'none' ? install.reason : undefined;
}
