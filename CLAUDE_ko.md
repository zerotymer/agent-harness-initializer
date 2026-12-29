## 저장소 상태

`agent-harness-initializer`는 `npx <release 파일 주소>`(`src/version.ts`의 `RUN_COMMAND`)로 실행하는 TypeScript/Ink TUI로, 대상 프로젝트에 agent harness를 초기 설정한다. 제품 요구사항은 `references/SPEC.md`(`BUNDLE_SPEC.md`, `BACKLOG.md` 포함)에 있고, 구현은 `instructions/`의 지시서로 나뉘어 있다. 기술 결정은 SPEC §10에 있다: Node `>=24.15`, Ink 8 + React 19, TypeScript 6.0 strict ESM(typescript-eslint가 아직 TS `>=6.1`을 지원하지 않음), Vitest, ESLint, Prettier.

## 명령

- `npm run build`: `src/`를 `dist/`로 컴파일한다(`tsconfig.build.json`). `dist/cli.js`가 `bin` 진입점이다.
- `npm run typecheck`, `npm run lint`, `npm run format` / `npm run format:check`.
- `npm test`: Vitest. `test/cli.test.ts`가 `dist/cli.js`를 실행하므로 전역 설정에서 먼저 빌드한다. 파일 하나: `npx vitest run test/cli.test.ts`, 테스트 하나: `-t "<이름>"`을 붙인다.
- CI(`.github/workflows/ci.yml`)는 push마다 Linux·macOS·Windows 테스트, 정적 검사, 패키지를 `npx`로 실행하는 확인을 한다. 테스트에서 가짜 명령은 Windows에서도 실행되도록 `test/fake-command.ts`로 만든다.
- 배포: `v*` 태그를 push하면 `.github/workflows/release.yml`이 패키지를 담은 GitHub release를 만든다. npm에는 올리지 않는다. 절차는 `references/RELEASING.md`에 있다.
- 패키지로 실행해 보기: `npm pack` 후 빈 디렉터리에서 `npx --yes --package <경로>/agent-harness-initializer-<version>.tgz agent-harness-initializer`. 실제 TTY가 필요하며, 없으면 안내를 출력하고 종료 코드 1로 끝나며 아무것도 쓰지 않는다.

## 구조

`src/`의 모듈은 SPEC §10의 분리를 따르며, 프로젝트 파일을 쓰는 모듈은 `apply`뿐이다.

- `collect/`: 설정 수집(agent 선택·탐지, preset, 경로, DB, skills, hooks). 읽기만 한다.
- `plan/`: 설정을 계획 항목(생성·추가·갱신·건너뜀·충돌)으로 바꾼다. 읽기만 한다.
- `apply/`: 검토한 계획을 실행한다. 관리 블록과 `.harness/` 아래 백업을 포함한다.
- `external/`: agent 설치, `npx skills`, agent 어댑터를 통한 hook 등록. 명령은 셸 문자열이 아닌 인자 배열로 실행한다.
- `app/`: Ink 화면. `cli.tsx`는 TTY가 없으면 화면을 띄우지 않고(`terminal.ts`), 종료 시 터미널 복원은 Ink에 맡긴다.

preset(BUNDLE_SPEC)은 `collect/preset/`에서 읽고(ajv로 JSON Schema 검증, 저장소 코드를 실행하지 않는 git 가져오기) `plan/preset.ts`에서 변경 항목으로 바꾼다. `examples/presets-team-a`·`presets-team-b`는 예제 preset 저장소 두 개이며 테스트가 로컬 소스와 git 원격으로 사용한다. 기본 preset(`basic`, `research`, 지시서 0017)은 이 저장소의 `harness-registry.json`과 `presets/`이며, 패키지에 포함되어 `BUNDLED_PRESETS_DIR`에서 읽는다. 여기에는 선택 경로의 `{{paths.*}}`를 쓰지 않는다. 그 경로를 끄면 계획이 막힌다. hook 스크립트는 두 preset에 각각 있으며 내용이 같아야 한다.

skills는 `external/skills.ts`가 `npx skills`로 설치하며, 계약을 확인한 버전으로 고정한다(`SKILLS_CLI`, SPEC §13). 설치한 skill은 `apply/history.ts`가 `.harness/history.jsonl`에 추가 기록한다.

hook 어댑터(Claude·Codex·Antigravity, Pi는 없음)는 `external/hooks.ts`에 있고, `plan/hooks.ts`가 선택한 hook을 runner·스크립트·`json-merge` 등록으로 바꾸며, 등록한 hook도 같은 이력에 추가한다.

