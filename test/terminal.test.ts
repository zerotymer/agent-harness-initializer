import { describe, expect, it } from 'vitest';
import { checkInteractive } from '../src/terminal.js';

describe('checkInteractive', () => {
  it('accepts a TTY on both stdin and stdout', () => {
    expect(checkInteractive({ isTTY: true }, { isTTY: true })).toEqual({ ok: true });
  });

  it.each([
    [{ isTTY: false }, { isTTY: true }],
    [{ isTTY: true }, {}],
    [{}, {}],
  ])('rejects when either side is not a TTY (%o, %o)', (stdin, stdout) => {
    const result = checkInteractive(stdin, stdout);
    expect(result.ok).toBe(false);
  });
});
