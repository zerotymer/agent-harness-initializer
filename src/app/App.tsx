import { Box, Text, useApp, useInput, useStdout } from 'ink';
import { isAbsolute, resolve } from 'node:path';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { newApplyId } from '../apply/apply.js';
import { resolveExternal } from '../apply/session.js';
import { evaluateSelection } from '../collect/agent-selection.js';
import type { GitReport } from '../collect/git.js';
import { BUILTIN_PRESET, type LoadedPreset, PresetError } from '../collect/preset/repository.js';
import type { RegistryEntry } from '../collect/preset/schema.js';
import type { FetchedRepository } from '../collect/preset/source.js';
import type { HookState, Installation } from '../collect/hook-state.js';
import type { SkillState } from '../collect/skill-state.js';
import type { ProjectState } from '../collect/project-state.js';
import {
  AGENTS,
  AGENT_IDS,
  type AgentId,
  type Detection,
  RESTART_COMMAND,
  manualInstall,
  manualInstallGuide,
} from '../external/agents.js';
import type { SkillInstallOptions } from '../external/skills.js';
import { type HookTarget, blockedChanges, hookChanges } from '../plan/hook-changes.js';
import { type PermissionChoice, defaultPermissions } from '../plan/permissions.js';
import { type ConflictResolution, type Plan, resolveConflict } from '../plan/plan.js';
import { type RecordedSource, presetDefaults } from '../plan/preset.js';
import { type SkillTarget, skillChanges } from '../plan/skill-changes.js';
import { type StoredPlan, isComplete } from '../plan/stored-plan.js';
import type { PathSelection } from '../plan/structure.js';
import { type InitBuild, buildInitialization } from './initialize.js';
import { type AgentInstallRecord, AgentInstallScreen, AgentsScreen } from './screens/agents.js';
import {
  HooksScreen,
  PERMISSION_AGENTS,
  PermissionsScreen,
  SkillsScreen,
} from './screens/extras.js';
import { HookManageScreen, RecordedSourceScreen } from './screens/hooks.js';
import { PathsScreen } from './screens/paths.js';
import { ApplyingScreen, ResultScreen, purposeLabel } from './screens/result.js';
import { ReviewScreen } from './screens/review.js';
import { SkillManageScreen } from './screens/skills.js';
import { PresetListScreen, SourceScreen } from './screens/source.js';
import { BrokenScreen, InitializedScreen, InterruptedScreen } from './screens/state.js';
import { type Services, defaultServices } from './services.js';
import { BUNDLED_PRESETS_DIR } from '../version.js';
import { EditingContext, ErrorLines, Header, Help } from './ui.js';

export interface AppProps {
  readonly cwd: string;
  /** Aborted on SIGTERM/SIGHUP: cancels, or stops before the next item and exits. */
  readonly shutdown?: AbortSignal;
  readonly services?: Partial<Services>;
  /** Runner and platform for `npx skills` (tests use a fake). */
  readonly skillOptions?: Omit<
    SkillInstallOptions,
    'root' | 'beforeInteractive' | 'afterInteractive'
  >;
}

type InitializedStep = {
  readonly name: 'initialized';
  readonly state: Extract<ProjectState, { kind: 'initialized' }>;
};

/** Choosing hook changes in an initialized project (instruction 0019). */
type HookManageStep = {
  readonly name: 'hook-manage';
  readonly state: HookState;
  readonly preset: LoadedPreset | undefined;
  readonly targets: ReadonlyMap<string, HookTarget>;
  readonly back: InitializedStep;
};

/** The same for its skills (instruction 0020). */
type SkillManageStep = {
  readonly name: 'skill-manage';
  readonly state: SkillState;
  readonly presetLoaded: boolean;
  readonly targets: ReadonlyMap<string, SkillTarget>;
  readonly back: InitializedStep;
};

type Step =
  | HookManageStep
  | SkillManageStep
  | { readonly name: 'skill-source'; readonly state: Installation; readonly back: InitializedStep }
  | { readonly name: 'skill-loading' }
  | { readonly name: 'hook-source'; readonly state: HookState; readonly back: InitializedStep }
  | { readonly name: 'loading' }
  | { readonly name: 'broken'; readonly file: string; readonly reason: string }
  | InitializedStep
  | { readonly name: 'interrupted'; readonly state: Extract<ProjectState, { kind: 'interrupted' }> }
  | { readonly name: 'agents' }
  | { readonly name: 'agent-install' }
  | { readonly name: 'source' }
  | {
      readonly name: 'preset-list';
      readonly entries: readonly RegistryEntry[];
      readonly dir: string;
    }
  | { readonly name: 'paths' }
  | { readonly name: 'skills' }
  | { readonly name: 'hooks' }
  | { readonly name: 'permissions' }
  | { readonly name: 'planning' }
  | { readonly name: 'plan-error'; readonly errors: readonly string[]; readonly back?: Step }
  | {
      readonly name: 'review';
      readonly build: InitBuild;
      readonly plan: Plan;
      readonly back?: Step;
    }
  | { readonly name: 'applying' }
  | {
      readonly name: 'result';
      readonly stored: StoredPlan | undefined;
      readonly error?: string;
      readonly git: GitReport | undefined;
      readonly references?: string | undefined;
    };

