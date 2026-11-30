import { Box, Text, useApp, useInput } from 'ink';

export interface AppProps {
  readonly cwd: string;
}

export function App({ cwd }: AppProps) {
  const { exit } = useApp();

  useInput((input, key) => {
    if (key.escape || input === 'q') {
      exit();
    }
  });

  return (
    <Box flexDirection="column">
      <Text bold>agent-harness-initializer</Text>
      <Text>작업 디렉터리: {cwd}</Text>
      <Text dimColor>초기 설정 흐름은 아직 구현되지 않았습니다.</Text>
      <Text dimColor>Esc 또는 q: 종료</Text>
    </Box>
  );
}
