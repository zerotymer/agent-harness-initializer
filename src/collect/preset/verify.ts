import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isNotFound } from '../../plan/paths.js';

export type FileCheck = 'ok' | 'modified' | 'missing';

export interface LockVerification {
  readonly files: readonly {
    readonly id: string;
    readonly path: string;
    readonly status: FileCheck;
  }[];
}

interface LockFile {
  readonly files?: readonly { id?: unknown; destination?: unknown; sha256?: unknown }[];
}

/**
 * Compares installed preset files with the hashes in `harness.lock.json`.
 * Read-only: a difference is reported as a conflict, never repaired
 * (BUNDLE_SPEC §7).
 */
export async function verifyLock(root: string, lockText: string): Promise<LockVerification> {
  const lock = JSON.parse(lockText) as LockFile;
  const files = [];
  for (const entry of lock.files ?? []) {
    if (typeof entry.destination !== 'string' || typeof entry.sha256 !== 'string') continue;
    const id = typeof entry.id === 'string' ? entry.id : entry.destination;
    let status: FileCheck;
    try {
      const data = await readFile(join(root, entry.destination));
      status = createHash('sha256').update(data).digest('hex') === entry.sha256 ? 'ok' : 'modified';
    } catch (error) {
      if (!isNotFound(error)) throw error;
      status = 'missing';
    }
    files.push({ id, path: entry.destination, status });
  }
  return { files };
}