/** The user's choices so far. */
interface Choices {
  readonly preset: LoadedPreset;
  readonly source: RecordedSource;
  readonly sourceLabel: string;
  readonly selection: PathSelection;
  readonly database: boolean;
  readonly skills: readonly string[];
  readonly hooks: readonly string[];
  readonly permissions: PermissionChoice | undefined;
}

const BUILTIN_CHOICES: Choices = {
  preset: BUILTIN_PRESET,
  source: { type: 'builtin' },
  sourceLabel: '내장 기본값',
  ...presetDefaults(BUILTIN_PRESET),
  permissions: undefined,
};

const STEP_TITLES: Partial<Record<Step['name'], string>> = {
  agents: '1 agent 선택',
  'agent-install': '2 agent 설치 확인',
  source: '3 설정 출처',
  'preset-list': '3 preset 선택',
  paths: '4 경로·DB',
  skills: '5 skills',
  hooks: '6 hooks',
  permissions: '7 권한',
  review: '8 변경 검토',
  applying: '9 적용',
  result: '결과',
  initialized: '상태 확인',
  interrupted: '재시도',
  'hook-source': 'hook 관리',
  'hook-manage': 'hook 관리',
  'skill-source': 'skill 관리',
  'skill-loading': 'skill 관리',
  'skill-manage': 'skill 관리',
};

const errorText = (error: unknown) =>
  error instanceof PresetError
    ? error.errors
    : [error instanceof Error ? error.message : String(error)];

const usesPermissions = (agents: readonly AgentId[]) =>
  agents.some((agent) => PERMISSION_AGENTS.includes(agent));

/**
 * The whole flow of SPEC §3: agents, install check, source and preset,
 * paths and DB, skills, hooks and permissions, review, apply and result.
 * A rerun shows the state screens instead (SPEC §5). Nothing is written
 * before the user confirms the review.
 */
