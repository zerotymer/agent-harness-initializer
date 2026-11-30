import { render } from 'ink-testing-library';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app/App.js';

describe('App', () => {
  it('shows the working directory and the exit keys', () => {
    const { lastFrame, unmount } = render(<App cwd="/tmp/project dir" />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('/tmp/project dir');
    expect(frame).toContain('Esc 또는 q');
    unmount();
  });
});
