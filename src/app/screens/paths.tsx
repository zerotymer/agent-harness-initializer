import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import { AGENT_ONLY_STEPS, STEP_LABELS } from '../../collect/agent-selection.js';
import { DEFAULT_PATHS, type PathSelection, validateSelection } from '../../plan/structure.js';
import { Check, ErrorLines, Help, Pointer, TextField, moveCursor } from '../ui.js';

type PathKey = keyof PathSelection;
const PATH_ROWS: readonly { key: PathKey; label: string; required: boolean }[] = [
  { key: 'instructions', label: '지시서', required: true },
  { key: 'references', label: '참고 문서', required: false },
  { key: 'output', label: '산출물', required: false },
  { key: 'scripts', label: '스크립트', required: false },
];

/**
 * SPEC §3-3 and §4: the four paths (instructions required, the rest may be
 * turned off) and the DB. Without agents only paths can be chosen; the
 * locked steps are listed with the reason.
 */
export function PathsScreen(props: {
  readonly initial: PathSelection;
  readonly database: boolean;
  /** Set in the paths-only flow. */
  readonly lockedReason?: string;
  readonly onNext: (selection: PathSelection, database: boolean) => void;
  readonly onBack: () => void;
}) {
  const [values, setValues] = useState<Record<PathKey, string>>({
    instructions: props.initial.instructions,
    references: props.initial.references ?? DEFAULT_PATHS.references,
    output: props.initial.output ?? DEFAULT_PATHS.output,
    scripts: props.initial.scripts ?? DEFAULT_PATHS.scripts,
  });
  const [enabled, setEnabled] = useState<Record<PathKey, boolean>>({
    instructions: true,
    references: props.initial.references !== undefined,
    output: props.initial.output !== undefined,
    scripts: props.initial.scripts !== undefined,
  });
  const locked = props.lockedReason !== undefined;
  const [database, setDatabase] = useState(!locked && props.database);
  const [cursor, setCursor] = useState(0);
  const [editing, setEditing] = useState<PathKey | undefined>();
  const [errors, setErrors] = useState<readonly string[]>([]);
  const rowCount = PATH_ROWS.length + 2;

  const selection = (): PathSelection => ({
    instructions: values.instructions,
    references: enabled.references ? values.references : undefined,
    output: enabled.output ? values.output : undefined,
    scripts: enabled.scripts ? values.scripts : undefined,
  });

  useInput(
    (input, key) => {
      setCursor((value) => moveCursor(value, rowCount, input, key));
      if (key.escape) {
        props.onBack();
        return;
      }
      const row = PATH_ROWS[cursor];
      if (row !== undefined) {
        if (key.return) setEditing(row.key);
        if (input === ' ' && !row.required) {
          setEnabled((current) => ({ ...current, [row.key]: !current[row.key] }));
        }
        return;
      }
      if (cursor === PATH_ROWS.length) {
        if ((input === ' ' || key.return) && !locked) setDatabase((value) => !value);
        return;
      }
      if (key.return) {
        const checked = validateSelection(selection());
        if (!checked.ok) {
          setErrors(checked.errors);
          return;
        }
        props.onNext(checked.selection, database);
      }
    },
    { isActive: editing === undefined },
  );

  if (editing !== undefined) {
    const row = PATH_ROWS.find((item) => item.key === editing);
    return (
      <TextField
        key={editing}
        label={`${row?.label ?? editing} 경로`}
        initial={values[editing]}
        hint="프로젝트 루트 기준 상대 경로. 공백·한글을 쓸 수 있습니다."
        onSubmit={(value) => {
          setValues((current) => ({ ...current, [editing]: value.trim() }));
          setEnabled((current) => ({ ...current, [editing]: true }));
          setErrors([]);
          setEditing(undefined);
        }}
        onCancel={() => {
          setEditing(undefined);
        }}
      />
    );
  }

  return (
    <Box flexDirection="column">
      <Text bold>생성할 경로와 DB</Text>
      <Box flexDirection="column" marginTop={1}>
        {PATH_ROWS.map((row, index) => (
          <Text key={row.key}>
            <Pointer active={index === cursor} />
            <Check checked={enabled[row.key]} locked={row.required} />
            {row.label.padEnd(6)}{' '}
            {enabled[row.key] ? (
              <Text color="cyan">{values[row.key]}/</Text>
            ) : (
              <Text dimColor>만들지 않음</Text>
            )}
            {row.required ? <Text dimColor> (필수)</Text> : null}
          </Text>
        ))}
        <Text>
          <Pointer active={cursor === PATH_ROWS.length} />
          <Check checked={database} locked={locked} />
          DB{'     '}
          {locked ? (
            <Text dimColor>잠김 — agent가 필요합니다</Text>
          ) : database ? (
            <Text color="cyan">{values.instructions}/agents.db</Text>
          ) : (
            <Text dimColor>만들지 않음</Text>
          )}
        </Text>
        <Text>
          <Pointer active={cursor === PATH_ROWS.length + 1} />
          <Text bold>다음 →</Text>
        </Text>
      </Box>
      {enabled.references ? (
        <Text dimColor>
          참고 문서는 폴더만 만듭니다. 문서는 도구가 내려받지 않으며 직접 배치합니다.
        </Text>
      ) : null}
      {locked ? (
        <Box flexDirection="column" marginTop={1}>
          <Text color="yellow">{props.lockedReason}</Text>
          {AGENT_ONLY_STEPS.map((step) => (
            <Text key={step} dimColor>
              - 잠김: {STEP_LABELS[step]}
            </Text>
          ))}
        </Box>
      ) : null}
      <ErrorLines errors={errors} />
      <Help>↑↓ 이동 · Enter 경로 수정 · Space 켜기/끄기 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}
