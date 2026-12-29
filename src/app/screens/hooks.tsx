import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { HookState, Installation } from '../../collect/hook-state.js';
import type { LoadedPreset } from '../../collect/preset/repository.js';
import type { AgentId } from '../../external/agents.js';
import { HOOK_ADAPTERS } from '../../external/hooks.js';
import { type HookTarget, changedTargets } from '../../plan/hook-changes.js';
import { hookSpecs } from '../../plan/hooks.js';
import { ErrorLines, Help, Pointer, TextField, moveCursor, visibleWindow } from '../ui.js';

const SOURCE_TEXTS = {
  hooks: {
    title: 'hook을 추가하거나 다시 켜려면 preset을 불러와야 합니다',
    without: '끄거나 삭제하기만 할 때는 필요 없습니다.',
    skip: '끄기·삭제만 하기',
  },
  skills: {
    title: '새 skill을 추가하려면 preset을 불러와야 합니다',
    without: '제거하거나 없어진 skill을 다시 설치할 때는 필요 없습니다.',
    skip: '불러오지 않고 계속',
  },
} as const;

/**
 * Adding needs the preset. Git and local sources are read only when the user
 * asks; removing works without them (instructions 0019 and 0020).
 */
export function RecordedSourceScreen(props: {
  readonly subject: 'hooks' | 'skills';
  readonly source: Exclude<Installation['source'], { type: 'builtin' }>;
  readonly presetId: string;
  /** Resolves with errors to show, or nothing when the next screen took over. */
  readonly onLoad: (dir?: string) => Promise<readonly string[] | undefined>;
  readonly onSkip: () => void;
  readonly onBack: () => void;
}) {
  const texts = SOURCE_TEXTS[props.subject];
  const [mode, setMode] = useState<'ask' | 'path' | 'busy'>('ask');
  const [errors, setErrors] = useState<readonly string[]>([]);
  const load = (dir?: string) => {
    setMode('busy');
    setErrors([]);
    void props.onLoad(dir).then((result) => {
      if (result === undefined) return;
      setErrors(result);
      setMode('ask');
    });
  };
  useInput(
    (input, key) => {
      if (key.escape) props.onBack();
      else if (input === 'r') props.onSkip();
      else if (key.return) {
        if (props.source.type === 'git') load();
        else setMode('path');
      }
    },
    { isActive: mode === 'ask' },
  );
  if (mode === 'path') {
    return (
      <TextField
        label="preset 저장소 폴더"
        hint={`preset "${props.presetId}"이 들어 있는 폴더. 상대 경로는 작업 디렉터리 기준입니다.`}
        onSubmit={(value) => {
          if (value.trim() === '') setMode('ask');
          else load(value.trim());
        }}
        onCancel={() => {
          setMode('ask');
        }}
      />
    );
  }
  return (
    <Box flexDirection="column">
      <Text bold>{texts.title}</Text>
      {props.source.type === 'git' ? (
        <Text>
          처음 설정할 때 쓴 commit을 가져옵니다: <Text color="cyan">{props.source.url}</Text> (
          {props.source.commit.slice(0, 12)})
        </Text>
      ) : (
        <Text>로컬 묶음으로 설정한 프로젝트입니다. 폴더 위치는 저장되어 있지 않습니다.</Text>
      )}
      <Text dimColor>{texts.without}</Text>
      {mode === 'busy' ? <Text color="yellow">preset을 읽는 중…</Text> : null}
      <ErrorLines errors={errors} />
      <Help>
        Enter {props.source.type === 'git' ? '가져오기' : '폴더 입력'} · r {texts.skip} · Esc 뒤로 ·
        q 종료
      </Help>
    </Box>
  );
}

interface Row {
  readonly id: string;
  readonly agent: AgentId;
  readonly event: string | undefined;
  readonly current: 'on' | 'off' | 'absent';
  /** Why the hook cannot be turned on. */
  readonly noOn: string | undefined;
  /** Why nothing about it can be changed. */
  readonly locked: string | undefined;
}

function hookRows(state: HookState, preset: LoadedPreset | undefined): Row[] {
  const offered = new Map(preset?.manifest.hooks.map((hook) => [hook.id, hook]) ?? []);
  const unsupported = new Map(
    preset?.unsupported
      .filter((item) => item.kind === 'hook')
      .map((item) => [item.id, item.reason]) ?? [],
  );
  const installed = state.hooks.map((hook): Row => {
    const offer = offered.get(hook.id);
    return {
      id: hook.id,
      agent: hook.agent,
      event: offer?.event,
      current: hook.registered ? 'on' : 'off',
      locked: state.configErrors.get(hook.agent),
      noOn:
        preset === undefined
          ? 'preset을 불러오지 않아 다시 켤 수 없습니다.'
          : offer?.agent !== hook.agent
            ? '불러온 preset에 이 hook이 없어 다시 켤 수 없습니다.'
            : unsupported.get(hook.id),
    };
  });
  const known = new Set(installed.map((row) => row.id));
  const available = (preset?.manifest.hooks ?? [])
    .filter((hook) => !known.has(hook.id))
    .map((hook): Row => {
      const agent = hook.agent as AgentId;
      return {
        id: hook.id,
        agent,
        event: hook.event,
        current: 'absent',
        locked:
          unsupported.get(hook.id) ??
          (HOOK_ADAPTERS[agent] === undefined
            ? `${hook.agent}에는 hook 어댑터가 없습니다.`
            : !state.agents.includes(agent)
              ? '처음 설정할 때 선택하지 않은 agent입니다.'
              : state.configErrors.get(agent)),
        noOn: undefined,
      };
    });
  return [...installed, ...available];
}

