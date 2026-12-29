import { AGENTS, type AgentId } from '../external/agents.js';
import type { JsonObject } from '../external/hooks.js';
import { blockMarkers, findBlock, normalizeContent } from './managed-block.js';
import { type ChangeSpec, readTarget, sha256 } from './plan.js';

/**
 * Shared by the later changes of an initialized project (instructions 0019
 * and 0020): editing lines inside the tool's guidance blocks and keeping
 * `harness.json` and its lock in step.
 */

export const entries = (value: unknown): JsonObject[] =>
  Array.isArray(value)
    ? (value as unknown[]).filter(
        (entry): entry is JsonObject => typeof entry === 'object' && entry !== null,
      )
    : [];

export const merged = (before: JsonObject, after: JsonObject) => ({
  ok: true as const,
  value: after,
  changed: JSON.stringify(before) !== JSON.stringify(after),
});

export type BlockEdit = Extract<ChangeSpec, { kind: 'managed-block' }> & {
  /** Hash of the block as it is now. */
  readonly previous: string;
};

/** The lock's `blocks` after these edits. */
export const rehashedBlocks = (lock: JsonObject, edits: readonly BlockEdit[]): JsonObject[] =>
  entries(lock.blocks).map((entry) => {
    const edit = edits.find((block) => block.path === entry.path && block.blockId === entry.block);
    // A block the user had edited keeps its old hash and stays reported as modified.
    return edit === undefined || entry.sha256 !== edit.previous
      ? entry
      : { ...entry, sha256: sha256(normalizeContent(edit.content)) };
  });

/** Rewrites lines of the tool's guidance blocks; missing or damaged blocks stay. */
export async function guidanceEdits(
  root: string,
  agents: readonly AgentId[],
  change: {
    readonly common: (text: string) => string;
    readonly agent: (text: string, agent: AgentId) => string;
  },
): Promise<BlockEdit[]> {
  const edits: BlockEdit[] = [];
  const edit = async (
    file: string,
    blockId: string,
    id: string,
    rewrite: (text: string) => string,
  ) => {
    const target = await readTarget(root, file);
    if (target.kind !== 'file' || target.text === undefined) return;
    const block = findBlock(target.text, blockMarkers('markdown', blockId));
    if (block.status !== 'present') return;
    const content = rewrite(block.inner);
    if (content === block.inner) return;
    const previous = sha256(block.inner);
    edits.push({
      kind: 'managed-block',
      id,
      path: file,
      syntax: 'markdown',
      blockId,
      content,
      previous,
    });
  };
  for (const file of new Set(agents.map((agent) => AGENTS[agent].guidanceFile))) {
    await edit(file, 'guidance', `guidance-${file}`, change.common);
  }
  for (const agent of agents) {
    await edit(AGENTS[agent].guidanceFile, `agent-${agent}`, `guidance-agent-${agent}`, (text) =>
      change.agent(text, agent),
    );
  }
  return edits;
}
