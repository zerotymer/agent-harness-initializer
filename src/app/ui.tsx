import { Box, Text, useInput } from 'ink';
import { type ReactNode, createContext, useContext, useEffect, useState } from 'react';

/**
 * Counts open text fields, so global keys such as `q` are typed instead of
 * quitting while one is open.
 */
export const EditingContext = createContext<(change: (count: number) => number) => void>(() => {
  // No provider: nothing to tell.
});

/** Shared header (SPEC §3): working directory and settings source on every screen. */
export function Header(props: {
  readonly cwd: string;
  readonly source: string;
  readonly step?: string;
}) {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold>
        agent-harness-initializer{props.step === undefined ? '' : ` · ${props.step}`}
      </Text>
      <Text>
        <Text dimColor>작업 디렉터리 </Text>
        {props.cwd}
      </Text>
      <Text>
        <Text dimColor>설정 출처 </Text>
        {props.source}
      </Text>
    </Box>
  );
}

/** Key help at the bottom of a screen. */
export function Help(props: { readonly children: ReactNode }) {
  return (
    <Box marginTop={1}>
      <Text dimColor>{props.children}</Text>
    </Box>
  );
}

export function ErrorLines(props: { readonly errors: readonly string[] }) {
  if (props.errors.length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      {props.errors.map((error, index) => (
        <Text key={index} color="red">
          {error}
        </Text>
      ))}
    </Box>
  );
}

/** Moves a list cursor with ↑↓ (or k/j), wrapping around. */
export function moveCursor(
  cursor: number,
  length: number,
  input: string,
  key: { upArrow: boolean; downArrow: boolean },
): number {
  if (length === 0) return 0;
  if (key.upArrow || input === 'k') return (cursor - 1 + length) % length;
  if (key.downArrow || input === 'j') return (cursor + 1) % length;
  return cursor;
}

/** The slice of a long list shown around the cursor. */
export function visibleWindow(length: number, cursor: number, size: number): [number, number] {
  if (length <= size) return [0, length];
  const start = Math.min(Math.max(0, cursor - Math.floor(size / 2)), length - size);
  return [start, start + size];
}

export function Pointer(props: { readonly active: boolean }) {
  return <Text color="cyan">{props.active ? '›' : ' '} </Text>;
}

export function Check(props: { readonly checked: boolean; readonly locked?: boolean }) {
  if (props.locked === true) return <Text dimColor>[-] </Text>;
  return <Text>{props.checked ? '[x] ' : '[ ] '}</Text>;
}

/**
 * A one-line text input. Enter submits, Esc cancels. Typed text (also
 * Korean from an IME and pasted text) is appended as it arrives.
 */
export function TextField(props: {
  readonly label: string;
  readonly initial?: string;
  readonly hint?: string;
  readonly onSubmit: (value: string) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState(props.initial ?? '');
  const setEditing = useContext(EditingContext);
  useEffect(() => {
    setEditing((count) => count + 1);
    return () => {
      setEditing((count) => count - 1);
    };
  }, [setEditing]);
  useInput((input, key) => {
    if (key.return) {
      props.onSubmit(value);
      return;
    }
    if (key.escape) {
      props.onCancel();
      return;
    }
    if (key.backspace || key.delete) {
      setValue((current) => Array.from(current).slice(0, -1).join(''));
      return;
    }
    if (key.ctrl && input === 'u') {
      setValue('');
      return;
    }
    if (key.ctrl || key.meta || key.upArrow || key.downArrow || key.tab) return;
    if (input !== '') setValue((current) => current + input.replace(/[\r\n]/g, ''));
  });
  return (
    <Box flexDirection="column">
      <Text>
        {props.label}: <Text color="cyan">{value}</Text>
        <Text inverse> </Text>
      </Text>
      {props.hint === undefined ? null : <Text dimColor>{props.hint}</Text>}
      <Text dimColor>Enter 확인 · Esc 취소 · Ctrl+U 지우기</Text>
    </Box>
  );
}
