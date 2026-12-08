import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { LoadedPreset } from '../../collect/preset/repository.js';
import { AGENTS, type AgentId } from '../../external/agents.js';
import { HOOK_ADAPTERS } from '../../external/hooks.js';
import {
  BUILTIN_BUNDLES,
  PERMISSION_DECISIONS,
  type PermissionDecision,
  type PermissionRule,
  checkRule,
  describeRule,
} from '../../external/permissions.js';
import { displayCommand, skillCommand } from '../../external/skills.js';
import { hookSpecs } from '../../plan/hooks.js';
import {
  type PermissionChoice,
  PermissionPlanError,
  resolvePermissions,
} from '../../plan/permissions.js';
import type { PathSelection } from '../../plan/structure.js';
import { skillRequests } from '../initialize.js';
import { Check, ErrorLines, Help, Pointer, TextField, moveCursor, visibleWindow } from '../ui.js';

const toggle = (list: readonly string[], id: string) =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

/** SPEC §3-4 and §7: skills of the preset; any may be skipped. Shows the exact command. */
export function SkillsScreen(props: {
  readonly preset: LoadedPreset;
  readonly agents: readonly AgentId[];
  readonly initial: readonly string[];
  readonly onNext: (skills: readonly string[]) => void;
  readonly onBack: () => void;
}) {
  const skills = props.preset.manifest.skills;
  const [chosen, setChosen] = useState(props.initial);
  const [cursor, setCursor] = useState(0);
  useInput((input, key) => {
    setCursor((value) => moveCursor(value, skills.length, input, key));
    const skill = skills[cursor];
    if (input === ' ' && skill !== undefined) setChosen((list) => toggle(list, skill.id));
    if (key.escape) props.onBack();
    if (key.return) props.onNext(chosen);
  });
  const focused = skills[cursor];
  const request =
    focused === undefined ? undefined : skillRequests(props.preset, [focused.id], props.agents)[0];
  const command = request === undefined ? undefined : skillCommand(request);
  return (
    <Box flexDirection="column">
      <Text bold>설치할 skills</Text>
      {skills.length === 0 ? (
        <Text dimColor>이 preset에는 skill이 없습니다. Enter로 진행하세요.</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {skills.map((skill, index) => (
            <Text key={skill.id}>
              <Pointer active={index === cursor} />
              <Check checked={chosen.includes(skill.id)} />
              {skill.id} <Text dimColor>{skill.source}</Text>
              {skill.names === undefined ? (
                <Text color="yellow"> (설치 시 skill을 직접 고름)</Text>
              ) : (
                <Text dimColor> [{skill.names.join(', ')}]</Text>
              )}
            </Text>
          ))}
        </Box>
      )}
      {command === undefined ? null : 'error' in command ? (
        <Text color="red">{command.error}</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>실행할 명령 (프로젝트 범위, 적용 단계 마지막에 실행):</Text>
          <Text color="cyan">{displayCommand(command.args)}</Text>
          {command.interactive ? (
            <Text color="yellow">
              skill 이름이 없어 skills CLI가 직접 묻습니다. 그동안 터미널을 넘겨줍니다.
            </Text>
          ) : null}
        </Box>
      )}
      <Help>↑↓ 이동 · Space 선택/건너뛰기 · Enter 다음 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}

/** SPEC §8: hooks of the preset for the selected agents, with what will be registered. */
export function HooksScreen(props: {
  readonly preset: LoadedPreset;
  readonly agents: readonly AgentId[];
  readonly selection: PathSelection;
  readonly initial: readonly string[];
  readonly onNext: (hooks: readonly string[]) => void;
  readonly onBack: () => void;
}) {
  const unsupported = new Map(
    props.preset.unsupported
      .filter((item) => item.kind === 'hook')
      .map((item) => [item.id, item.reason]),
  );
  const rows = props.preset.manifest.hooks.map((hook) => {
    const agent = hook.agent as AgentId;
    const reason =
      unsupported.get(hook.id) ??
      (HOOK_ADAPTERS[agent] === undefined
        ? `${hook.agent}에는 hook 어댑터가 없습니다.`
        : !props.agents.includes(agent)
          ? `${AGENTS[agent].label}을(를) 선택하지 않았습니다.`
          : undefined);
    return { hook, reason };
  });
  const [chosen, setChosen] = useState(
    props.initial.filter((id) =>
      rows.some((row) => row.hook.id === id && row.reason === undefined),
    ),
  );
  const [cursor, setCursor] = useState(0);
  useInput((input, key) => {
    setCursor((value) => moveCursor(value, rows.length, input, key));
    const row = rows[cursor];
    if (input === ' ' && row !== undefined && row.reason === undefined) {
      setChosen((list) => toggle(list, row.hook.id));
    }
    if (key.escape) props.onBack();
    if (key.return) props.onNext(chosen);
  });
  const focused = rows[cursor];
  const preview =
    focused === undefined || focused.reason !== undefined
      ? undefined
      : hookSpecs(props.preset, props.selection, props.agents, [focused.hook.id]).previews[0];
  return (
    <Box flexDirection="column">
      <Text bold>설치할 hooks</Text>
      {rows.length === 0 ? (
        <Text dimColor>이 preset에는 hook이 없습니다. Enter로 진행하세요.</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {rows.map(({ hook, reason }, index) => (
            <Text key={hook.id}>
              <Pointer active={index === cursor} />
              <Check checked={chosen.includes(hook.id)} locked={reason !== undefined} />
              {hook.id}{' '}
              <Text dimColor>
                ({hook.agent} · {hook.event})
              </Text>
              {reason === undefined ? null : <Text color="yellow"> 사용 불가: {reason}</Text>}
            </Text>
          ))}
        </Box>
      )}
      {preview === undefined ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>등록 위치: {preview.configFile}</Text>
          <Text dimColor>스크립트: {preview.script}</Text>
          <Text dimColor>
            실행 명령: <Text color="cyan">{preview.command}</Text>
          </Text>
          <Text dimColor>{preview.notes}</Text>
          <Text dimColor>── 스크립트 앞부분 ──</Text>
          {preview.code
            .split('\n')
            .slice(0, 8)
            .map((line, index) => (
              <Text key={index} dimColor>
                {line}
              </Text>
            ))}
        </Box>
      )}
      <Help>↑↓ 이동 · Space 선택/건너뛰기 · Enter 다음 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}

/** Agents whose permission rules this tool can write (instruction 0013). */
export const PERMISSION_AGENTS: readonly AgentId[] = ['claude', 'codex'];

type PermissionRow =
  | { readonly kind: 'bundle'; readonly id: string; readonly label: string }
  | { readonly kind: 'set'; readonly id: string; readonly label: string }
  | { readonly kind: 'custom'; readonly index: number; readonly rule: PermissionRule }
  | { readonly kind: 'add' };

/** Parses `<allow|ask|deny> <command|read|edit> <...>` typed by the user. */
export function parseRuleInput(text: string): PermissionRule | { error: string } {
  const [decision = '', kind = '', ...rest] = text.trim().split(/\s+/);
  if (!PERMISSION_DECISIONS.includes(decision as PermissionDecision)) {
    return { error: '첫 단어는 allow, ask, deny 중 하나여야 합니다.' };
  }
  const value = rest.join(' ');
  const d = decision as PermissionDecision;
  let rule: PermissionRule;
  if (kind === 'command') rule = { decision: d, command: rest };
  else if (kind === 'read') rule = { decision: d, read: value };
  else if (kind === 'edit') rule = { decision: d, edit: value };
  else return { error: '두 번째 단어는 command, read, edit 중 하나여야 합니다.' };
  const error = checkRule(rule);
  return error === undefined ? rule : { error };
}

/**
 * Instruction 0013: built-in bundles, the preset's sets and the user's own
 * rules, for Claude and Codex. Allow rules are flagged before applying.
 */
export function PermissionsScreen(props: {
  readonly preset: LoadedPreset;
  readonly agents: readonly AgentId[];
  readonly selection: PathSelection;
  readonly initial: PermissionChoice;
  readonly onNext: (choice: PermissionChoice) => void;
  readonly onBack: () => void;
}) {
  const [choice, setChoice] = useState(props.initial);
  const [cursor, setCursor] = useState(0);
  const [adding, setAdding] = useState(false);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const rows: PermissionRow[] = [
    ...BUILTIN_BUNDLES.map((bundle) => ({
      kind: 'bundle' as const,
      id: bundle.id,
      label: bundle.name,
    })),
    ...(props.preset.manifest.permissions ?? []).map((set) => ({
      kind: 'set' as const,
      id: set.id,
      label: set.description ?? set.id,
    })),
    ...choice.custom.map((rule, index) => ({ kind: 'custom' as const, index, rule })),
    { kind: 'add' as const },
  ];

  let resolved: ReturnType<typeof resolvePermissions> = [];
  let resolveErrors: readonly string[] = [];
  try {
    resolved = resolvePermissions(props.preset, choice, props.selection);
  } catch (error) {
    resolveErrors =
      error instanceof PermissionPlanError ? error.errors : [(error as Error).message];
  }
  const allows = resolved.filter((item) => item.rule.decision === 'allow');

  useInput(
    (input, key) => {
      setCursor((value) => moveCursor(value, rows.length, input, key));
      const row = rows[cursor];
      if (key.escape) {
        props.onBack();
        return;
      }
      if (row?.kind === 'add' && (key.return || input === ' ')) {
        setAdding(true);
        return;
      }
      if (input === ' ' && row?.kind === 'bundle') {
        setChoice((value) => ({ ...value, bundles: toggle(value.bundles, row.id) }));
      } else if (input === ' ' && row?.kind === 'set') {
        setChoice((value) => ({ ...value, sets: toggle(value.sets, row.id) }));
      } else if ((input === 'x' || input === ' ') && row?.kind === 'custom') {
        setChoice((value) => ({
          ...value,
          custom: value.custom.filter((_, index) => index !== row.index),
        }));
      } else if (key.return && resolveErrors.length === 0) {
        props.onNext(choice);
      }
    },
    { isActive: !adding },
  );

  if (adding) {
    return (
      <Box flexDirection="column">
        <TextField
          label="규칙"
          hint="형식: <allow|ask|deny> <command|read|edit> <값>  예) deny edit secrets/**  ·  allow command npm run lint"
          onSubmit={(value) => {
            setAdding(false);
            if (value.trim() === '') return;
            const parsed = parseRuleInput(value);
            if ('error' in parsed) {
              setErrors([parsed.error]);
              return;
            }
            setErrors([]);
            setChoice((current) => ({ ...current, custom: [...current.custom, parsed] }));
          }}
          onCancel={() => {
            setAdding(false);
          }}
        />
      </Box>
    );
  }

  const [start, end] = visibleWindow(rows.length, cursor, 14);
  const targets = props.agents.filter((agent) => PERMISSION_AGENTS.includes(agent));
  return (
    <Box flexDirection="column">
      <Text bold>권한 규칙</Text>
      <Text dimColor>
        적용 대상: {targets.map((agent) => AGENTS[agent].label).join(', ')} (공유 설정 파일). 기본
        목록은 임시이며 이후 갱신됩니다.
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {rows.slice(start, end).map((row, offset) => {
          const index = start + offset;
          const active = index === cursor;
          if (row.kind === 'add') {
            return (
              <Text key="add">
                <Pointer active={active} />+ 규칙 추가
              </Text>
            );
          }
          if (row.kind === 'custom') {
            return (
              <Text key={`custom-${String(row.index)}`}>
                <Pointer active={active} />
                <Check checked />
                직접 추가: {describeRule(row.rule)}
              </Text>
            );
          }
          const checked =
            row.kind === 'bundle' ? choice.bundles.includes(row.id) : choice.sets.includes(row.id);
          return (
            <Text key={`${row.kind}-${row.id}`}>
              <Pointer active={active} />
              <Check checked={checked} />
              {row.kind === 'bundle' ? '내장' : 'preset'} {row.id}{' '}
              <Text dimColor>— {row.label}</Text>
            </Text>
          );
        })}
      </Box>
      <Text dimColor>선택된 규칙 {String(resolved.length)}개</Text>
      {allows.length > 0 ? (
        <Box flexDirection="column">
          <Text color="yellow">
            주의: allow 규칙 {String(allows.length)}개는 agent가 확인 없이 실행·접근하게 합니다.
          </Text>
          {allows.slice(0, 6).map((item, index) => (
            <Text key={index} color="yellow">
              {'  '}
              {describeRule(item.rule)} <Text dimColor>({item.source})</Text>
            </Text>
          ))}
        </Box>
      ) : null}
      <ErrorLines errors={[...resolveErrors, ...errors]} />
      <Help>↑↓ 이동 · Space 선택 · x 직접 추가한 규칙 삭제 · Enter 다음 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}
