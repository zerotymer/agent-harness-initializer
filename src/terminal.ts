import { RUN_COMMAND } from './version.js';

export interface TtyLike {
  readonly isTTY?: boolean;
}

export type InteractiveCheck =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

/**
 * The TUI needs a terminal on both ends. Without one it must not change any
 * file, so the caller prints the message and exits instead of rendering.
 */
export function checkInteractive(stdin: TtyLike, stdout: TtyLike): InteractiveCheck {
  if (stdin.isTTY === true && stdout.isTTY === true) {
    return { ok: true };
  }
  return {
    ok: false,
    message:
      'agent-harness-initializer는 대화형 터미널(TTY)에서만 실행됩니다.\n' +
      '입력이나 출력이 파이프·파일로 연결되어 있어 아무것도 변경하지 않고 종료합니다.\n' +
      `터미널에서 직접 아래 명령을 실행하세요.\n${RUN_COMMAND}\n`,
  };
}
