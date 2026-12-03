/**
 * Tool-owned blocks inside user files (`.gitignore`, `CLAUDE.md`, ...).
 * Everything outside a block is kept byte for byte; inside it the tool
 * rewrites freely. Pure string functions: no file access.
 */

export const MARKER_NAME = 'agent-harness-initializer';

export type BlockSyntax = 'markdown' | 'hash';

export interface BlockMarkers {
  readonly begin: string;
  readonly end: string;
}

const BLOCK_ID = /^[a-z0-9][a-z0-9-]*$/;

/**
 * `hash` is for `.gitignore`-style files, `markdown` for guidance documents.
 * Without a block ID the hash markers are exactly the ones in SPEC §4.
 */
export function blockMarkers(syntax: BlockSyntax, blockId?: string): BlockMarkers {
  if (blockId !== undefined && !BLOCK_ID.test(blockId)) {
    throw new Error(`invalid block id: ${blockId}`);
  }
  const name = blockId === undefined ? MARKER_NAME : `${MARKER_NAME}:${blockId}`;
  return syntax === 'markdown'
    ? { begin: `<!-- BEGIN ${name} -->`, end: `<!-- END ${name} -->` }
    : { begin: `# BEGIN ${name}`, end: `# END ${name}` };
}

const ANY_MARKER = new RegExp(
  `^(?:<!--\\s*|#\\s*)(?:BEGIN|END) ${MARKER_NAME}(?::[a-z0-9-]+)?(?:\\s*-->)?$`,
);

export type BlockLocation =
  | { readonly status: 'absent' }
  | {
      readonly status: 'present';
      readonly beginLine: number;
      readonly endLine: number;
      readonly inner: string;
    }
  | { readonly status: 'invalid'; readonly reason: string };

/** Splits text into lines that keep their own terminators. */
function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/(?<=\n)/);
}

function bare(line: string): string {
  return line.replace(/\r?\n$/, '').trim();
}

/** Block content as compared and hashed: LF line ends, no trailing newlines. */
export function normalizeContent(content: string): string {
  return content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

export function detectEol(text: string): '\n' | '\r\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function findBlock(text: string, markers: BlockMarkers): BlockLocation {
  const lines = splitLines(text);
  const begins: number[] = [];
  const ends: number[] = [];
  lines.forEach((line, index) => {
    const value = bare(line);
    if (value === markers.begin) begins.push(index);
    else if (value === markers.end) ends.push(index);
  });

  const [begin] = begins;
  const [end] = ends;
  if (begin === undefined && end === undefined) return { status: 'absent' };
  if (begins.length !== 1 || ends.length !== 1 || begin === undefined || end === undefined) {
    return { status: 'invalid', reason: '관리 블록 표식이 중복되었거나 짝이 맞지 않습니다.' };
  }
  if (begin > end) {
    return { status: 'invalid', reason: '관리 블록의 끝 표식이 시작 표식보다 앞에 있습니다.' };
  }
  const innerLines = lines.slice(begin + 1, end);
  if (innerLines.some((line) => ANY_MARKER.test(bare(line)))) {
    return { status: 'invalid', reason: '관리 블록 안에 다른 관리 블록 표식이 있습니다.' };
  }
  return {
    status: 'present',
    beginLine: begin,
    endLine: end,
    inner: normalizeContent(innerLines.join('')),
  };
}

function renderBlock(markers: BlockMarkers, content: string, eol: string): string {
  const body = normalizeContent(content);
  const lines = body === '' ? [] : body.split('\n');
  return [markers.begin, ...lines, markers.end].join(eol);
}

export type UpsertResult =
  | { readonly action: 'create' | 'append' | 'update'; readonly text: string }
  | { readonly action: 'unchanged'; readonly text: string }
  | { readonly action: 'invalid'; readonly reason: string };

/**
 * Inserts or replaces the block. `text` is undefined when the file does not
 * exist yet. The file's existing line ending is used for inserted lines.
 */
export function upsertBlock(
  text: string | undefined,
  markers: BlockMarkers,
  content: string,
): UpsertResult {
  if (text === undefined) {
    return { action: 'create', text: `${renderBlock(markers, content, '\n')}\n` };
  }
  const eol = detectEol(text);
  const location = findBlock(text, markers);

  if (location.status === 'invalid') return { action: 'invalid', reason: location.reason };

  if (location.status === 'absent') {
    let prefix = text;
    if (prefix !== '') {
      // Keep the rules from running into the last line, then leave a blank line.
      if (!prefix.endsWith('\n')) prefix += eol;
      prefix += eol;
    }
    return { action: 'append', text: `${prefix}${renderBlock(markers, content, eol)}${eol}` };
  }

  if (location.inner === normalizeContent(content)) return { action: 'unchanged', text };

  const lines = splitLines(text);
  const endLine = lines[location.endLine] ?? '';
  const terminator = /\r?\n$/.exec(endLine)?.[0] ?? '';
  const before = lines.slice(0, location.beginLine).join('');
  const after = lines.slice(location.endLine + 1).join('');
  return {
    action: 'update',
    text: `${before}${renderBlock(markers, content, eol)}${terminator}${after}`,
  };
}
