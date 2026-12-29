import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { ManagedSkill, SkillPart, SkillState } from '../../collect/skill-state.js';
import { displayCommand, skillCommand, skillRemoveCommand } from '../../external/skills.js';
import { type SkillTarget, isInstalled } from '../../plan/skill-changes.js';
import { Help, Pointer, moveCursor, visibleWindow } from '../ui.js';

const PART_LABELS: Record<SkillPart['status'], string> = {
  ok: '설치됨',
  modified: '설치 후 수정됨',
  missing: '없음',
  foreign: '다른 출처의 같은 이름',
};

function currentLabel(skill: ManagedSkill): string {
  if (!skill.listed) return '설치 안 됨';
  if (skill.names === undefined) return '확인 불가';
  return isInstalled(skill) ? '설치됨' : '일부 없음';
}

/** Choose what to install or remove. Nothing is changed here (instruction 0020). */
export function SkillManageScreen(props: {
  readonly state: SkillState;
  readonly presetLoaded: boolean;
  readonly initial: ReadonlyMap<string, SkillTarget>;
  readonly onNext: (targets: ReadonlyMap<string, SkillTarget>) => void;
  readonly onBack: () => void;
}) {
  const rows = props.state.skills;
  const [targets, setTargets] = useState(props.initial);
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState<string | undefined>();

  const choose = (skill: ManagedSkill, target: SkillTarget, refused: string | undefined) => {
    const next = new Map(targets);
    if (targets.get(skill.id) === target) next.delete(skill.id);
    else if (refused !== undefined) {
      setMessage(refused);
      return;
    } else next.set(skill.id, target);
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
      if (targets.size === 0) setMessage('바꾼 항목이 없습니다.');
      else props.onNext(targets);
      return;
    }
    const skill = rows[cursor];
    if (skill === undefined) return;
    if (input === ' ') {
      const installed = skill.listed && (skill.names === undefined || isInstalled(skill));
      choose(
        skill,
        'install',
        installed ? '이미 설치되어 있습니다. 제거하려면 d를 누르세요.' : skill.noInstall,
      );
    }
    if (input === 'd') {
      choose(skill, 'remove', skill.listed ? skill.noRemove : '설치하지 않은 skill입니다.');
    }
  });

  const focused = rows[cursor];
  const target = focused === undefined ? undefined : targets.get(focused.id);
  const [start, end] = visibleWindow(rows.length, cursor, 12);
  return (
    <Box flexDirection="column">
      <Text bold>skill 관리</Text>
      {props.presetLoaded ? null : (
        <Text dimColor>preset을 불러오지 않아 새로 추가할 수 있는 skill은 표시하지 않습니다.</Text>
      )}
      {rows.length === 0 ? (
        <Text dimColor>설치했거나 추가할 수 있는 skill이 없습니다.</Text>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {rows.slice(start, end).map((skill, offset) => {
            const chosen = targets.get(skill.id);
            return (
              <Text key={skill.id}>
                <Pointer active={start + offset === cursor} />[{currentLabel(skill)}] {skill.id}{' '}
                <Text dimColor>{skill.source}</Text>
                {chosen === undefined ? null : (
                  <Text bold color={chosen === 'install' ? 'green' : 'yellow'}>
                    {' '}
                    → {chosen === 'remove' ? '제거' : skill.listed ? '다시 설치' : '추가'}
                  </Text>
                )}
              </Text>
            );
          })}
        </Box>
      )}
      {focused === undefined ? null : (
        <Details skill={focused} state={props.state} target={target} />
      )}
      {message === undefined ? null : <Text color="yellow">{message}</Text>}
      <Help>↑↓ 이동 · Space 추가 · d 제거 · Enter 검토 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}

function Details(props: {
  readonly skill: ManagedSkill;
  readonly state: SkillState;
  readonly target: SkillTarget | undefined;
}) {
  const { skill, target } = props;
  const remove = target === 'remove' || (target === undefined && isInstalled(skill));
  const request = {
    id: skill.id,
    source: skill.source,
    ...(skill.names === undefined ? {} : { names: skill.names }),
    agents: props.state.agents,
    scope: 'project' as const,
  };
  const command = remove ? skillRemoveCommand(request) : skillCommand(request);
  const refused = remove ? skill.noRemove : skill.noInstall;
  return (
    <Box flexDirection="column" marginTop={1}>
      {skill.parts.map((part) => (
        <Text key={part.name} dimColor>
          - {part.name}: {PART_LABELS[part.status]}
        </Text>
      ))}
      {refused === undefined ? null : <Text color="yellow">{refused}</Text>}
      {refused !== undefined || 'error' in command ? null : (
        <>
          <Text dimColor>
            {remove ? '제거' : '설치'} 명령:{' '}
            <Text color="cyan">{displayCommand(command.args)}</Text>
          </Text>
          <Text dimColor>
            {remove
              ? '모든 agent에서 함께 제거됩니다. agent별 제거는 지원하지 않습니다.'
              : command.interactive
                ? 'skill 이름이 없어 skills CLI가 직접 묻습니다. 그동안 터미널을 넘겨줍니다.'
                : '이 설정의 모든 agent에 설치합니다. 네트워크가 필요할 수 있습니다.'}
          </Text>
        </>
      )}
    </Box>
  );
}