초기 설정 뒤에도 hook을 바꿀 수 있다(지시서 0019). 상태 화면에서 `h`를 누르면 `app/screens/hooks.tsx`가 열린다. `collect/hook-state.ts`는 `harness.lock.json`으로 도구가 설치한 hook을 찾고 켜짐 여부는 agent 설정 파일에서 읽는다. `plan/hook-changes.ts`는 켜기, 끄기(등록만 제거), 삭제를 계획하며 안내 블록에서는 hook 줄만 고친다. 이미 설치한 스크립트는 갱신하지 않는다. 계획은 `purpose: 'hooks'`로 표시되어 같은 검토·저장된 계획·재시도 과정을 거친다.

skill도 바꿀 수 있다(지시서 0020). `s`를 누르면 `app/screens/skills.tsx`가 열린다. `collect/skill-state.ts`는 lock의 `skills`를 skill 폴더, CLI의 `skills-lock.json`과 비교한다. `plan/skill-changes.ts`는 설정과 안내 줄만 계획하고 skill 파일은 `npx skills`에 맡긴다. CLI의 `remove`는 실패해도 0으로 끝나고 모든 agent 폴더에서 지우므로, 제거는 skill 단위로 하고 먼저 백업하며 실행 뒤 디스크에서 결과를 확인한다. 이 설정에 없는 agent 폴더에 같은 이름이 있으면 거부한다(`otherSkillPaths`). 출처가 다른 같은 이름의 skill은 덮어쓰거나 지우지 않는다(`traceSkill`, `isForeign`). purpose는 `skills`, 외부 작업 kind는 `skill-removal`이다. 두 관리 기능은 `plan/settings-edit.ts`를 함께 쓴다.

권한 규칙(지시서 0013)은 공통 모델 하나를 쓴다(`external/permissions.ts`: 규칙, 임시 내장 묶음, Claude·Codex 어댑터). `plan/permissions.ts`가 묶음·preset 설정·사용자 규칙을 Claude `json-merge`와 Codex 규칙 파일로 바꾼다.

재실행(지시서 0011)은 매번 상태를 읽는다. `collect/project-state.ts`가 미초기화, 중단(미완료 `.harness/plan.json`), 초기화 완료(lock의 `files`·`generated`·`blocks`와 비교하는 읽기 전용 검증), 손상을 구분한다. `plan/stored-plan.ts`는 저장된 계획이고 `apply/session.ts`가 이를 적용하며 항목이 끝날 때마다 결과를 기록하고 미완료 항목만 재시도한다. 강제 종료로 기록하지 못한 쓰기는 파일 내용으로 알아낸다(`settleApplied`). `test/interrupt.test.tsx`(지시서 0014)가 실제 `dist/cli.js`를 종료시키며 모든 중단 지점을 검증한다.

TUI 흐름(지시서 0012)은 `app/`에 있다. `App.tsx`가 단계 상태 기계이며, 다루는 단계는 상태 화면, agent 선택·설치, 출처·preset, 경로·DB, skills, hooks, 권한, 검토, 적용, 결과다. 각 화면은 `app/screens/`에 있다. `app/initialize.ts`는 선택 결과를 React 없이 spec·미리보기·skill 요청·이력 줄로 바꾼다. 부수 효과는 `app/services.ts`를 거치므로 `test/app.test.tsx`는 가짜 agent 확인과 가짜 `npx`로 전체 흐름을 ink-testing-library에서 실행한다. Ctrl+C는 앱이 처리하며(`exitOnCtrlC: false`), 적용 전에는 취소하고 적용 중에는 다음 항목 전에 멈춘다. SIGTERM과 SIGHUP은 `cli.tsx`의 `shutdown` 신호로 같은 경로를 탄다. 수동 설치 명령처럼 앱이 종료 값으로 넘긴 문자열은 TUI가 사라진 뒤 출력한다.


