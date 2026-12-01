import { describe, expect, it } from 'vitest';
import { blockMarkers, findBlock, upsertBlock } from '../src/plan/managed-block.js';

const hash = blockMarkers('hash');
const md = blockMarkers('markdown', 'common');

describe('blockMarkers', () => {
  it('uses the SPEC §4 markers for .gitignore', () => {
    expect(hash).toEqual({
      begin: '# BEGIN agent-harness-initializer',
      end: '# END agent-harness-initializer',
    });
  });

  it('adds the block id to markdown markers', () => {
    expect(md.begin).toBe('<!-- BEGIN agent-harness-initializer:common -->');
  });

  it('rejects malformed block ids', () => {
    expect(() => blockMarkers('markdown', 'Bad Id')).toThrow();
  });
});

describe('upsertBlock', () => {
  it('creates a file that holds only the block', () => {
    expect(upsertBlock(undefined, hash, '/.output/\n')).toEqual({
      action: 'create',
      text: '# BEGIN agent-harness-initializer\n/.output/\n# END agent-harness-initializer\n',
    });
  });

  it('appends after a last line without newline, separated by a blank line', () => {
    const result = upsertBlock('node_modules', hash, '/.output/');
    expect(result).toEqual({
      action: 'append',
      text: 'node_modules\n\n# BEGIN agent-harness-initializer\n/.output/\n# END agent-harness-initializer\n',
    });
  });

  it('appends to an empty file without leading blank lines', () => {
    const result = upsertBlock('', hash, 'a');
    expect(result.action).toBe('append');
    expect(result.action !== 'invalid' && result.text.startsWith('# BEGIN')).toBe(true);
  });

  it('keeps CRLF line endings and a BOM', () => {
    const result = upsertBlock('\uFEFF# Title\r\n', md, 'line 1\nline 2');
    expect(result).toEqual({
      action: 'append',
      text:
        '\uFEFF# Title\r\n\r\n<!-- BEGIN agent-harness-initializer:common -->\r\nline 1\r\nline 2\r\n' +
        '<!-- END agent-harness-initializer:common -->\r\n',
    });
  });

  it('replaces only the block and keeps everything outside byte for byte', () => {
    const before =
      'head  \n\n# BEGIN agent-harness-initializer\nold\n# END agent-harness-initializer\ntail';
    const result = upsertBlock(before, hash, 'new\nrules');
    expect(result).toEqual({
      action: 'update',
      text: 'head  \n\n# BEGIN agent-harness-initializer\nnew\nrules\n# END agent-harness-initializer\ntail',
    });
  });

  it('reports unchanged when the block already matches', () => {
    const text = 'x\n# BEGIN agent-harness-initializer\na\n# END agent-harness-initializer\n';
    expect(upsertBlock(text, hash, 'a\n')).toEqual({ action: 'unchanged', text });
  });

  it('treats blocks with other ids as separate', () => {
    const first = upsertBlock(undefined, blockMarkers('markdown', 'common'), 'shared');
    if (first.action === 'invalid') throw new Error('unexpected');
    const second = upsertBlock(first.text, blockMarkers('markdown', 'codex'), 'codex only');
    expect(second.action).toBe('append');
  });
});

describe('findBlock', () => {
  it.each([
    [
      'duplicate begin',
      '# BEGIN agent-harness-initializer\n# BEGIN agent-harness-initializer\n# END agent-harness-initializer\n',
    ],
    ['missing end', '# BEGIN agent-harness-initializer\nrules\n'],
    ['end before begin', '# END agent-harness-initializer\n# BEGIN agent-harness-initializer\n'],
    [
      'nested block',
      '# BEGIN agent-harness-initializer\n# BEGIN agent-harness-initializer:other\n# END agent-harness-initializer\n',
    ],
  ])('reports %s as invalid', (_name, text) => {
    expect(findBlock(text, hash).status).toBe('invalid');
    expect(upsertBlock(text, hash, 'x').action).toBe('invalid');
  });

  it('finds markers with surrounding whitespace', () => {
    const location = findBlock(
      '  # BEGIN agent-harness-initializer  \nx\n# END agent-harness-initializer',
      hash,
    );
    expect(location).toMatchObject({ status: 'present', inner: 'x' });
  });
});