export function App({ cwd, shutdown, services: overrides, skillOptions }: AppProps) {
  const services: Services = useMemo(() => ({ ...defaultServices, ...overrides }), [overrides]);
  const { exit, suspendTerminal } = useApp();
  const { stdout } = useStdout();
  const [step, setStep] = useState<Step>({ name: 'loading' });
  const [detections, setDetections] = useState<ReadonlyMap<AgentId, Detection>>(new Map());
  const [selected, setSelected] = useState<readonly AgentId[]>([]);
  const [installs, setInstalls] = useState<readonly AgentInstallRecord[]>([]);
  const [agents, setAgents] = useState<readonly AgentId[]>([]);
  const [lockedReason, setLockedReason] = useState<string | undefined>();
  const [choices, setChoices] = useState<Choices>(BUILTIN_CHOICES);
  const [notice, setNotice] = useState<string | undefined>();
  /** Set while retrying a stored plan: the header names it instead of the choices. */
  const [savedPlan, setSavedPlan] = useState<string | undefined>();
  const [progress, setProgress] = useState<readonly { text: string; color?: string }[]>([]);
  const [stopping, setStopping] = useState(false);
  const [editing, setEditing] = useState(0);
  /** Set exactly while a plan is being applied. */
  const abort = useRef<AbortController | undefined>(undefined);
  const repository = useRef<FetchedRepository | undefined>(undefined);

  const cleanupRepository = useCallback(async () => {
    const repo = repository.current;
    repository.current = undefined;
    await repo?.cleanup();
  }, []);

  const detect = useCallback(
    (ids: readonly AgentId[], executablePath?: string) => {
      setDetections((current) => {
        const next = new Map(current);
        for (const id of ids) next.set(id, { id, status: 'checking' });
        return next;
      });
      for (const id of ids) {
        void services
          .detectAgent(id, executablePath === undefined ? {} : { executablePath })
          .catch((error: unknown): Detection => ({
            id,
            status: 'check-failed',
            reason: errorText(error).join(' '),
          }))
          .then((detection) => {
            setDetections((current) => new Map(current).set(id, detection));
          });
      }
    },
    [services],
  );

  const showState = useCallback(
    (next: Step) => {
      setStep(next);
      if (next.name === 'agents') detect(AGENT_IDS);
      if (next.name === 'interrupted') setSavedPlan(`저장된 계획 (${next.state.plan.applyId})`);
    },
    [detect],
  );

  useEffect(() => {
    let live = true;
    void readStep(services, cwd).then((next) => {
      if (live) showState(next);
    });
    return () => {
      live = false;
    };
  }, [services, cwd, showState]);

  useEffect(
    () => () => {
      void cleanupRepository();
    },
    [cleanupRepository],
  );

  const quit = useCallback(
    (message?: string) => {
      void cleanupRepository().finally(() => {
        exit(message);
      });
    },
    [cleanupRepository, exit],
  );

  const cancelMessage = () => {
    const lines = ['취소했습니다. 프로젝트 파일은 변경하지 않았습니다.'];
    for (const item of installs) {
      lines.push(
        `이 실행에서 한 agent 설치(시스템에 반영됨): ${AGENTS[item.id].label} — ${item.outcome === 'installed' ? '설치됨' : '실패'} (${item.detail})`,
      );
    }
    return lines.join('\n');
  };

  const interrupt = () => {
    if (abort.current !== undefined) {
      abort.current.abort();
      setStopping(true);
    } else if (step.name === 'result' || step.name === 'initialized' || step.name === 'broken') {
      quit();
    } else {
      quit(cancelMessage());
    }
  };
  const onShutdown = useEffectEvent(interrupt);
  useEffect(() => {
    if (shutdown === undefined) return;
    const listener = () => {
      onShutdown();
    };
    if (shutdown.aborted) listener();
    shutdown.addEventListener('abort', listener);
    return () => {
      shutdown.removeEventListener('abort', listener);
    };
  }, [shutdown]);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      interrupt();
      return;
    }
    if (input === 'q' && editing === 0) {
      const preApply = [
        'agents',
        'agent-install',
        'source',
        'preset-list',
        'paths',
        'skills',
        'hooks',
        'permissions',
        'plan-error',
        'review',
        'hook-source',
        'hook-manage',
        'skill-source',
        'skill-manage',
      ];
      if (preApply.includes(step.name)) quit(cancelMessage());
    }
  });

  // --- agents ---------------------------------------------------------------

  const afterAgents = () => {
    const gate = evaluateSelection(selected, detections);
    if (gate.mode === 'blocked') {
      if (gate.waiting.some((item) => item.reason.includes('확인하는 중'))) {
        setNotice('설치 여부를 확인하는 중입니다. 잠시 후 다시 Enter를 누르세요.');
        return;
      }
      setNotice(undefined);
      setStep({ name: 'agent-install' });
      return;
    }
    setNotice(undefined);
    if (gate.mode === 'paths-only') {
      setAgents([]);
      setLockedReason(gate.reason);
      setChoices(BUILTIN_CHOICES);
      setStep({ name: 'paths' });
      return;
    }
    setAgents(gate.agents);
    setLockedReason(undefined);
    setStep({ name: 'source' });
  };

  const install = async (id: AgentId) => {
    const result = await services.installAgent(id).catch((error: unknown) => ({
      outcome: 'failed' as const,
      reason: errorText(error).join(' '),
      output: '',
    }));
    if (result.outcome === 'manual') {
      setNotice(result.reason);
      return;
    }
    if (result.outcome === 'installed') {
      setDetections((current) => new Map(current).set(id, result.detection));
      setInstalls((list) => [
        ...list,
        {
          id,
          outcome: 'installed',
          detail: result.detection.status === 'installed' ? result.detection.version : '',
        },
      ]);
    } else {
      const detection = 'detection' in result ? result.detection : undefined;
      if (detection !== undefined) setDetections((current) => new Map(current).set(id, detection));
      setInstalls((list) => [...list, { id, outcome: 'failed', detail: result.reason }]);
    }
  };

  const manual = (id: AgentId) => {
    const command = manualInstall(AGENTS[id]);
    void services
      .copyToClipboard(command.command, {
        writeTerminal: (data) => {
          stdout.write(data);
        },
      })
      .catch(() => ({ status: 'failed' as const }))
      .then((copied) => {
        quit(manualInstallGuide(command, copied.status));
      });
  };

  // --- source and preset ----------------------------------------------------

  const choosePreset = (preset: LoadedPreset, source: RecordedSource, sourceLabel: string) => {
    setChoices({
      preset,
      source,
      sourceLabel,
      ...presetDefaults(preset),
      permissions: usesPermissions(agents) ? defaultPermissions(preset) : undefined,
    });
    setStep({ name: 'paths' });
  };

  const openRepository = async (dir: string): Promise<readonly string[] | undefined> => {
    try {
      const entries = await services.readRegistry(dir);
      if (entries.length === 0) return ['저장소에 preset이 없습니다.'];
      setStep({ name: 'preset-list', entries, dir });
      return undefined;
    } catch (error) {
      return errorText(error);
    }
  };

  const pendingSource = useRef<{ source: RecordedSource; label: string } | undefined>(undefined);

  const pickPreset = async (dir: string, entry: RegistryEntry) => {
    try {
      const preset = await services.loadPreset(dir, entry);
      const pending = pendingSource.current ?? { source: { type: 'local' as const }, label: dir };
      await cleanupRepository();
      choosePreset(
        preset,
        pending.source,
        `${pending.label} · ${preset.manifest.name} ${preset.manifest.version}`,
      );
      return undefined;
    } catch (error) {
      return errorText(error);
    }
  };

  // --- review and apply -----------------------------------------------------

  const openReview = async (next: Choices) => {
    setStep({ name: 'planning' });
    try {
      const build = await buildInitialization(cwd, {
        ...next,
        agents,
        ...(next.permissions === undefined ? {} : { permissions: next.permissions }),
      });
      const plan = await services.planChanges(cwd, build.specs);
      setStep({ name: 'review', build, plan });
    } catch (error) {
      setStep({ name: 'plan-error', errors: errorText(error) });
    }
  };

  // --- hooks and skills of an initialized project ---------------------------

  const [recorded, setRecorded] = useState<string | undefined>();

  /** Reads the project's preset again from `dir`; it must have the same ID. */
  const loadRecordedPreset = async (dir: string, state: Installation): Promise<LoadedPreset> => {
    const entry = (await services.readRegistry(dir)).find((item) => item.id === state.presetId);
    if (entry === undefined) {
      throw new PresetError([`이 저장소에 preset "${state.presetId}"이 없습니다.`]);
    }
    return services.loadPreset(dir, entry);
  };

  const loadBuiltin = async (state: Installation): Promise<LoadedPreset> =>
    state.presetId === BUILTIN_PRESET.manifest.id
      ? BUILTIN_PRESET
      : loadRecordedPreset(BUNDLED_PRESETS_DIR, state);

  /** Fetches the recorded commit, or reads the folder the user named. */
  const loadFromSource = async (
    state: Installation,
    dir: string | undefined,
  ): Promise<LoadedPreset> => {
    if (state.source.type !== 'git') return loadRecordedPreset(resolve(cwd, dir ?? ''), state);
    await cleanupRepository();
    const repo = await services.fetchGitRepository(state.source.url, state.source.commit);
    repository.current = repo;
    const preset = await loadRecordedPreset(repo.dir, state);
    await cleanupRepository();
    return preset;
  };

  const openHooks = async (back: InitializedStep) => {
    setNotice(undefined);
    try {
      const state = await services.readHookState(cwd, back.state.config);
      if ('error' in state) {
        setNotice(`hook을 관리할 수 없습니다: ${state.error}`);
        return;
      }
      setRecorded(recordedLabel(back.state.config));
      if (state.source.type !== 'builtin') {
        setStep({ name: 'hook-source', state, back });
        return;
      }
      const preset = await loadBuiltin(state);
      setStep({ name: 'hook-manage', state, preset, targets: new Map(), back });
    } catch (error) {
      setNotice(`hook을 관리할 수 없습니다: ${errorText(error).join(' ')}`);
    }
  };

  const loadHookPreset = async (
    step: Extract<Step, { name: 'hook-source' }>,
    dir: string | undefined,
  ): Promise<readonly string[] | undefined> => {
    const { state, back } = step;
    try {
      const preset = await loadFromSource(state, dir);
      setStep({ name: 'hook-manage', state, preset, targets: new Map(), back });
      return undefined;
    } catch (error) {
      return errorText(error);
    }
  };

  const reviewHooks = async (from: HookManageStep, targets: ReadonlyMap<string, HookTarget>) => {
    const back = { ...from, targets };
    setStep({ name: 'planning' });
    try {
      const changes = await hookChanges(cwd, from.state, from.preset, targets);
      const plan = await services.planChanges(cwd, changes.specs);
      const blocked = blockedChanges(plan.changes);
      if (blocked.length > 0) {
        const errors = blocked.map((change) => `${change.path}: ${change.reason ?? ''}`);
        setStep({ name: 'plan-error', errors, back });
        return;
      }
      const build: InitBuild = {
        specs: changes.specs,
        hookPreviews: changes.previews,
        permissionPreviews: [],
        skillRequests: [],
        history: changes.history,
        purpose: 'hooks',
      };
      setStep({ name: 'review', build, plan, back });
    } catch (error) {
      setStep({ name: 'plan-error', errors: errorText(error), back });
    }
  };

  /** Shows the skills, or returns to the state screen with the reason. */
  const showSkills = async (
    installation: Installation,
    preset: LoadedPreset | undefined,
    back: InitializedStep,
  ) => {
    setStep({ name: 'skill-loading' });
    const state = await services
      .readSkillState(cwd, installation, preset, skillOptions)
      .catch((error: unknown) => ({ error: errorText(error).join(' ') }));
    if ('error' in state) {
      setNotice(`skill을 관리할 수 없습니다: ${state.error}`);
      setStep(back);
      return;
    }
    const presetLoaded = preset !== undefined;
    setStep({ name: 'skill-manage', state, presetLoaded, targets: new Map(), back });
  };

  const openSkills = async (back: InitializedStep) => {
    setNotice(undefined);
    try {
      const state = await services.readInstallation(cwd, back.state.config);
      if ('error' in state) {
        setNotice(`skill을 관리할 수 없습니다: ${state.error}`);
        return;
      }
      setRecorded(recordedLabel(back.state.config));
      if (state.source.type === 'builtin') await showSkills(state, await loadBuiltin(state), back);
      else setStep({ name: 'skill-source', state, back });
    } catch (error) {
      setNotice(`skill을 관리할 수 없습니다: ${errorText(error).join(' ')}`);
    }
  };

  const loadSkillPreset = async (
    { state, back }: Extract<Step, { name: 'skill-source' }>,
    dir: string | undefined,
  ): Promise<readonly string[] | undefined> => {
    try {
      const preset = await loadFromSource(state, dir);
      await showSkills(state, preset, back);
      return undefined;
    } catch (error) {
      return errorText(error);
    }
  };

  const reviewSkills = async (from: SkillManageStep, targets: ReadonlyMap<string, SkillTarget>) => {
    const back = { ...from, targets };
    setStep({ name: 'planning' });
    try {
      const changes = await skillChanges(cwd, from.state, targets);
      const plan = await services.planChanges(cwd, changes.specs);
      const blocked = plan.changes.filter((change) => change.action === 'conflict');
      if (blocked.length > 0) {
        const errors = blocked.map((change) => `${change.path}: ${change.reason ?? ''}`);
        setStep({ name: 'plan-error', errors, back });
        return;
      }
      const warnings = [
        ...(changes.modified.length === 0
          ? []
          : [
              `설치 후 수정한 skill도 삭제합니다: ${changes.modified.join(', ')} (.harness/backups/에 사본을 남깁니다)`,
            ]),
        ...(changes.kept.length === 0
          ? []
          : [
              `목록에서만 빼고 파일은 남깁니다 (다른 항목이나 사용자가 사용): ${changes.kept.join(', ')}`,
            ]),
      ];
      const build: InitBuild = {
        specs: changes.specs,
        hookPreviews: [],
        permissionPreviews: [],
        skillRequests: changes.installs,
        skillRemovals: changes.removals,
        history: new Map(),
        warnings,
        purpose: 'skills',
      };
      setStep({ name: 'review', build, plan, back });
    } catch (error) {
      setStep({ name: 'plan-error', errors: errorText(error), back });
    }
  };

  const suspension = useRef<{ resume: () => Promise<void> } | undefined>(undefined);
  const sessionOptions = (signal: AbortSignal) => ({
    signal,
    now: services.now,
    onItem: (item: { path: string; outcome: string; error?: string }) => {
      const label =
        { done: '완료', skipped: '건너뜀', failed: '실패', pending: '미완료' }[item.outcome] ??
        item.outcome;
      setProgress((lines) => [
        ...lines,
        {
          text: `[${label}] ${item.path}${item.error === undefined ? '' : ` — ${item.error}`}`,
          ...(item.outcome === 'failed'
            ? { color: 'red' }
            : item.outcome === 'done'
              ? { color: 'green' }
              : {}),
        },
      ]);
    },
    onExternal: (item: { id: string; kind: string; status: string; message?: string }) => {
      const status =
        item.kind === 'skill-removal'
          ? `제거 ${item.status === 'installed' ? '완료' : item.status}`
          : item.status;
      setProgress((lines) => [
        ...lines,
        {
          text: `[skill ${status}] ${item.id}${item.message === undefined ? '' : ` — ${item.message}`}`,
        },
      ]);
    },
    skills: {
      ...skillOptions,
      beforeInteractive: async () => {
        suspension.current = await suspendTerminal();
      },
      afterInteractive: async () => {
        const held = suspension.current;
        suspension.current = undefined;
        await held?.resume();
      },
    },
  });
  const newSignal = () => {
    const controller = new AbortController();
    abort.current = controller;
    setStopping(false);
    return controller.signal;
  };
  /** Shows the result, or leaves when the process was told to stop. */
  const finish = (result: Extract<Step, { name: 'result' }>) => {
    abort.current = undefined;
    setStep(result);
    if (shutdown?.aborted !== true) return;
    const complete =
      result.error === undefined && result.stored !== undefined && isComplete(result.stored);
    quit(
      complete
        ? `${purposeLabel(result.stored.purpose)}을 마쳤습니다.`
        : `적용을 중단했습니다. 같은 폴더에서 ${RESTART_COMMAND}를 다시 실행하면 미완료 항목만 재시도합니다.`,
    );
  };

  const apply = async (build: InitBuild, plan: Plan) => {
    const signal = newSignal();
    setStep({ name: 'applying' });
    setProgress([]);
    let stored: StoredPlan | undefined;
    try {
      stored = await services.startSession(plan, {
        applyId: newApplyId(services.now()),
        now: services.now(),
        history: build.history,
        skills: build.skillRequests,
        skillRemovals: build.skillRemovals,
        purpose: build.purpose,
      });
      const result = await services.runSession(cwd, stored, sessionOptions(signal));
      if (build.purpose !== undefined) {
        finish({ name: 'result', stored: result.stored, git: undefined });
        return;
      }
      const git = await services
        .inspectGit(cwd, choices.selection)
        .catch((error: unknown): GitReport => ({
          status: 'unavailable',
          reason: errorText(error).join(' '),
        }));
      finish({
        name: 'result',
        stored: result.stored,
        git,
        references: choices.selection.references,
      });
    } catch (error) {
      finish({ name: 'result', stored, error: errorText(error).join(' '), git: undefined });
    }
  };

  const retry = async (plan: StoredPlan) => {
    const signal = newSignal();
    setStep({ name: 'applying' });
    setProgress([]);
    try {
      const result = await services.runSession(cwd, plan, sessionOptions(signal));
      finish({ name: 'result', stored: result.stored, git: undefined });
    } catch (error) {
      finish({ name: 'result', stored: plan, error: errorText(error).join(' '), git: undefined });
    }
  };

  // --- rendering ------------------------------------------------------------

  const sourceLabel =
    step.name === 'initialized'
      ? recordedLabel(step.state.config)
      : (savedPlan ?? recorded) !== undefined
        ? (savedPlan ?? recorded ?? '')
        : step.name === 'agents' ||
            step.name === 'agent-install' ||
            step.name === 'source' ||
            step.name === 'loading'
          ? '선택 전'
          : lockedReason === undefined
            ? choices.sourceLabel
            : '내장 기본값 (agent 없음: 경로만)';

  let body;
  switch (step.name) {
    case 'loading':
      body = <Text dimColor>프로젝트 상태를 확인하는 중…</Text>;
      break;
    case 'broken':
      body = (
        <BrokenScreen
          file={step.file}
          reason={step.reason}
          onExit={() => {
            quit();
          }}
        />
      );
      break;
    case 'initialized':
      body = (
        <InitializedScreen
          state={step.state}
          onHooks={() => void openHooks(step)}
          onSkills={() => void openSkills(step)}
          onExit={() => {
            quit();
          }}
        />
      );
      break;
    case 'hook-source':
      body =
        step.state.source.type === 'builtin' ? null : (
          <RecordedSourceScreen
            subject="hooks"
            source={step.state.source}
            presetId={step.state.presetId}
            onLoad={(dir) => loadHookPreset(step, dir)}
            onSkip={() => {
              const { state, back } = step;
              setStep({ name: 'hook-manage', state, preset: undefined, targets: new Map(), back });
            }}
            onBack={() => {
              setStep(step.back);
            }}
          />
        );
      break;
    case 'hook-manage':
      body = (
        <HookManageScreen
          state={step.state}
          preset={step.preset}
          presetChanged={
            step.preset !== undefined && step.preset.manifestSha256 !== step.state.manifestSha256
          }
          initial={step.targets}
          onNext={(targets) => void reviewHooks(step, targets)}
          onBack={() => {
            setStep(step.back);
          }}
        />
      );
      break;
    case 'skill-source':
      body =
        step.state.source.type === 'builtin' ? null : (
          <RecordedSourceScreen
            subject="skills"
            source={step.state.source}
            presetId={step.state.presetId}
            onLoad={(dir) => loadSkillPreset(step, dir)}
            onSkip={() => void showSkills(step.state, undefined, step.back)}
            onBack={() => {
              setStep(step.back);
            }}
          />
        );
      break;
    case 'skill-loading':
      body = <Text dimColor>설치된 skill을 확인하는 중… (npx skills list)</Text>;
      break;
    case 'skill-manage':
      body = (
        <SkillManageScreen
          state={step.state}
          presetLoaded={step.presetLoaded}
          initial={step.targets}
          onNext={(targets) => void reviewSkills(step, targets)}
          onBack={() => {
            setStep(step.back);
          }}
        />
      );
      break;
    case 'interrupted':
      body = (
        <InterruptedScreen
          state={step.state}
          onDecide={async (id, decision) => {
            await services.writeStoredPlan(cwd, resolveExternal(step.state.plan, id, decision));
            showState(await readStep(services, cwd));
          }}
          onRetry={() => void retry(step.state.plan)}
          onExit={() => {
            quit();
          }}
        />
      );
      break;
    case 'agents':
      body = (
        <AgentsScreen
          detections={detections}
          selected={selected}
          onToggle={(id) => {
            setSelected((list) =>
              list.includes(id)
                ? list.filter((item) => item !== id)
                : AGENT_IDS.filter((item) => item === id || list.includes(item)),
            );
          }}
          onRecheck={() => {
            detect(AGENT_IDS);
          }}
          onNext={afterAgents}
        />
      );
      break;
    case 'agent-install':
      body = (
        <AgentInstallScreen
          detections={detections}
          selected={selected}
          installs={installs}
          onInstall={install}
          onManual={manual}
          onRecheck={(id, path) => {
            detect([id], path);
          }}
          onDeselect={(id) => {
            setSelected((list) => list.filter((item) => item !== id));
          }}
          onNext={afterAgents}
          onBack={() => {
            setStep({ name: 'agents' });
          }}
        />
      );
      break;
    case 'source':
      body = (
        <SourceScreen
          onBuiltin={() => {
            choosePreset(BUILTIN_PRESET, { type: 'builtin' }, '내장 기본값');
          }}
          onBundled={() => {
            pendingSource.current = { source: { type: 'builtin' }, label: '기본 preset' };
            return openRepository(BUNDLED_PRESETS_DIR);
          }}
          onLocal={(dir) => {
            const absolute = isAbsolute(dir) ? dir : resolve(cwd, dir);
            pendingSource.current = { source: { type: 'local' }, label: `로컬 ${absolute}` };
            return openRepository(absolute);
          }}
          onGit={async (url, ref) => {
            try {
              await cleanupRepository();
              const repo = await services.fetchGitRepository(url, ref);
              repository.current = repo;
              pendingSource.current = {
                source: {
                  type: 'git',
                  url,
                  ...(ref === undefined ? {} : { ref }),
                  commit: repo.commit,
                },
                label: `Git ${url}${ref === undefined ? '' : `#${ref}`} (${repo.commit.slice(0, 12)})`,
              };
              return await openRepository(repo.dir);
            } catch (error) {
              return errorText(error);
            }
          }}
          onBack={() => {
            setStep({ name: 'agents' });
          }}
        />
      );
      break;
    case 'preset-list':
      body = (
        <PresetListScreen
          entries={step.entries}
          onPick={(entry) => pickPreset(step.dir, entry)}
          onBack={() => {
            setStep({ name: 'source' });
          }}
        />
      );
      break;
    case 'paths':
      body = (
        <PathsScreen
          key={`${choices.preset.manifest.id}-${lockedReason ?? ''}`}
          initial={choices.selection}
          database={choices.database}
          {...(lockedReason === undefined ? {} : { lockedReason })}
          onNext={(selection, database) => {
            const next = { ...choices, selection, database };
            setChoices(next);
            if (lockedReason !== undefined) void openReview(next);
            else setStep({ name: 'skills' });
          }}
          onBack={() => {
            setStep(lockedReason === undefined ? { name: 'source' } : { name: 'agents' });
          }}
        />
      );
      break;
    case 'skills':
      body = (
        <SkillsScreen
          preset={choices.preset}
          agents={agents}
          initial={choices.skills}
          onNext={(skills) => {
            setChoices({ ...choices, skills });
            setStep({ name: 'hooks' });
          }}
          onBack={() => {
            setStep({ name: 'paths' });
          }}
        />
      );
      break;
    case 'hooks':
      body = (
        <HooksScreen
          preset={choices.preset}
          agents={agents}
          selection={choices.selection}
          initial={choices.hooks}
          onNext={(hooks) => {
            const next = { ...choices, hooks };
            setChoices(next);
            if (next.permissions !== undefined) setStep({ name: 'permissions' });
            else void openReview(next);
          }}
          onBack={() => {
            setStep({ name: 'skills' });
          }}
        />
      );
      break;
    case 'permissions':
      body = (
        <PermissionsScreen
          preset={choices.preset}
          agents={agents}
          selection={choices.selection}
          initial={choices.permissions ?? defaultPermissions(choices.preset)}
          onNext={(permissions) => {
            const next = { ...choices, permissions };
            setChoices(next);
            void openReview(next);
          }}
          onBack={() => {
            setStep({ name: 'hooks' });
          }}
        />
      );
      break;
    case 'planning':
      body = <Text dimColor>변경 계획을 만드는 중… (아직 아무것도 쓰지 않습니다)</Text>;
      break;
    case 'plan-error':
      body = (
        <PlanError
          errors={step.errors}
          onBack={() => {
            setStep(step.back ?? { name: 'paths' });
          }}
        />
      );
      break;
    case 'review':
      body = (
        <ReviewScreen
          build={step.build}
          plan={step.plan}
          installs={installs}
          onResolve={(id, resolution: ConflictResolution) => {
            setStep({ ...step, plan: resolveConflict(step.plan, id, resolution) });
          }}
          onApply={() => void apply(step.build, step.plan)}
          onBack={() => {
            if (step.back !== undefined) {
              setStep(step.back);
              return;
            }
            setStep(
              lockedReason !== undefined
                ? { name: 'paths' }
                : choices.permissions !== undefined
                  ? { name: 'permissions' }
                  : { name: 'hooks' },
            );
          }}
        />
      );
      break;
    case 'applying':
      body = <ApplyingScreen lines={progress} stopping={stopping} />;
      break;
    case 'result':
      body = (
        <ResultScreen
          stored={step.stored}
          {...(step.error === undefined ? {} : { error: step.error })}
          git={step.git}
          installs={installs}
          references={step.references}
          onExit={() => {
            quit();
          }}
        />
      );
      break;
  }

  return (
    <EditingContext value={setEditing}>
      <Box flexDirection="column">
        <Header
          cwd={cwd}
          source={sourceLabel}
          {...(STEP_TITLES[step.name] === undefined ? {} : { step: STEP_TITLES[step.name] })}
        />
        {body}
        {notice === undefined ? null : <Text color="yellow">{notice}</Text>}
      </Box>
    </EditingContext>
  );
}

