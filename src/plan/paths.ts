import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

export type PathCheck =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

// Characters that are invalid on Windows or special in .gitignore patterns.
// Rejecting them at input keeps generated ignore rules literal (SPEC §4).
const FORBIDDEN_CHARS = /[<>:"|?*\\[\]]|\p{Cc}/u;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

function fail(reason: string): PathCheck {
  return { ok: false, reason };
}

/**
 * Validates a user- or preset-supplied project path and returns it in
 * normalized form: relative, `/`-separated, no trailing slash.
 */
export function normalizeRelativePath(input: string): PathCheck {
  if (input.trim() === '') return fail('경로가 비어 있습니다.');
  if (input.startsWith('/') || /^[a-zA-Z]:/.test(input)) {
    return fail('프로젝트 기준 상대 경로만 사용할 수 있습니다.');
  }
  const trimmed = input.endsWith('/') ? input.slice(0, -1) : input;
  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '') return fail('경로에 빈 구간(//)이 있습니다.');
    if (segment === '.' || segment === '..') {
      return fail('경로에 . 또는 .. 구간을 쓸 수 없습니다.');
    }
    if (FORBIDDEN_CHARS.test(segment)) {
      return fail(
        `사용할 수 없는 문자가 있습니다: ${segment} (\\ < > : " | ? * [ ] 와 제어 문자 금지)`,
      );
    }
    if (/[ .]$/.test(segment)) return fail(`이름은 공백이나 마침표로 끝날 수 없습니다: ${segment}`);
    if (WINDOWS_RESERVED.test(segment))
      return fail(`Windows 예약 이름은 쓸 수 없습니다: ${segment}`);
  }
  if (segments[0]?.toLowerCase() === '.git') return fail('.git 아래에는 쓸 수 없습니다.');
  return { ok: true, path: segments.join('/') };
}

export interface PathOverlap {
  readonly a: string;
  readonly b: string;
  readonly kind: 'same' | 'nested';
}

/**
 * Finds selected top-level paths that are identical or nested in each other.
 * Comparison ignores case because Windows and macOS file systems usually do.
 * Inputs must already be normalized.
 */
export function findPathOverlaps(paths: readonly string[]): PathOverlap[] {
  const overlaps: PathOverlap[] = [];
  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      const a = paths[i];
      const b = paths[j];
      if (a === undefined || b === undefined) continue;
      const la = a.toLowerCase();
      const lb = b.toLowerCase();
      if (la === lb) overlaps.push({ a, b, kind: 'same' });
      else if (lb.startsWith(`${la}/`) || la.startsWith(`${lb}/`))
        overlaps.push({ a, b, kind: 'nested' });
    }
  }
  return overlaps;
}

/**
 * Rejects a path if any existing component below the project root is a
 * symbolic link, so writes cannot escape the project through a link. The root
 * itself may be a link (for example /tmp on macOS).
 */
export async function checkNoSymlinks(root: string, relativePath: string): Promise<PathCheck> {
  let current = root;
  for (const segment of relativePath.split('/')) {
    current = join(current, segment);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink()) {
        return fail(`심볼릭 링크를 거치는 경로에는 쓸 수 없습니다: ${relativePath}`);
      }
    } catch (error) {
      if (isNotFound(error)) break;
      throw error;
    }
  }
  return { ok: true, path: relativePath };
}

export function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