- 이 작업 흐름은 agent-harness-tui로 한 번 초기 설정했으며, 그 도구는 이후 제거되었다. 이제 이 파일들을 다시 생성하거나 검사하는 도구는 없다. 이 문서, `CLAUDE.md`, `.gitignore`, `instructions/agent-db.*` 스크립트는 모두 직접 편집한다.
- `CLAUDE.md`와 `CLAUDE_ko.md`는 영어·한국어 쌍이다. 한쪽을 바꾸면 다른 쪽도 같이 바꾼다.
- `instructions/agent-db.sh`와 `agent-db.ps1`은 각각 bash와 PowerShell용으로 같은 일을 하므로 함께 맞춘다. 모든 명령은 먼저 `reconcile`을 실행해 `completed.log`를 기준으로 `agent.db`의 완료 상태를 맞춘다. 로그 줄은 직접 쓰지 말고 `instruction-complete <uuid> <summary>`로 추가하며, 로그의 날짜·시간 형식은 `timestamp`로 얻는다.
- `paseo.json`은 비어 있는 Paseo 작업 공간 설정(`{}`)이다.

## 경로

- `instructions/`: 진행 중인 작업 지시서.
- `instructions/.completed/<UUID>.md`: 완료된 지시서.
- `instructions/completed.log`: 완료 로그, 추가만 가능.
- `references/`: 참조 문서.
- `.skills/<id>/`: 스킬 원본 패키지. 관련 주제가 나오면 해당 위치의 `SKILL.md`를 읽는다. 여기에 경로를 적는다고 에이전트가 자동으로 찾는 것은 아니다.
- `.output/`: 생성 산출물. 단방향이며 다시 입력으로 읽지 않는다. Git으로 추적하지 않는다.
- `instructions/agent.db`: 백로그(`backlog` 테이블)와 지시서 상태(`instructions` 테이블). Git으로 추적하지 않는다. `bash instructions/agent-db.sh <command>` 또는 `pwsh -File instructions/agent-db.ps1 <command>`로 관리한다(인자 없이 실행하면 명령 목록이 나오며 `sqlite3` CLI가 필요하다). 완료된 지시서의 기준은 `instructions/completed.log`이다. 스크립트는 이 로그에 한 줄을 추가하기만 하고, 데이터베이스는 로그를 따라 맞춘다. 변경자를 기록하려면 `AGENT_DB_ACTOR`를 설정한다. 스키마는 바꾸지 않는다.

## 지시서

- 지시서 하나당 파일 하나: `instructions/NNNN_short-name.md`. `NNNN`은 `0001`부터 시작하는 4자리 순번이다.
- 지시서는 한국어로만 작성하는 Markdown이며 번역하지 않는다. 영어·한국어 쌍은 참조 문서·스킬·지침 문서에만 적용한다.
- 머리말에는 고정된 UUID와 상태(`TODO`, `IN_PROGRESS`, `DONE`)를 적는다:

  ```markdown
  # 0001 — <title>

  > UUID: <uuid>
  > Status: TODO
  ```

- UUID는 독립된 작업 사본 사이에서도 고유해야 한다. `NNNN`과 로그의 줄 순서는 로컬 순서일 뿐이며, 브랜치 전체의 고유 번호나 전역 시간순이 아니다.
- 지시서는 사용자가 명시적으로 완료라고 할 때만 완료다. 에이전트의 응답이나 세션 종료는 완료가 아니다. 완료 시 상태를 `DONE`으로 바꾸고 파일을 `instructions/.completed/<UUID>.md`로 옮긴 뒤 `instructions/completed.log`에 한 줄을 추가한다.
- 로그 형식: `UUID | summary | datetime with offset`. 예: `2026-11-16 14:00:00 +0900`.
- 로그를 비우거나, 고쳐 쓰거나, 순서·번호를 바꾸지 않는다. 병합 충돌이 나면 이력을 몰래 버리지 말고 사용자에게 드러낸다.

## Git

- 추적: `instructions/`(`instructions/.completed/`와 `instructions/completed.log` 포함), `references/`, `.skills/`, 루트 지침 파일.
- 제외: `.output/`, `.claude/skills/`, `instructions/agent.db`, `instructions/agent.db-wal`, `instructions/agent.db-shm`, `instructions/agent.db-journal`. 인증 정보는 추적 파일에 넣지 않는다.

## 스킬

- Claude Code는 `.claude/skills/<id>/`에서 스킬을 찾는다. 원본인 `.skills/<id>/`를 편집한 뒤 `.claude/skills/<id>/`로 직접 복사한다. 이제 둘을 자동으로 맞춰 주는 도구는 없다. 복사본은 Git으로 추적하지 않는다.
- 아직 선택한 스킬이 없다.

이 지침은 정책을 표현할 뿐이며, 파일 시스템·명령 실행 권한을 그 자체로 강제하지 않는다.
