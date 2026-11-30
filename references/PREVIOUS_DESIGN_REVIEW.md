# 기존 저장소와 SPEC 비교

검토일: 2026-11-30
비교 대상: `zerotymer/agent-harness-tui`, `main`의 commit `7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a`
신규 문서: [SPEC v0.4](SPEC.md), [초기 설정 저장소 규격 v1](BUNDLE_SPEC.md)

## 1. 비교 범위와 정정

기존 검토는 Step 1만 대상으로 했다. 이번에는 Step 2·3, 카탈로그·상태 계약, README와 일부 소스도 읽었다. 원격 코드는 실행하지 않았으며 테스트 통과·실제 제품 호환성을 검증한 결과는 아니다.

**진행 지시서를 Git에서 제외하는 정책과 npx skills 연동은 기존 Step 2에도 이미 있다.** 이전 비교의 “기존은 진행 지시서 Git 추적, skills 자체 가져오기”는 Step 1에 한정된 설명이었다. 저장소 전체에 대한 설명으로는 부정확하여 정정한다.

## 2. 주요 기능 비교

| 항목 | 기존 저장소 | 신규 SPEC | 판단 |
|---|---|---|---|
| 시작 화면 | agent 선택·탐지·설치 우선 | 동일 | 계승 |
| 기본 agent | Claude Code·Codex | Claude·Antigravity(Gemini)·Codex·Pi | 확대 |
| 설치 명령 소유자 | 프로젝트 카탈로그 | 도구 내장 어댑터 | 변경 |
| 안내 파일 | agent별 파일과 한국어 쌍 | CLAUDE.md 또는 AGENTS.md | 번역 쌍은 승계하지 않음 |
| 안내 병합 | 공유 파일에 공통 관리 블록 | 공통 정책과 agent별 블록 | 유사 |
| README | 생성 요구를 이번에 확인한 계약에서 찾지 못함 | 프로젝트 README 필수 | 요구 명시 |
| .gitignore | 관리 블록 보존·갱신 | 없으면 생성, 있으면 추가·갱신 | 계승·구체화 |
| 진행 지시서 제외 범위 | 루트 Markdown만 제외, README 예외 | instructions 내부 전체 제외 후 완료 로그·보관 폴더 예외 | 더 넓게 제외 |
| 완료 보관 | UUID 파일과 완료 로그 | 같은 구조, 원본 확장자 유지 | 대체로 계승 |
| 완료 로그 형식 | UUID·요약·시각을 구분자로 기록 | 원래 이름·경로·UUID 등의 JSON Lines 제안 | 호환 안 됨 |
| DB | agent.db: backlog·instructions | agents.db: backlog·agents 제안 | 명칭과 데이터 모델 변경 |
| 산출물 | 기본 .artifacts | 기본 .output | 변경 |
| 추가 경로 | docs·.skills | .scripts | 교체 |
| Skills | npx skills 및 Wiki 가져오기 | npx skills 위임 | Wiki 기능 제외 |
| 참고 문서 | HTTPS 다운로드 구현 있음 | 사용자 다운로드, TUI는 폴더 준비 | 의도적 제외 |
| Hooks | 참고 목록·선택 ID 기록 | 스크립트 배치·실제 설정 등록 | 실질적 확대 |
| 초기 설정 배포 | project.json 또는 내장 default.json, 다운로드 안 함 | 원격/로컬 저장소의 catalog·preset | 신규 배포 규격 |
| 공유 설정 | harness.toml | harness.json | 신규 계약 |
| lock·로컬 상태 | 별도 lock·state·backups | 같은 분리 원칙 | 계승 |
| 초기화 후 작업 | 제한적 추가·지침 갱신·skills 갱신 | 요약·읽기 전용 검증만 허용 | 수정·추가/제거는 후속 백로그 |
| 동적 콘텐츠·MCP | 외부 콘텐츠 서비스 클라이언트 명세 | 요구 없음 | 현재 범위에 포함하지 않음 |
| Step 3 확장 | 모드·worktree·Worktrunk·Docktree 명세 | 초기화 전용 | 현재 범위에 포함하지 않음 |

README 행은 기존 저장소 자체의 README가 없다는 뜻이 아니다. **대상 프로젝트에 README를 생성하는 계약**을 비교한 것이다. 문서상 계획과 구현 여부도 구분해야 한다. 예를 들어 문서 다운로드는 `src/docs.ts`를 확인했고, Step 3 전체가 구현되어 있다고 판단하지 않았다.

