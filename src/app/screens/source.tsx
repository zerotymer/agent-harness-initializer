import { Box, Text, useInput } from 'ink';
import { useState } from 'react';
import type { RegistryEntry } from '../../collect/preset/schema.js';
import { ErrorLines, Help, Pointer, TextField, moveCursor } from '../ui.js';

const OPTIONS = [
  {
    id: 'bundled',
    label: '기본 preset',
    hint: '이 도구에 들어 있는 구성(개발용, 조사용)에서 고릅니다. 네트워크를 쓰지 않습니다.',
  },
  {
    id: 'builtin',
    label: '내장 기본값',
    hint: 'preset 없이 지시서 구조와 안내 문서만 만듭니다.',
  },
  {
    id: 'local',
    label: '로컬 묶음',
    hint: '이 컴퓨터의 preset 저장소 폴더. 네트워크를 쓰지 않습니다.',
  },
  {
    id: 'git',
    label: 'Git 저장소',
    hint: 'HTTPS URL에서 한 commit만 가져옵니다. 저장소의 코드는 실행하지 않습니다.',
  },
] as const;

type Mode =
  | { readonly kind: 'list' }
  | { readonly kind: 'local' }
  | { readonly kind: 'git-url' }
  | { readonly kind: 'git-ref'; readonly url: string }
  | { readonly kind: 'busy'; readonly message: string };

/** SPEC §3-3: the presets shipped with the tool, the built-in defaults, a settings repository or a local bundle. */
export function SourceScreen(props: {
  readonly onBuiltin: () => void;
  /** These resolve with errors to show, or nothing when the next screen took over. */
  readonly onBundled: () => Promise<readonly string[] | undefined>;
  readonly onLocal: (dir: string) => Promise<readonly string[] | undefined>;
  readonly onGit: (url: string, ref: string | undefined) => Promise<readonly string[] | undefined>;
  readonly onBack: () => void;
}) {
  const [cursor, setCursor] = useState(0);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const [errors, setErrors] = useState<readonly string[]>([]);

  const run = (message: string, task: Promise<readonly string[] | undefined>) => {
    setMode({ kind: 'busy', message });
    setErrors([]);
    void task.then((result) => {
      if (result !== undefined) {
        setErrors(result);
        setMode({ kind: 'list' });
      }
    });
  };

  useInput(
    (input, key) => {
      setCursor((value) => moveCursor(value, OPTIONS.length, input, key));
      if (key.escape) props.onBack();
      if (!key.return) return;
      const option = OPTIONS[cursor]?.id;
      if (option === 'bundled') run('기본 preset을 읽는 중…', props.onBundled());
      else if (option === 'builtin') props.onBuiltin();
      else if (option === 'local') setMode({ kind: 'local' });
      else setMode({ kind: 'git-url' });
    },
    { isActive: mode.kind === 'list' },
  );

  if (mode.kind === 'local') {
    return (
      <TextField
        key="local"
        label="preset 저장소 폴더"
        hint="harness-registry.json이 있는 폴더. 상대 경로는 작업 디렉터리 기준입니다."
        onSubmit={(value) => {
          if (value.trim() === '') setMode({ kind: 'list' });
          else run('저장소를 읽는 중…', props.onLocal(value.trim()));
        }}
        onCancel={() => {
          setMode({ kind: 'list' });
        }}
      />
    );
  }
  if (mode.kind === 'git-url') {
    return (
      <TextField
        key="git-url"
        label="Git 저장소 URL"
        hint="예: https://github.com/team/harness-presets.git (사용자 이름·토큰 불가)"
        onSubmit={(value) => {
          if (value.trim() === '') setMode({ kind: 'list' });
          else setMode({ kind: 'git-ref', url: value.trim() });
        }}
        onCancel={() => {
          setMode({ kind: 'list' });
        }}
      />
    );
  }
  if (mode.kind === 'git-ref') {
    return (
      <TextField
        key="git-ref"
        label="브랜치·태그 (비우면 기본 브랜치)"
        onSubmit={(value) => {
          const ref = value.trim();
          run('저장소를 가져오는 중…', props.onGit(mode.url, ref === '' ? undefined : ref));
        }}
        onCancel={() => {
          setMode({ kind: 'git-url' });
        }}
      />
    );
  }

  return (
    <Box flexDirection="column">
      <Text bold>초기 설정 출처를 선택하세요</Text>
      <Box flexDirection="column" marginTop={1}>
        {OPTIONS.map((option, index) => (
          <Box key={option.id} flexDirection="column">
            <Text>
              <Pointer active={index === cursor} />
              {option.label}
            </Text>
            <Text dimColor> {option.hint}</Text>
          </Box>
        ))}
      </Box>
      {mode.kind === 'busy' ? <Text color="yellow">{mode.message}</Text> : null}
      <ErrorLines errors={errors} />
      <Help>↑↓ 이동 · Enter 선택 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}

/** Presets listed in the repository's catalog. */
export function PresetListScreen(props: {
  readonly entries: readonly RegistryEntry[];
  readonly onPick: (entry: RegistryEntry) => Promise<readonly string[] | undefined>;
  readonly onBack: () => void;
}) {
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<readonly string[]>([]);
  useInput(
    (input, key) => {
      setCursor((value) => moveCursor(value, props.entries.length, input, key));
      if (key.escape) props.onBack();
      const entry = props.entries[cursor];
      if (key.return && entry !== undefined) {
        setBusy(true);
        setErrors([]);
        void props.onPick(entry).then((result) => {
          if (result !== undefined) {
            setErrors(result);
            setBusy(false);
          }
        });
      }
    },
    { isActive: !busy },
  );
  return (
    <Box flexDirection="column">
      <Text bold>preset을 선택하세요</Text>
      <Box flexDirection="column" marginTop={1}>
        {props.entries.map((entry, index) => (
          <Box key={entry.id} flexDirection="column">
            <Text>
              <Pointer active={index === cursor} />
              {entry.name} <Text dimColor>({entry.id})</Text>
            </Text>
            <Text dimColor> {entry.description}</Text>
          </Box>
        ))}
      </Box>
      {busy ? <Text color="yellow">preset을 검사하는 중…</Text> : null}
      <ErrorLines errors={errors} />
      <Help>↑↓ 이동 · Enter 선택 · Esc 뒤로 · q 종료</Help>
    </Box>
  );
}
