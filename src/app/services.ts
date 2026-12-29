import { runSession, startSession, writeStoredPlan } from '../apply/session.js';
import { inspectGit } from '../collect/git.js';
import { loadPreset, readRegistry } from '../collect/preset/repository.js';
import { fetchGitRepository } from '../collect/preset/source.js';
import { readHookState, readInstallation } from '../collect/hook-state.js';
import { readSkillState } from '../collect/skill-state.js';
import { readProjectState } from '../collect/project-state.js';
import { detectAgent, installAgent } from '../external/agents.js';
import { copyToClipboard } from '../external/clipboard.js';
import { planChanges } from '../plan/plan.js';

/**
 * The side effects the screens use. The defaults are the real modules;
 * tests replace some (agent detection and install, skills runner) so the
 * whole flow runs without touching the user's system.
 */
export interface Services {
  readonly readProjectState: typeof readProjectState;
  readonly readHookState: typeof readHookState;
  readonly readInstallation: typeof readInstallation;
  readonly readSkillState: typeof readSkillState;
  readonly detectAgent: typeof detectAgent;
  readonly installAgent: typeof installAgent;
  readonly copyToClipboard: typeof copyToClipboard;
  readonly fetchGitRepository: typeof fetchGitRepository;
  readonly readRegistry: typeof readRegistry;
  readonly loadPreset: typeof loadPreset;
  readonly planChanges: typeof planChanges;
  readonly startSession: typeof startSession;
  readonly runSession: typeof runSession;
  readonly writeStoredPlan: typeof writeStoredPlan;
  readonly inspectGit: typeof inspectGit;
  readonly now: () => Date;
}

export const defaultServices: Services = {
  readProjectState,
  readHookState,
  readInstallation,
  readSkillState,
  detectAgent,
  installAgent,
  copyToClipboard,
  fetchGitRepository,
  readRegistry,
  loadPreset,
  planChanges,
  startSession,
  runSession,
  writeStoredPlan,
  inspectGit,
  now: () => new Date(),
};