const CURRENT_LABELS = { on: '켜짐', off: '꺼짐', absent: '설치 안 됨' } as const;

function targetLabel(row: Row, target: HookTarget): string {
  if (target === 'delete') return '삭제 (등록과 스크립트)';
  if (target === 'off') return '끄기 (스크립트는 남김)';
  return row.current === 'absent' ? '추가' : '다시 켜기';
}

/** Choose what to turn on, turn off or delete. Nothing is written here. */
export function HookManageScreen(props: {
  readonly state: HookState;
  readonly preset: LoadedPreset | undefined;
  /** The preset read now is not the one the project was set up with. */
  readonly presetChanged: boolean;
  readonly initial: ReadonlyMap<string, HookTarget>;
  readonly onNext: (targets: ReadonlyMap<string, HookTarget>) => void;
  readonly onBack: () => void;
}) {
  const { state, preset } = props;
  const rows = hookRows(state, preset);
  const [targets, setTargets] = useState(props.initial);
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState<string | undefined>();
  const changes = changedTargets(state, targets);

  const set = (id: string, target: HookTarget | undefined) => {
    const next = new Map(targets);
    if (target === undefined) next.delete(id);
    else next.set(id, target);
    setTargets(next);
  };
  useInput((input, key) => {
    setCursor((value) => moveCursor(value, rows.length, input, key));
    setMessage(undefined);
    if (key.escape) {
      props.onBack();
      return;
    }
    if (key.return) {
      if (changes.size === 0) setMessage('바꾼 항목이 없습니다.');
      else props.onNext(changes);
      return;
    }
    const row = rows[cursor];
    if (row === undefined || (input !== ' ' && input !== 'd')) return;
    if (row.locked !== undefined) {
      setMessage(row.locked);
      return;
    }
    const target = changes.get(row.id);
    if (input === 'd') {
      if (row.current === 'absent') setMessage('설치하지 않은 hook입니다.');
      else set(row.id, target === 'delete' ? undefined : 'delete');
    } else if (target !== undefined) set(row.id, undefined);
    else if (row.current === 'on') set(row.id, 'off');
    else if (row.noOn !== undefined) setMessage(row.noOn);
    else set(row.id, 'on');
  });

  const focused = rows[cursor];
  const adapter = focused === undefined ? undefined : HOOK_ADAPTERS[focused.agent];
  const code =
    focused?.current !== 'absent' || focused.locked !== undefined || preset === undefined
      ? undefined
      : hookSpecs(preset, state.selection, state.agents, [focused.id]).previews[0]?.code;
  const [start, end] = visibleWindow(rows.length, cursor, 12);
  return (
    <Box flexDirection="column">
      <Text bold>hook 관리</Text>
      {props.presetChanged ? (
        <Text color="yellow">
          처음 설정할 때와 다른 버전의 preset입니다. 이미 설치한 스크립트는 바꾸지 않습니다.
        </Text>
      ) : null}
      {rows.length === 0 ? (
        <Text dimColor>설치했거나 추가할 수 있는 hook이 없습니다.</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {rows.slice(start, end).map((row, offset) => {
            const target = changes.get(row.id);
            return (
              <Text key={row.id}>
                <Pointer active={start + offset === cursor} />[{CURRENT_LABELS[row.current]}]{' '}
                {row.id}{' '}
                <Text dimColor>
                  ({row.agent}
                  {row.event === undefined ? '' : ` · ${row.event}`})
                </Text>
                {target === undefined ? null : (
                  <Text bold color={target === 'on' ? 'green' : 'yellow'}>
                    {' '}
                    → {targetLabel(row, target)}
                  </Text>
                )}
                {row.locked === undefined ? null : (
                  <Text color="yellow"> 변경 불가: {row.locked}</Text>
                )}
              </Text>
            );
          })}
        </Box>
      )}
      {focused === undefined || adapter === undefined ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>등록 위치: {adapter.configFile}</Text>
          <Text dimColor>
            스크립트: {adapter.scriptDir}/{focused.id}.mjs
          </Text>
          <Text dimColor>
            실행 명령: <Text color="cyan">{adapter.command(focused.id)}</Text>
          </Text>
          <Text dimColor>{adapter.notes}</Text>
          {code === undefined ? null : (
            <>
              <Text dimColor>── 스크립트 앞부분 ──</Text>
              {code
                .split('\n')
                .slice(0, 8)
                .map((line, index) => (
                  <Text key={index} dimColor>
                    {line}
                  </Text>
                ))}
            </>
          )}
        </Box>
      )}
      {message === undefined ? null : <Text color="yellow">{message}</Text>}
      <Help>↑↓ 이동 · Space 켜기/끄기 · d 삭제 · Enter 검토 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}