/** The first screen comes from what the project already has (SPEC §5). */
async function readStep(services: Services, cwd: string): Promise<Step> {
  try {
    const state = await services.readProjectState(cwd);
    if (state.kind === 'broken') return { name: 'broken', file: state.file, reason: state.reason };
    if (state.kind === 'initialized') return { name: 'initialized', state };
    if (state.kind === 'interrupted') return { name: 'interrupted', state };
    return { name: 'agents' };
  } catch (error) {
    return { name: 'broken', file: '(프로젝트)', reason: errorText(error).join(' ') };
  }
}

function PlanError(props: { readonly errors: readonly string[]; readonly onBack: () => void }) {
  useInput((_input, key) => {
    if (key.escape || key.return) props.onBack();
  });
  return (
    <Box flexDirection="column">
      <Text bold color="red">
        변경 계획을 만들 수 없습니다. 아무것도 쓰지 않았습니다.
      </Text>
      <ErrorLines errors={props.errors} />
      <Help>Enter/Esc 뒤로 · q 종료</Help>
    </Box>
  );
}

function recordedLabel(config: { readonly source?: unknown; readonly preset?: unknown }): string {
  const { source, preset } = config;
  if (typeof source !== 'object' || source === null) return '알 수 없음';
  const value = source as Record<string, unknown>;
  if (value.type === 'git')
    return `Git ${String(value.url)}${typeof value.ref === 'string' ? `#${value.ref}` : ''}`;
  if (value.type === 'local') return '로컬 묶음';
  return preset === BUILTIN_PRESET.manifest.id ? '내장 기본값' : '기본 preset';
}
