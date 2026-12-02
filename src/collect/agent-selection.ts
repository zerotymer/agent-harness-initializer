import { AGENTS, type AgentId, type Detection, STATUS_LABELS } from '../external/agents.js';

/** Steps that need at least one installed agent (SPEC §3 "agent가 없는 경우"). */
export const AGENT_ONLY_STEPS = [
  'preset',
  'skills',
  'hooks',
  'database',
  'guidance',
  'readme',
] as const;
export type AgentOnlyStep = (typeof AGENT_ONLY_STEPS)[number];

export const STEP_LABELS: Readonly<Record<AgentOnlyStep, string>> = {
  preset: 'preset 선택',
  skills: 'skills 선택',
  hooks: 'hooks 선택',
  database: 'DB 생성',
  guidance: 'agent 안내 파일(CLAUDE.md·AGENTS.md)',
  readme: '프로젝트 README.md',
};

export type SelectionGate =
  | {
      /** Only path selection is allowed; the rest is locked with a reason. */
      readonly mode: 'paths-only';
      readonly reason: string;
      readonly locked: readonly AgentOnlyStep[];
    }
  | {
      readonly mode: 'full';
      readonly agents: readonly AgentId[];
    }
  | {
      /** Some selected agents must be installed, re-checked or deselected first. */
      readonly mode: 'blocked';
      readonly waiting: readonly { readonly id: AgentId; readonly reason: string }[];
    };

/**
 * Decides what the user may do next from the selected agents and their
 * detection results. Pure: no detection or installation happens here.
 */
export function evaluateSelection(
  selected: readonly AgentId[],
  detections: ReadonlyMap<AgentId, Detection>,
): SelectionGate {
  if (selected.length === 0) {
    return {
      mode: 'paths-only',
      reason: 'agent를 선택하지 않아 경로 선택만 할 수 있습니다.',
      locked: AGENT_ONLY_STEPS,
    };
  }

  const statuses = selected.map((id) => ({ id, detection: detections.get(id) }));
  if (
    statuses.some(({ detection }) => detection === undefined || detection.status === 'checking')
  ) {
    return {
      mode: 'blocked',
      waiting: statuses
        .filter(({ detection }) => detection === undefined || detection.status === 'checking')
        .map(({ id }) => ({ id, reason: '설치 여부를 확인하는 중입니다.' })),
    };
  }

  const installed = statuses.filter(({ detection }) => detection?.status === 'installed');
  if (installed.length === 0) {
    return {
      mode: 'paths-only',
      reason: '선택한 agent가 하나도 설치되어 있지 않아 경로 선택만 할 수 있습니다.',
      locked: AGENT_ONLY_STEPS,
    };
  }

  const waiting = statuses
    .filter(({ detection }) => detection?.status !== 'installed')
    .map(({ id, detection }) => {
      const label = AGENTS[id].label;
      const status = detection === undefined ? '확인 전' : STATUS_LABELS[detection.status];
      const action =
        detection?.status === 'unsupported'
          ? '선택을 해제하세요.'
          : detection?.status === 'check-failed'
            ? '경로를 지정해 다시 확인하거나 선택을 해제하세요.'
            : '설치하거나 선택을 해제하세요.';
      return { id, reason: `${label}: ${status}. ${action}` };
    });
  if (waiting.length > 0) return { mode: 'blocked', waiting };

  return { mode: 'full', agents: selected };
}

/** Guidance files to create for installed, selected agents (SPEC §3). */
export function guidanceFiles(agents: readonly AgentId[]): ('CLAUDE.md' | 'AGENTS.md')[] {
  const files = new Set(agents.map((id) => AGENTS[id].guidanceFile));
  return (['CLAUDE.md', 'AGENTS.md'] as const).filter((file) => files.has(file));
}