근거: [Step 1](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/STEP_1_INITIAL_CREATION.md), [Step 2](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/STEP_2_SETUP_FLOW.md), [기본 카탈로그](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/catalog/default.json), [문서 다운로드 코드](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/src/docs.ts), [Step 3](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/STEP_3_ADDITIONAL_FEATURES.md).

## 3. 신규 SPEC에서 보완할 항목

### 우선 결정할 동작

1. **설치 없이 다음 단계 진행:** 기존은 선택한 agent 중 하나 이상 설치되어야 한다. 신규는 모두 미설치여도 문서 준비가 가능하다. 이 허용은 신규 초안의 설계 선택이며 사용자가 명시적으로 정한 조건은 아니다.
2. **초기화된 프로젝트 재실행 — 후속 확정:** 완료 후에는 읽기 전용 검증만 허용한다. 경로 등 설정 수정과 skills·hooks 추가/제거는 [BACKLOG.md](BACKLOG.md)로 분리했다. 중단·부분 실패만 동일 계획의 미완료 항목을 명시적으로 재시도한다.
3. **Skills 설치 대상 일치:** 네 agent의 선택이 외부 skills CLI 선택에 어떻게 전달되는지 미정이다. 지원하지 않는 대상, 이름 충돌, 전역 범위와 lock 소유권을 정의해야 한다. 기존 옵션을 현재 CLI 계약으로 검증 없이 복사하지 않는다.
4. **Hook 실행 계약:** 신규는 실제 실행 가능한 hook을 설치하므로 이벤트별 입력·출력, 시간 제한, 종료 코드, 실패 시 차단 여부, 실행 순서·재귀 방지를 명세해야 한다. 세션 종료를 작업 완료로 간주하지 않는 조건도 필요하다.
5. **DB·완료 기록 책임:** agents.db 스키마, 상태 기록 주체, 완료 로그의 기준 데이터 역할, 명시적 완료 절차를 확정해야 한다. 기존 DB 스키마와 관리 스크립트를 그대로 사용할 수 없다.

설치 진행 조건과 기존 재실행 범위는 [Step 2](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/STEP_2_SETUP_FLOW.md), hook 설계의 참고 항목은 [Step 3 §4](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/STEP_3_ADDITIONAL_FEATURES.md)에 근거한다. 이 목록은 구현 요구 추가가 아니라 비교를 통해 확인한 결정 과제다.

### 구현 계약의 구체성

| 항목 | 기존에서 확인한 구체성 | 신규 보완 제안 |
|---|---|---|
| 동시 적용 | .harness/apply.lock | 두 TUI 동시 실행 차단·중단된 lock 처리 |
| 관리 블록 | 정확한 마커·중복/중첩 거부·개행 정규화 | Markdown 마커와 해시 계산 계약 |
| 기존 파일 | 블록 밖 바이트 보존, BOM·CRLF 처리 | 보존 수준과 마지막 개행 정책 |
| 실패 복구 | 적용 ID별 백업·성공 상태 기록 | 파일 적용과 외부 설치의 성공 단위·복구 범위 |
| 설정 파싱 | 실제 필드·형식·버전 계약 | harness.json·lock·state의 완전한 JSON Schema |
| Agent 탐지 | 5초 제한·병렬 탐지 코드 | 확인 실패 구분 외에 제한값·취소·출력 크기 |
| Windows 명령 | PATHEXT와 cmd/bat 별도 처리 | 쉘 미사용 원칙과 Windows 래퍼 처리의 일관성 |
| 터미널 | 종료·실패 후 복원 | SSH·resize·외부 명령 복귀 검증 |
| 실행 기반 | TypeScript·Ink, Node 버전 확정 | 기술 제안에서 지원 조합 확정으로 전환 |

근거: [상태 계약](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/HARNESS_STATE_CONTRACT.md), [카탈로그 계약](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/references/HARNESS_CATALOG_CONTRACT.md), [agent 탐지 코드](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/src/agents.ts), [package.json](https://github.com/zerotymer/agent-harness-tui/blob/7dd3afd609fdbf95cddcb4f2175b0e7f66aacc6a/package.json).

## 4. 신규 문서 내부에서 정리할 표현

- 지원 agent 선정 표현은 확정된 네 agent의 지원 버전·이벤트 검증으로 수정했다.
- 네트워크 없는 초기화는 agent·skills 설치를 건너뛰고 내장/로컬 preset을 사용하는 조건으로 명시했다.
- 경로별 비활성화를 지원하면서 manifest는 네 경로를 필수 문자열로 요구한다. 기본값 선언과 최종 활성화 상태를 구분하고 비활성 경로의 안내·hook 의존성 처리도 정의해야 한다.
- 비교 문서의 터미널 복원 요구를 SPEC 본문·완료 기준에도 명확히 반영할 필요가 있다.

## 5. 재작성 방향 평가

신규 SPEC은 기존 초기화 흐름을 유지하면서 **설정 배포를 preset 저장소 규격으로 분리**하고, 네 agent 지원과 실제 hook 설치를 추가하는 재설계다. 문서 다운로드·Wiki·동적 콘텐츠·운영 확장을 제외해 범위는 줄였지만 hook 실행과 preset 배포는 새 구현이 필요하다.

비교 결과만으로 본문 요구를 추가하거나 기존 동작을 자동 승계하지 않았다. 재사용 후보는 경로 검증·관리 블록·충돌 검사·백업 원칙이며, 실제 코드를 가져오기 전에는 라이선스와 새 계약에 대한 적합성을 별도로 확인한다. 기존 package.json의 UNLICENSED·private 선언을 확인했으므로 공개 사용 허가가 있다고 가정하지 않는다.

후속 사용자 확정에 따라 재실행 제한을 SPEC v0.4에 반영하고 변경 기능을 백로그로 분리했다. 나머지 비교상의 보완 과제는 별도 결정 사항으로 유지한다.

## 6. SPEC v0.5 후속 결정

위 비교는 SPEC v0.4 기준이다. 이후 사용자 결정으로 [SPEC v0.5](SPEC.md)와 [BUNDLE_SPEC](BUNDLE_SPEC.md)에 다음을 반영했다. §2 표의 "신규 SPEC" 열 중 아래 항목은 이 내용으로 대체한다.

| 항목 | v0.5 결정 |
|---|---|
| 설치 없이 진행(§3 과제 1) | agent 선택은 필수가 아니다. agent가 없거나 설치된 agent가 없으면 경로 선택만 허용하고 나머지는 잠그며, 지시서 규칙은 항상 생성하는 `instructions/README.md`(Git 포함)로 전달한다. 하나 이상 설치되어 있으면 미설치 선택 agent는 설치 후 진행한다. |
| 경로 | `instructions` 필수, `references`·`.output`·`.scripts` 선택이며 서로 의존하지 않는다. DB는 선택이다. |
| 지시서·완료 로그 | `NNNN_TITLE.md`(0000부터, 머리말에 UUID) → 완료 시 `.completed/<UUID>.md`. `completed.log`는 `순번 \| UUID \| 제목 \| 상태 \| 변경일`이며 상태는 항상 `DONE`. JSON Lines 제안은 폐기. |
| DB 책임(§3 과제 5) | 도구는 초기 생성과 안내만 맡고 갱신은 로컬 agent가 한다. 최종 스키마는 추후 공유되는 생성 스크립트를 따른다. |
| Hook(§3 과제 4 일부) | hook 스크립트는 agent 설정이 참조하는 위치에 두며 `.scripts`와 무관하다. 배치 위치와 실행 계약은 미정. |
| lock·로컬 상태 | 저장 상태를 최소화하고 실행 시 현재 상태를 읽는다. lock은 출처·리비전·해시만, `.harness/`는 skills·hooks 설치 이력과 재시도 계획을 둔다. |
| 부분 실패 재시도 | 저장된 동일 계획 재실행을 유지하고 검증은 [BACKLOG.md](BACKLOG.md) B-004로 분리. |
| Git 제외 항목 | DB·산출물·`.harness/`가 clone 환경에 없는 것은 의도한 동작이며, DB는 로컬 agent가 안내에 따라 생성한다. |

§4의 "경로별 비활성화와 manifest 필수 경로" 항목은 manifest에서 `instructions`만 필수로 바꾸어 해소했다. §3 과제 3(skills 설치 대상 일치)과 과제 4의 hook 실행 계약은 여전히 미결정이다.
