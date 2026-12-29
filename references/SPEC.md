# Agent Harness Initializer 초기 SPEC

상태: 초안
버전: 0.6
작성일: 2026-11-30
프로젝트명: Agent Harness Initializer (npm 패키지 `agent-harness-initializer`)

## 1. 목적

프로젝트에서 사용할 agent harness의 디렉터리, 작업 상태 저장소, skills와 hooks를 TUI로 초기 설정한다. 참고 문서는 사용자가 직접 다운로드하고, TUI는 보관 경로만 준비한다. 사용자는 `npx skills`처럼 필요할 때 명령을 호출하고, 선택한 설정을 적용한 뒤 프로그램을 종료한다.

지시서와 산출물은 로컬에서 관리하고, 완료된 지시서·완료 기록·참고 문서·스크립트는 Git으로 공유할 수 있는 기본 구성을 제공한다. 실행 중인 에이전트를 관리하는 상주 프로그램은 만들지 않는다. 초기 설정 이후의 작업 상태와 DB는 로컬 agent가 안내 문서에 따라 관리한다.

## 2. 범위

### 초기 버전에 포함

- 패키지를 설치하지 않고 `npx`로 실행하는 TUI 진입점.
- 첫 단계에서 Claude, Antigravity(Gemini), Codex, Pi 다중 선택 및 설치 상태 확인·설치.
- 선택한 agent에 맞는 `CLAUDE.md` 또는 `AGENTS.md`와 프로젝트 `README.md` 생성.
- 대상 프로젝트 확인 및 생성 경로 이름 변경.
- 디렉터리 생성, `.gitignore` 설정, 선택적 SQLite3 데이터베이스 초기화.
- 외부 `npx skills` 명령을 호출하는 선택적 skills 설치.
- 지원하는 agent별 hook 설정 등록.
- references 보관 경로 준비. 문서 다운로드와 배치는 사용자가 직접 수행.
- Git 저장소 또는 로컬 디렉터리의 표준 초기 설정 묶음 조회·선택·적용.
- 적용 전 변경 내역 표시, 기존 파일 충돌 처리, 재실행 시 중복 방지.
- 적용 결과 및 실패 항목 보고.

### 제외

- 상주 서버, 에이전트 실행·스케줄링·상태 모니터링 TUI.
- 백로그를 편집하는 별도 업무 관리 제품. 초기 생성 이후 DB 갱신은 로컬 agent의 책임이다.
- skills 설치 기능의 자체 재구현.
- 초기 설정 완료 후 경로·agent・preset・DB 옵션 등 기존 설정 수정.
- 초기 설정 완료 후 skills·hooks 갱신. 추가/제거는 제공한다(§7, §8). 후속 범위는 [BACKLOG.md](BACKLOG.md)에 기록한다.
- 초기 설정 이후의 자동 업데이트 및 주기적 문서 동기화.
- 참고 문서 카탈로그, 문서 다운로드·압축 해제·자동 배치.
- 기존 agent-harness-tui 설정과 DB의 자동 마이그레이션.
- Git 저장소 생성, 커밋 및 push 자동 실행.

## 3. 주요 사용 흐름

1. 미초기화 프로젝트에서 명령을 실행하면 **첫 화면에 agent 선택**을 표시한다. Claude, Antigravity(Gemini), Codex, Pi 중 사용할 agent를 선택한다. agent 선택은 필수가 아니다. 현재 작업 디렉터리와 설정 출처는 헤더에 표시하며 별도 루트·preset 선택 화면을 먼저 띄우지 않는다.
2. 선택한 agent의 설치 여부와 버전을 확인한다. 설치된 agent가 하나 이상이면, 선택했지만 설치되지 않은 agent는 설치하고 다시 확인한 뒤 진행한다. 설치에 실패하면 재시도하거나 해당 agent의 선택을 해제해야 다음 단계로 넘어간다.
3. 도구에 포함된 기본 preset, 내장 기본값, 초기 설정 저장소 또는 로컬 묶음을 선택한다. 생성할 항목과 경로를 조정한다. preset은 앞서 선택한 agent를 임의로 변경하지 않는다.
4. 설치할 skills와 hooks를 선택한다. 외부 설치 항목은 건너뛸 수 있다. references는 보관 경로만 선택한다.
5. agent 안내 파일·README·디렉터리·DB·Git 규칙 등 프로젝트 변경 계획과 충돌을 검토한다.
6. 적용하면 로컬 구조, 기본 문서와 선택한 DB를 초기화하고 선택한 skills·hooks 설치를 수행한다.
7. 항목별 성공·실패·건너뜀, agent 설치 상태, 결과 경로와 재시도 방법을 표시하고 종료한다. 참고 문서는 사용자가 직접 다운로드하여 references 경로에 배치한다.

초기 설정이 완료된 프로젝트를 다시 실행하면 상태 요약과 읽기 전용 검증을 제공한다. 사용자가 요청하면 hook을 추가·비활성화·삭제하고(§8) skill을 추가·제거할 수 있다(§7). 경로 설정 화면, agent 설치, 문서 갱신은 제공하지 않는다.

프로젝트 적용 전 취소하면 프로젝트 파일을 변경하지 않는다. 단, 앞 단계에서 사용자가 실행한 agent 설치는 이미 시스템 또는 사용자 환경을 변경했을 수 있으므로 결과에 별도로 표시한다. 적용 도중 취소하거나 실패하면 완료된 항목과 미완료 항목을 구분한다. 외부 설치 명령의 변경 사항까지 전부 되돌릴 수 있다고 보장하지 않는다.

### agent가 없는 경우

agent를 선택하지 않았거나 선택한 agent가 확인 결과 하나도 설치되지 않았으면 **경로 선택만** 허용한다.

- preset 선택, skills·hooks 선택, DB 생성, agent 안내 파일(`CLAUDE.md`·`AGENTS.md`)과 프로젝트 `README.md` 생성은 잠근다. 잠긴 항목은 이유와 함께 표시한다.
- 적용 결과는 선택한 디렉터리, 빈 디렉터리 보존 파일, `instructions/README.md`(§6)와 `.gitignore` 관리 블록에 한정한다. agent 안내 파일이 없으므로 지시서 규칙은 `instructions/README.md`만으로 전달한다.
- 설치된 agent가 하나 이상이면 일반 흐름을 따른다. 선택한 나머지 agent는 진행 전에 모두 설치·확인되어야 한다(흐름 2단계). 설치되지 않은 agent를 선택한 채로 안내 파일을 생성하지 않는다.

### Agent 선택·설치 확인

| 표시 이름 | 어댑터 ID | 프로젝트 기본 안내 파일 |
|---|---|---|
| Claude | `claude` | `CLAUDE.md` |
| Antigravity(Gemini) | `antigravity` | `AGENTS.md` |
| Codex | `codex` | `AGENTS.md` |
| Pi | `pi` | `AGENTS.md` |

- 네 agent 모두 초기 버전의 선택·설치 확인 대상이다. Antigravity는 이 제품을 뜻하며 Gemini CLI를 별도 제품으로 자동 설치하지 않는다.
- agent 어댑터가 OS별 공식 설치 방법, 실행 파일 탐색, 제한 시간 내 버전 확인, 지원 버전, hook 설정 위치와 형식을 정의한다. 실행 파일을 찾는 것만으로 정상 설치를 확정하지 않는다.
- 각 행에 `확인 중`, `설치됨`, `미설치`, `확인 실패`, `미지원 환경`을 구분해 표시한다. 확인 실패는 무조건 재설치하지 않고 오류와 수동 경로 지정·재확인을 제공한다.
- 자동 설치는 npm으로만 하며 각 agent의 공식 npm 패키지를 사용한다(§13). 설치를 선택하면 패키지, 대상 버전, 설치 범위와 실행 명령을 보여준 후 실행한다.
- 모든 agent에 수동 설치를 제공한다. 공식 npm 패키지가 없는 agent는 수동 설치만 가능하다. 수동 설치는 OS에 맞는 공식 설치 명령(`curl … | bash`, Windows는 PowerShell `irm … | iex`) 한 줄을 클립보드에 복사하고 TUI를 종료한다. 도구는 이 명령을 직접 실행하지 않는다.
  - 클립보드는 OS 도구(macOS `pbcopy`, Windows·WSL `clip.exe`, Linux `wl-copy`·`xclip`·`xsel`)로 복사하고, 없으면 터미널 OSC 52 요청으로 대신한다. 복사 여부와 관계없이 종료 후 명령을 화면에 출력한다.
  - 종료 안내에는 실행할 셸, 명령, 설치 확인 방법(`<실행 파일> --version`), 재실행 명령(§10의 실행 주소)과 프로젝트 파일이 변경되지 않았다는 사실을 표시한다.
  - agent 선택은 프로젝트 적용 전 단계이므로 종료해도 되돌릴 변경이 없다. 재실행하면 agent 설치 여부를 처음부터 다시 확인한다. 설치 후 검증에 실패하면 성공으로 표시하지 않는다. 기존 agent를 자동 업데이트하지 않는다.
- 자동 설치를 지원하지 않는 OS·배포 형태는 공식 수동 설치 안내와 재확인을 제공한다. 관리자 권한이나 브라우저가 필요한 설치는 해당 실행 환경에 맞게 안내한다.
- 로그인·구독·API 키 준비는 설치 여부와 별도로 표시한다. 사용자 대신 자격증명을 생성하거나 설치 확인을 위해 유료 모델 호출을 하지 않는다.
- agent 설치는 도구 내장 어댑터가 담당한다. 외부 preset은 agent 설치 명령을 주입할 수 없다.

### 최초 안내 파일과 README

- 설치·확인을 마친 선택 agent에 따라 표의 기본 안내 파일을 프로젝트 루트에 생성한다. Claude만 선택하면 `CLAUDE.md`, 다른 agent만 선택하면 `AGENTS.md`, 함께 선택하면 두 파일을 생성한다.
- 여러 agent가 `AGENTS.md`를 공유하면 공통 정책을 한 번만 생성한다. 각 agent의 추가 안내는 식별되는 관리 블록으로 구분한다. 두 파일의 경로·완료 규약·Git 정책은 같은 설정에서 생성한다.
- preset 안내 템플릿이 없어도 내장 템플릿으로 반드시 생성한다. 내용은 디렉터리 의미, 지시서 규약은 `instructions/README.md`를 따르라는 안내(§6), DB 위치와 관리 책임, 참고 문서의 수동 배치, 산출물 정책과 설치한 skills·hooks 위치를 포함한다. 생성하지 않은 선택 경로와 DB는 안내에 넣지 않는다.
- `README.md`도 preset 유무와 무관하게 생성한다. 선택한 agent, 준비한 경로와 Git 정책, 사용 시작 방법, 설치 미완료 항목, 참고 문서 수동 배치 방법을 설명한다. 프로젝트의 기술 스택이나 실행 명령을 임의로 지어내지 않는다.
- 기존 `CLAUDE.md`, `AGENTS.md`, `README.md`는 원문을 보존하고 관리 블록만 추가·갱신한다. 도구 블록이 없으면 끝에 추가하며 잘못된 마커나 사용자 수정 충돌은 검토 대상으로 표시한다. 기존 문서 전체를 교체하지 않는다.
- 위 안내 파일과 README는 Git 관리 대상이다. 숨김 파일이나 symlink로 대체하지 않는다.

## 4. 디렉터리와 Git 정책

기본 생성 구조는 다음과 같다. `instructions`는 필수이고 `references`, `.output`, `.scripts`는 선택이다. 각 경로의 이름은 변경할 수 있다. 선택 경로 세 개는 서로, 그리고 hook·DB와 의존 관계가 없다.

```text
project/
├── CLAUDE.md              # Claude 선택 시 생성: Git 포함
├── AGENTS.md              # Antigravity·Codex·Pi 선택 시 생성: Git 포함
├── README.md              # 사용 안내: Git 포함
├── .gitignore             # 기존 파일에 규칙 추가, 없으면 생성
├── harness.json           # 공유 설정: Git 포함
├── harness.lock.json      # 설치 출처·리비전·해시: Git 포함
├── .harness/              # 로컬 설치 이력·적용 계획: Git 제외
├── instructions/          # 필수. 진행 중인 지시서: Git 제외
│   ├── README.md          # 지시서 폴더·하위 파일 규칙: Git 포함, 항상 생성
│   ├── completed.log      # 완료 기록: Git 포함
│   ├── .completed/        # 완료된 지시서: Git 포함, 숨김 디렉터리
│   └── agents.db          # 선택. SQLite3 백로그·에이전트 상태: Git 제외
├── references/            # 선택. 참고 문서: Git 포함
├── .output/               # 선택. 산출물: Git 제외
└── .scripts/              # 선택. 스크립트: Git 포함
```

`instructions` 자체를 완전히 제외하면 하위 파일을 다시 포함할 수 없으므로, 디렉터리 내부 항목을 제외하고 예외를 둔다. DB와 SQLite 보조 파일은 `/instructions/*`에 포함되어 제외된다. 기본 경로에서 모든 선택 경로를 생성할 때의 규칙은 다음과 같다.

```gitignore
# BEGIN agent-harness-initializer
/instructions/*
!/instructions/README.md
!/instructions/completed.log
!/instructions/.completed/
!/instructions/.completed/**
/.output/
/.harness/
# END agent-harness-initializer
```

- 경로를 변경하면 실제 선택 경로로 규칙을 생성한다. 생성하지 않은 선택 경로의 규칙은 넣지 않는다. Git 패턴의 특수문자는 올바르게 이스케이프하거나 지원하지 않는 이름임을 입력 단계에서 안내한다.
- `.gitignore`가 없으면 프로젝트 루트에 새로 생성한다. 있으면 기존 내용을 보존하고 도구 소유 블록이 없을 때 끝에 추가하며, 있으면 그 블록만 갱신한다. 파일 끝에 개행이 없으면 규칙이 이어 붙지 않도록 구분한다. 상위 규칙과 `.git/info/exclude` 등으로 포함 대상이 무시되는 경우 충돌을 표시한다.
- 이미 추적 중인 파일은 ignore 규칙만으로 추적 해제되지 않는다. 해당 상태를 결과에 표시하며 인덱스를 자동 변경하지 않는다.
- Git은 빈 디렉터리를 보관하지 않으므로 `.completed`와, 생성한 경우의 `references`, `.scripts`가 비어 있으면 `.gitkeep`을 생성한다.
- Git 저장소가 없어도 구조와 규칙 파일을 생성할 수 있다. 이 경우 Git 포함 여부 검증을 수행하지 못했음을 표시한다.
- 경로는 대상 프로젝트 내부의 상대 경로로 제한한다. 상위 경로 이탈, 심볼릭 링크를 통한 외부 쓰기, 서로 중첩되거나 동일한 대상 경로는 거부한다.
- Git에서 제외한 DB·산출물·`.harness/`가 clone한 환경에 없는 것은 의도한 동작이다. DB가 없으면 로컬 agent가 안내 문서에 따라 생성한다.

## 5. 초기화와 재실행

- `instructions`는 항상 생성한다. references, 산출물, scripts 경로는 독립적으로 선택한다. DB는 instructions의 하위 선택 항목이다.
- 기존 디렉터리와 사용자 파일은 보존한다. 새 파일과 충돌하면 덮어쓰기·건너뛰기를 선택할 수 있고, 덮어쓰기는 변경 내용을 확인한 후 수행한다.
- 기존 DB의 데이터와 `completed.log` 내용을 초기화하지 않는다. 호환하지 않는 DB는 변경하지 않고 실패 원인을 표시한다.
- 최초 설정 중에만 경로와 항목 선택을 조정할 수 있다. 초기 설정 완료 후에는 hooks(§8)를 뺀 경로·agent·preset·DB 옵션과 설치 구성을 수정할 수 없다.
- 완료된 프로젝트의 재실행은 사용자가 hook 변경을 검토하고 적용하지 않는 한 요약과 읽기 전용 검증만 수행한다. 파일·설정·DB·로그·설치 상태를 변경하거나 누락 파일을 자동 복구하지 않는다.
- 초기화 중단·부분 실패는 `.harness/`에 저장된 동일 계획으로 미완료 항목만 명시적으로 재시도할 수 있다. 경로나 선택을 바꾸는 재설정은 허용하지 않는다. 성공 항목을 다시 실행하지 않으며 결과가 불명확한 외부 설치는 재실행 전에 확인한다. 강제 종료로 결과를 저장하지 못한 로컬 항목은 현재 파일이 계획의 결과와 같으면 다시 쓰지 않고 완료로 기록하며, 계획 이후 사용자가 바꾼 파일은 재시도 전에 표시하고 덮어쓰지 않는다. 적용 중 SIGTERM·SIGHUP을 받으면 다음 항목 전에 멈춘다. 이 방식의 검증과 남은 제약은 [BACKLOG.md](BACKLOG.md) B-004에 기록한다.
- 완료 여부는 계획된 항목의 결과로 구분한다. 선택한 설치가 실패한 상태를 완료로 처리하지 않는다.
- agent가 없어 경로만 적용한 경우(§3)에는 `harness.json`을 생성하지 않는다. 이후 agent를 설치하고 다시 실행하면 미초기화 프로젝트로 취급한다.
- 향후 경로 변경은 [BACKLOG.md](BACKLOG.md)의 별도 기능으로 구현한다.

### 설정과 상태 파일

상태는 가능한 한 저장하지 않고 **실행할 때 현재 파일·설정·설치 상태를 읽어 판단**한다.

| 파일 | 내용 | Git |
|---|---|---|
| `harness.json` | 선택한 소스·preset, 최종 경로·DB·agent·skills·hooks 선택 | 포함 |
| `harness.lock.json` | 해석된 설치 출처·리비전·manifest와 설치 파일 해시 | 포함 |
| `.harness/` | 도구가 설치한 skills·hooks 등의 설치 이력, 중단 시 재시도할 적용 계획, 복구 사본 | 제외 |

- 각 파일은 스키마 버전을 가진다. 비밀값, 절대 경로와 설치 결과 같은 머신별 상태를 공유 파일에 저장하지 않는다.
- `.harness/`의 설치 이력은 추가만 한다. 이력은 clone한 환경에 없으므로 hook 제거(§8)는 공유되는 lock으로 도구가 설치한 대상을 찾고, 등록 여부는 그 시점의 agent 설정 파일을 다시 읽어 확정한다. 이력만으로 파일 존재나 설치 성공을 단정하지 않는다.
- 다른 환경에서 clone하여 `.harness/`가 없더라도 기존 파일의 덮어쓰기를 허용한 것으로 간주하지 않는다.

상세 규격은 [BUNDLE_SPEC.md](BUNDLE_SPEC.md)를 따른다.

## 6. 지시서와 데이터베이스

### 지시서 폴더 규칙 문서

`instructions/README.md`는 instructions가 필수이므로 agent 유무와 관계없이 항상 생성하며 Git으로 공유한다. 사람과 모든 agent가 읽는 지시서 규칙의 기준 문서다.

- 내용: instructions 폴더의 용도, 아래 지시서 작성·완료 규약, `.completed/`와 `completed.log`의 의미와 형식, 하위 파일별 Git 포함·제외 정책, DB를 생성한 경우 그 위치와 관리 책임.
- 선택 경로·DB 등 실제 생성한 항목만 기록한다.
- 이 파일은 지시서가 아니므로 `NNNN_` 순번 규칙과 완료 처리 대상에서 제외한다.
- 기존 `instructions/README.md`가 있으면 원문을 보존하고 관리 블록만 추가·갱신한다(§3 안내 파일 규칙과 같음).

### 지시서 작성·완료 규약

- 지시서는 `instructions/NNNN_TITLE.md`로 생성한다. `NNNN`은 `0000`부터 시작하는 4자리 순번이다. 순번은 작업 사본 안의 로컬 순서이며 브랜치 사이의 전역 번호가 아니다.
- 생성 시 머리말에 UUID를 기록한다. UUID는 독립된 작업 사본 사이에서도 고유해야 한다.
- 완료하면 파일 이름을 `<UUID>.md`로 바꾸어 `instructions/.completed/`로 이동하고 `completed.log`에 한 줄을 추가한다.
- 진행 중인 지시서와 그 상태는 로컬 정보이다. `completed.log`는 Git으로 공유하는 완료 기록이므로 상태 값은 항상 `DONE`이다.

`completed.log` 형식:

```text
순번 | UUID | 제목 | 상태 | 변경일
0000 | 550e8400-e29b-41d4-a716-446655440000 | 초기 구조 정리 | DONE | 2026-11-30 12:00:00 +0900
```

- 한 줄에 지시서 하나를 기록하며 추가만 한다. 기존 줄을 수정·삭제·재정렬하지 않는다.
- 제목은 agent가 작성하는 한 줄 텍스트이다. `|`와 줄바꿈을 넣지 않는 책임은 기록하는 agent에 있으며 도구는 이를 이스케이프하지 않는다.
- 변경일은 시간대 오프셋을 포함한 로컬 시각이다.

초기화 도구는 작업 완료 여부를 판정하지 않는다. 위 규약은 `instructions/README.md`와 agent 안내 파일로 전달하며, 실제 생성·완료 처리는 로컬 agent가 수행한다. 완료 처리 스크립트는 기본 preset `basic`이 `complete-instruction.mjs`로 제공한다(지시서 0017). 쓰기 전에 중복 완료와 UUID 충돌을 확인하고, 로그를 먼저 추가한 뒤 파일을 옮기며, 그 사이에 중단되면 같은 명령을 다시 실행해 이동만 마친다. 사용자가 완료를 확인한 뒤 agent나 사용자가 실행한다. 백로그 DB에는 지시서와 연결된 필드가 없어 바꾸지 않는다.

### SQLite3 데이터베이스

DB 생성은 선택이다. 도구는 빈 DB와 초기 스키마를 생성하고 안내 문서에 위치와 관리 규칙을 기록하는 데까지만 책임진다. 이후 상태 갱신은 로컬 agent가 수행한다. 최종 스키마와 생성 방식은 추후 공유되는 DB 생성 스크립트를 따른다. 그 전까지는 아래 임시 스키마를 사용한다(지시서 0005).

| 테이블 | 용도 | 필드 |
|---|---|---|
| `backlog` | 단순 백로그 | `seq`(순번, 정수 기본 키), `title`(제목), `content`(내용), `status`(상태) |

- 스키마 버전은 `PRAGMA user_version`(현재 `1`)으로 확인한다. 버전이나 필수 열이 맞지 않거나 SQLite 파일이 아니면 변경하지 않고 원인을 표시하며, 사용자는 건너뛰기만 선택할 수 있다.
- 상태 값은 `pending`, `in_progress`, `completed`를 안내하며 스키마로 강제하지 않는다.
- 기존 호환 DB는 데이터와 파일을 그대로 유지한다.
- `instructions/README.md`에 스키마 SQL을 기록하여 clone 환경처럼 DB가 없을 때 로컬 agent가 다시 만들 수 있게 한다.
- DB 파일과 SQLite 보조 파일은 Git에서 제외한다.

## 7. Skills 설치

- 사용자가 선택한 skills 설치를 외부 `npx skills` 명령으로 위임한다.
- 설치 소스, 대상 agent와 설치 범위를 선택하고 실제 실행할 명령을 미리 보여준다. 기본 범위는 대상 프로젝트이며 전역 설치는 명시적으로 선택한 경우에만 수행한다.
- 지원 버전의 실제 skills CLI 계약을 확인하여 인자를 구성한다. 이 SPEC에서는 아직 확인하지 않은 하위 명령이나 옵션을 확정하지 않는다.
- 대상 루트를 작업 디렉터리로 지정하고 명령과 인자를 분리하여 실행한다. 문자열을 셸 명령으로 조합하지 않는다.
- 외부 CLI가 대화형 입력을 요구하면 터미널 제어를 넘기고 종료 후 TUI로 복귀한다. 중첩된 TUI가 입력을 가로채지 않도록 한다.
- Node.js·npx 부재, 네트워크 오류, 사용자 취소, 외부 명령 실패를 구분한다. 실패해도 이미 완료된 로컬 초기화 결과는 유지한다.
- 설치하거나 제거한 skill은 `.harness/` 설치 이력에 기록한다.
- 같은 이름의 skill이 이미 있고 출처가 다르거나 `skills-lock.json`에 없으면 사용자 것으로 보고 설치하지 않는다. 최초 설정에도 적용한다.

### 초기 설정 완료 후 변경 (지시서 0020)

- 상태 화면에서 사용자가 요청할 때만 제공한다. 설정 파일과 안내 문서는 최초 설정과 같은 검토·백업·재시도 절차로 바꾸고, skill 파일과 `skills-lock.json`은 외부 CLI만 바꾼다.
- lock의 `skills`에 있는 항목만 제거 대상으로 표시한다. 제거는 skill 단위이며 모든 agent에서 함께 제거한다.
- CLI가 다른 agent 폴더의 같은 이름까지 지우므로, 이 설정에 없는 agent 폴더에 같은 이름이 있으면 제거하지 않고 이유를 표시한다. 실행 직전에도 다시 확인한다. 다른 항목이 함께 쓰는 이름과 사용자 것으로 보이는 같은 이름은 목록에서만 빼고 파일을 남긴다.
- 제거 전에 skill 폴더를 `.harness/backups/`에 복사한다. 설치 후 수정된 skill은 검토 화면에 표시하며, 그 위에 다시 설치하지 않는다.
- CLI의 종료 코드 대신 실행 뒤의 폴더와 `skills-lock.json`으로 제거 결과를 판정한다. 남은 것이 있으면 실패로 두고 재시도한다.
- 제거와 재설치에는 preset이 필요 없다. 새 항목 추가에는 hook과 같은 방식으로 preset을 다시 읽는다.
- 실패하거나 취소한 외부 작업은 재시도 화면에서 포기할 수 있다. 이미 바꾼 설정 파일은 되돌리지 않는다.

## 8. Hook 설치

- agent 어댑터가 지원 이벤트, 설정 파일 위치, 등록 형식과 지원 버전을 정의한다. 지원하지 않는 agent에는 임의 형식의 설정을 쓰지 않는다.
- hook은 각 agent의 설정 파일(예: settings)에 등록하며, 실행할 스크립트는 그 설정이 참조하는 위치에 둔다. 스크립트 배치 위치는 아직 정하지 않았으며 `.scripts` 경로에 의존하지 않는다.
- 사용자가 hook의 목적, 이벤트, 실행 스크립트, 설정 변경 내용을 확인하고 선택한다.
- 경로에 공백이나 한글이 있어도 실행 가능해야 한다.
- 기존 hook을 보존하고 안정적인 식별자로 중복 등록을 방지한다. 설정 변경은 임시 파일 검증 후 교체하며 기존 파일은 복구할 수 있어야 한다.
- 다운로드한 hook 코드는 설치 과정에서 자동 실행하지 않는다. agent 이벤트에서 실행되는 시점과 효과를 안내한다.
- 등록하거나 제거한 hook은 `.harness/` 설치 이력에 기록한다.

### 초기 설정 완료 후 변경 (지시서 0019)

- 상태 화면에서 사용자가 요청할 때만 제공한다. 바꿀 내용은 최초 설정과 같은 검토·백업·재시도 절차를 거친다.
- 비활성화는 agent 설정의 등록만 지우고 스크립트를 남긴다. 삭제는 등록과 스크립트를 지운다. 실행기는 그 agent의 마지막 스크립트를 삭제할 때만 함께 지운다.
- lock에 기록되고 어댑터가 정한 위치에 있는 파일만 도구 소유로 본다. 수정된 스크립트는 사용자가 확인해야 지우고, 같은 설정 파일의 다른 등록이 쓰는 스크립트와 실행기는 남긴다.
- 비활성화와 삭제에는 preset이 필요 없다. 추가와 다시 켜기에는 처음 설정한 preset을 다시 읽는다. Git은 lock의 commit을 가져오고, 로컬 묶음은 사용자가 폴더를 입력한다. 이미 설치한 스크립트와 실행기는 갱신하지 않는다.
- 안내 파일에서는 관리 블록의 hook 목록 줄만 고치고 `harness.json`과 lock을 맞춘다. lock이 없거나 agent 설정 파일을 읽을 수 없으면 이유를 표시하고 변경하지 않는다.

초기 hook 후보는 지시서 처리 안내, 작업 시작 시 상태 기록, 작업 완료 시 보관 처리 호출이다. 실제 제공 목록과 자동 완료 판정 여부는 네 agent의 지원 버전·이벤트 검증 후 확정한다. 이벤트 이름은 agent마다 다르며 공통으로 존재한다고 가정하지 않는다.

## 9. References와 초기 설정 묶음

### 참고 문서는 사용자 직접 다운로드

- references 경로를 선택한 경우 TUI는 디렉터리와 빈 디렉터리 보존 파일만 생성한다.
- 사용자가 웹·Git 등 원하는 방식으로 문서를 직접 다운로드하여 배치한다.
- TUI는 문서 목록 조회, 다운로드, 압축 해제, 파일 복사, 버전 고정과 동기화를 수행하지 않는다.
- 설정 묶음에 참고 문서 안내 URL이 있으면 설명으로 표시할 수 있으나 자동으로 가져오지 않는다.
- 사용자가 배치한 기존 참고 문서는 보존하고 Git 포함 정책만 확인한다.

### 초기 설정은 저장소 규격으로 배포

skills 저장소에서 필요한 항목을 골라 설치하는 경험을 초기 설정에도 적용한다. 배포 단위는 **preset**이며 디렉터리 기본값, skills 설치 선언, hooks, 스크립트와 선택적 에이전트 안내 템플릿을 묶는다. 참고 문서 본문은 포함하지 않는다.

- 하나의 저장소가 여러 preset을 제공한다. 루트 카탈로그에서 목록·설명·지원 agent를 조회하고 선택한다.
- 원격 Git 저장소 URL과 로컬 디렉터리를 지원한다. 소스 ref를 실제 commit으로 해석하고 lock에 고정한다.
- manifest는 선언형 데이터이다. 임의 설치 명령이나 `postinstall` 실행을 허용하지 않는다. skills는 기존 `npx skills` 연동으로, hooks는 agent 어댑터로 처리한다.
- preset 기본값 위에 사용자의 경로·설치 선택을 적용한다. 하나의 초기화에서 하나의 preset을 사용하며 여러 preset의 합성은 초기 범위에서 제외한다.
- 지원하지 않는 규격 버전, 누락된 파일, 경로 이탈과 중복 식별자는 적용 전에 거부한다.
- 저장소를 가져오는 과정에서 포함된 코드를 실행하지 않는다. hook 스크립트는 설치 후 해당 agent 이벤트에서 실행된다.

필드, 저장소 레이아웃, 예시와 검증 규칙은 [BUNDLE_SPEC.md](BUNDLE_SPEC.md)에 정의한다.

## 10. 구현 방향과 실행 조건

### 확정한 기술 기반 (2026-11-30, 지시서 0001)

| 항목 | 결정 | 근거 |
|---|---|---|
| 패키지·실행 | 패키지 `agent-harness-initializer`를 GitHub Releases로 배포하고, 버전이 들어간 release 파일 주소를 `npx`로 실행. npm 레지스트리에는 등록하지 않음 | 2026-12-22 사용자 결정. 등록하지 않은 이름을 `npx`로 실행하도록 안내하지 않는다. 배포 절차는 [RELEASING.md](RELEASING.md) |
| 관리 블록 표식 | `agent-harness-initializer` (`# BEGIN agent-harness-initializer` 등) | 패키지명과 일치 |
| 언어 | TypeScript strict, ESM | |
| 최소 Node.js | `>=24.15` (`engines`에 명시) | Node 24는 2028-04까지 지원. 내장 `node:sqlite`가 24.15부터 릴리스 후보(Stability 1.2) |
| TUI | Ink 8 + React 19 | Ink 8은 Node `>=22`, React `>=19.3` 요구. 뒤로 가기·실시간 상태·미리보기·외부 명령 복귀를 화면 상태로 직접 구현 |
| SQLite | 내장 `node:sqlite` (`Database` 클래스) | 네이티브 모듈 빌드 없이 npx 실행 가능. 최종 스키마·생성 방식은 추후 공유되는 DB 생성 스크립트를 따른다 |
| 원격 preset | git CLI | 임의 Git HTTPS URL 지원. ref는 commit으로 해석하고 얕은 clone, LFS 다운로드 끄기, submodule 미사용으로 저장소 코드를 실행하지 않는다. git은 원격 preset에만 필요하며 내장·로컬 preset은 git 없이 동작 |
| agent 설치 | 자동 설치는 npm 전용(주요 제약). 수동 설치는 공식 명령을 클립보드로 복사하고 TUI 종료 후 사용자가 실행·재기동 | 2026-12-01 사용자 결정. §13 참고 |
| 지원 OS | Linux, macOS, Windows | 세 OS를 CI로 검증. Windows 실행 파일 확장자·경로 처리 포함 |
| 테스트·린트 | Vitest, ESLint(typescript-eslint), Prettier | |

라이브러리 세부 버전은 0002 패키지 골격에서 고정한다.

### 구현 원칙

- `bin` 진입점을 제공한다.
- 터미널 UI는 키보드 선택, 뒤로 가기, 취소와 진행 상태를 지원한다. 한글과 긴 경로가 표시 가능해야 한다.
- 설정 수집, 변경 계획, 로컬 적용과 외부 설치를 분리한다. 선택한 agent가 모두 설치되어 있고 skills 설치를 건너뛰며 내장 또는 로컬 preset을 사용하는 경우, 외부 네트워크 없이 디렉터리·ignore·DB 초기화가 가능해야 한다.
- 비대화형 터미널에서는 파일을 변경하지 않고 TUI 실행 조건을 안내한다. 자동화용 CLI 옵션은 후속 검토한다.

## 11. 완료 기준

1. 빈 테스트 프로젝트에서 `npx` 진입점으로 TUI를 실행하고 기본 구조와 빈 DB를 생성한 뒤 종료한다.
2. instructions, references, output, scripts 이름을 변경하면 ignore 규칙과 안내 문서가 선택 경로를 따른다. 선택 경로를 끄면 해당 디렉터리·규칙·안내가 생성되지 않으며 다른 항목은 영향을 받지 않는다.
3. Git 저장소에서 `git check-ignore`와 `git status`로 진행 지시서·DB·보조 파일·산출물·`.harness/`가 제외되고, `instructions/README.md`·`completed.log`·보관 지시서·참고 문서·스크립트·`harness.json`·`harness.lock.json`은 포함 가능함을 확인한다.
4. 기존 ignore 규칙과 사용자 파일을 보존한다. 상위 ignore 충돌 및 이미 추적 중인 제외 대상은 결과에 표시한다.
5. 초기 설정 완료 후 재실행은 사용자가 hook·skill 변경을 적용하지 않는 한 읽기 전용이며 파일·DB·로그와 설치 상태가 바뀌지 않는다. 경로 변경과 agent·preset 변경 화면을 제공하지 않는다. hook을 제거하면 해당 등록만 사라지고 다른 hook은 계속 동작한다. skill을 제거하면 해당 skill만 사라지고, 외부 CLI가 실패하면 완료로 기록하지 않는다.
6. 선택한 skill을 실제 `npx skills`로 설치하고, 실패·취소 시 다른 완료 항목과 구분해 보고한다. 설치한 skill이 `.harness/` 이력에 기록된다.
7. 선정한 agent 최소 한 종류에서 hook 등록과 이벤트 실행을 검증하고 기존 hook의 동작을 보존한다. `.scripts`를 생성하지 않아도 hook이 동작한다.
8. references 경로만 생성하고 문서 관련 네트워크 요청·압축 해제·자동 배치를 수행하지 않는다. 기존 참고 문서를 보존한다.
9. 프로젝트 적용 전 취소 시 프로젝트 파일 변경이 없고, 앞서 수행한 agent 설치는 별도 보고한다. 적용 중 중단 후 저장된 동일 계획으로 재실행해 완료된 항목을 보존하며 미완료 항목만 명시적으로 재시도한다.
10. 경로에 공백·한글이 있는 프로젝트에서도 생성·외부 명령·hook 참조가 동작한다.
11. 같은 규격으로 작성된 외부 저장소 두 곳에서 preset 목록을 조회하고 각각 초기화한다. 로컬 preset으로 네트워크 없는 초기화도 검증한다.
12. 선택한 preset의 commit·해시·파일 목록을 lock에 기록하고 설치 결과는 공유 파일에 넣지 않는다. 미지원 스키마, 경로 이탈, 누락 파일을 변경 전에 거부하고 읽기 전용 재검증 시 사용자 수정과 충돌을 표시한다.
13. 첫 화면에서 네 agent를 다중 선택하고 설치됨·미설치·확인 실패를 구분한다. 설치된 agent가 하나 이상일 때 미설치 선택 agent의 설치·재확인, 설치 실패 시 재시도·선택 해제 흐름을 검증한다.
14. agent를 선택하지 않거나 설치된 agent가 없으면 경로 선택만 가능하고, 디렉터리·보존 파일·`instructions/README.md`·`.gitignore` 외에는 생성하지 않는다. 이후 agent를 설치하고 재실행하면 일반 초기화를 진행할 수 있다.
15. Claude 단독, 다른 agent 단독, 복수 선택에서 필요한 안내 파일과 README가 생성된다. 여러 agent가 공유하는 AGENTS.md의 공통 정책은 중복되지 않는다.
16. 기존 안내·README의 사용자 본문을 보존한다. preset 없이도 기본 문서를 생성하고, 완료 후 재실행에서는 관리 블록을 변경하거나 추가하지 않는다.
17. `.gitignore` 없음·기존 파일 있음·관리 블록 있음·마지막 개행 없음의 경우를 검증하여 생성·추가·갱신이 올바르게 동작한다.
18. `instructions/README.md`가 항상 생성되어 Git에 포함되고, 그 규약을 따른 agent가 `NNNN_TITLE.md` 생성, `<UUID>.md` 보관, `completed.log` 기록을 §6 형식대로 수행할 수 있다.

완료 처리 스크립트를 제공하기로 확정하면 UUID 보관, 중복 실행과 중간 실패 복구를 별도 수용 기준에 추가한다.

## 12. 미결정 사항

- 네 agent의 지원 버전·OS별 설치 방법과 제공 hook 목록. (hook 스크립트 위치와 이벤트 계약은 0010에서 결정: §13)
- DB 생성 스크립트(추후 공유)에 따른 최종 스키마.
- 기본 preset의 구성 조정. 최초 목록은 0017에서 결정했고(§13) 실제 사용 결과에 따라 갱신한다.

## 13. 요구사항 출처

2026-11-30 사용자 요청 및 후속 수정에 따라 작성했다. 참고 문서는 사용자가 직접 다운로드하고 TUI는 경로만 준비한다. 초기 설정은 skills 저장소와 유사한 preset 규격으로 받아온다. 경로·Git 정책과 `agents.db` 명칭은 이번 요청을 우선한다.

직전 구상: [Step 1: Initial Harness Creation](https://raw.githubusercontent.com/zerotymer/agent-harness-tui/refs/heads/main/references/STEP_1_INITIAL_CREATION.md). 재작성 시의 차이와 반영 범위는 [PREVIOUS_DESIGN_REVIEW.md](PREVIOUS_DESIGN_REVIEW.md)에 기록한다. 기존 구현을 그대로 이전하거나 해당 문서가 참조하는 후속 단계 전체를 이번 범위에 포함하지 않는다.

### 변경 이력

- v0.7: 초기 설정 완료 후 hooks 추가·비활성화·삭제 지원(B-003, 지시서 0019). 제거 대상은 이력이 아니라 lock으로 찾는다.
- v0.8: 초기 설정 완료 후 skills 추가·제거 지원(B-002, 지시서 0020). 최초 설정에서도 출처가 다른 같은 이름의 skill을 덮어쓰지 않는다.
- v0.4: 초기 설정 완료 후 수정 금지. 경로 변경 및 skills·hooks 추가/제거는 [BACKLOG.md](BACKLOG.md)로 분리. 최초 적용 전 경로 이름 변경은 계속 지원.
- v0.6: 기술 기반 확정(§10): `agent-harness-initializer`, Node `>=24.15`, Ink 8 + React 19, `node:sqlite`, git CLI로 원격 preset, Linux·macOS·Windows, Vitest·ESLint. 관리 블록 표식을 `agent-harness-initializer`로 변경.
- v0.5: agent 선택은 필수가 아니며 없으면 경로만 적용. `instructions/README.md`(Git 포함)를 항상 생성해 지시서 규칙을 기록. 설치된 agent가 하나 이상이면 미설치 선택 agent는 설치 후 진행. instructions 필수·나머지 경로 선택(상호 의존 없음), DB 선택. 지시서 `NNNN_TITLE.md`(0000부터)→`<UUID>.md` 보관과 파이프 구분 `completed.log`. 저장 상태 최소화, lock은 출처·리비전·해시만, `.harness/`는 설치 이력. DB 갱신은 로컬 agent 책임. hook 스크립트는 agent 설정이 참조하며 `.scripts`와 무관. 부분 실패 재시도 방식 검증을 B-004로 분리.

### Agent 공식 확인 자료

파일 인식·설치 방식은 배포 시점의 지원 버전으로 다시 검증한다. 아래 자료는 2026-11-30 확인한 규격 근거다.

- [Claude Code 설치](https://code.claude.com/docs/en/setup), [CLAUDE.md 안내](https://code.claude.com/docs/en/memory).
- [Antigravity 시작하기](https://antigravity.google/docs/getting-started), [AGENTS.md 등 프로젝트 규칙](https://antigravity.google/docs/learn/prompting).
- [Codex CLI](https://developers.openai.com/codex/cli/), [AGENTS.md](https://developers.openai.com/codex/guides/agents-md/).
- [Pi 공식 저장소](https://github.com/earendil-works/pi/tree/main/packages/coding-agent). 배포 패키지명과 설치 명령은 지원 릴리스의 공식 안내를 따른다.

2026-12-01 지시서 0006에서 공식 문서와 npm 레지스트리로 다시 확인해 내장 어댑터에 반영한 내용:

| agent | 실행 파일 | 버전 확인 | 설치 |
|---|---|---|---|
| Claude | `claude` | `claude --version` | `npm install --global @anthropic-ai/claude-code@latest` |
| Antigravity | `agy` (Antigravity CLI) | `agy --version` | 공식 npm 패키지 없음 → 수동 설치만 가능 |
| Codex | `codex` | `codex --version` (문서 미기재, 실측) | `npm install --global @openai/codex@latest` |
| Pi | `pi` | `pi --version` (문서 미기재) | `npm install --global --ignore-scripts @earendil-works/pi-coding-agent@latest` (공식 안내의 플래그) |

- **자동 설치는 npm으로만 한다(주요 제약).** 각 vendor의 공식 npm 패키지만 사용하고 셸 설치 스크립트는 도구가 실행하지 않는다. 공식 설치 스크립트 명령은 수동 설치용으로 복사해 주며 사용자가 TUI 밖에서 실행한다(§3).
- 수동 설치 명령: Claude `curl -fsSL https://claude.ai/install.sh | bash` / `irm https://claude.ai/install.ps1 | iex`, Antigravity `curl -fsSL https://antigravity.google/cli/install.sh | bash` / `irm https://antigravity.google/cli/install.ps1 | iex`, Codex `curl -fsSL https://chatgpt.com/codex/install.sh | sh` / `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"`, Pi `curl -fsSL https://pi.dev/install.sh | sh` / `powershell -c "irm https://pi.dev/install.ps1 | iex"`.
- npm은 PATH에서 찾아 인수 배열로 실행한다. Windows의 `npm.cmd`는 `cmd.exe /d /c`로 실행하고 위험 문자가 든 경로는 거부한다. sudo·관리자 권한으로 실행하지 않으며 권한 오류는 npm prefix 설정을 안내한다.
- Codex 설치 문서는 Windows 요구 사항을 "Windows 11 via WSL2"로 적는다. 네이티브 Windows 지원 범위는 배포 전 다시 확인한다.
- Pi와 Codex의 버전 확인 플래그는 문서에 없어 `--version`으로 가정했다. Codex는 실제 환경에서 확인했다.

2026-12-03 지시서 0009에서 skills CLI(`skills` 1.10.0, [vercel-labs/skills](https://github.com/vercel-labs/skills))의 `--help`와 `docs/commands.md`로 확인해 반영한 계약:

- 명령: `npx --yes skills@1.10.0 add <source> --skill <name>… --agent <id>… [--global] --yes --json`. 버전을 고정하고, 확인한 옵션만 사용한다. 대상 프로젝트 루트에서 실행한다.
- `--agent` 대응: Claude `claude-code`(`.claude/skills`), Codex `codex`, Pi `pi`, Antigravity `antigravity`(셋 다 `.agents/skills`). 네 agent 모두 지원한다.
- preset에 `names`가 있으면 `--yes --json`으로 무인 실행하고 JSON 결과(`installed`·`failed`·`skipped`)로 skill별 성공을 판정한다. `names`가 없으면 CLI의 skill 선택 화면이 필요하므로 TUI를 내려 터미널을 넘기고 끝나면 복귀한다.
- CLI는 선택 화면에서 취소해도 종료 코드 0으로 끝난다. 대화형 실행의 결과는 프로젝트의 `skills-lock.json` 변경으로 판정하고, 바뀐 것이 없으면 취소로 본다. 전역 설치는 이름을 확인하지 않는다.
- 프로젝트 설치 시 CLI가 `skills-lock.json`(공유 파일)에 해석된 `commit`을 기록한다. 도구는 이를 `.harness/history.jsonl`에만 옮겨 적고, `harness.lock.json`의 skills `revision`은 적용 전에 만들어지므로 `null`로 둔다.

2026-12-29 지시서 0020에서 `skills` 1.10.0을 격리한 폴더에서 실행해 확인한 제거 계약(Linux):

- 명령: `npx --yes skills@1.10.0 remove --skill <name>… --yes`. JSON 출력은 없다.
- `--agent`를 지정하면 결과가 컴퓨터에 설치된 agent에 따라 달라진다. 지정하지 않은 설치된 agent가 읽는 공용 사본(`.agents/skills`)은 `skills-lock.json` 항목과 함께 남고, 그런 agent가 없으면 지정하지 않은 Codex 등의 것까지 지운다. 그래서 쓰지 않는다.
- `--agent`를 생략하면 CLI가 아는 모든 agent의 프로젝트 폴더에서 지운다. 사용자가 직접 만든 같은 이름의 폴더도 지운다.
- 대상이 없거나 폴더를 지우지 못해도 종료 코드는 0이다. 지우지 못해도 `skills-lock.json` 항목은 없앤다.
- 이름은 대소문자를 구분하지 않고 비교하며 `*`와 출처(`owner/repo`)도 받는다. 도구는 소문자·숫자·`.`·`_`·`-`로 된 이름만 `--skill`로 넘긴다.
- `add --yes`는 같은 이름의 기존 skill을 묻지 않고 덮어쓴다.
- `list --json`의 `status`는 `skills-lock.json`과 비교한 `tracked`·`modified`·`untracked`이다. 같은 이름이 여러 폴더에 있어도 하나만 표시하므로 사본끼리는 도구가 직접 비교한다.

2026-12-03 지시서 0010에서 사용자 결정과 공식 문서로 정한 hook 계약:

- 사용자 결정: 설치·선택된 agent 중 공식 hook 계약이 확인된 agent마다 어댑터를 둔다. 스크립트는 agent 설정 폴더의 `hooks/agent-harness-initializer/`, Claude는 공유 설정 `.claude/settings.json`에 등록한다. 이벤트는 각 agent의 공식 이름 전체를 허용하고 스크립트는 Node `.mjs`만 허용한다.
- Claude Code([hooks](https://code.claude.com/docs/en/hooks)): `.claude/settings.json`의 `hooks`, exec 형식(`command`+`args`, 셸 없음)과 `${CLAUDE_PROJECT_DIR}`. 실제 Claude Code 세션에서 공백·한글 경로의 SessionStart hook 실행과 `HARNESS_*` 전달을 확인했다.
- Codex([hooks](https://developers.openai.com/codex/hooks)): `.codex/hooks.json`, 명령 문자열은 세션 cwd에서 실행되며 문서 권장대로 git 루트 기준 경로를 쓴다. 신뢰한 프로젝트에서만 읽고 hook별 `/hooks` 검토가 필요하다.
- Antigravity([hooks](https://antigravity.google/docs/hooks)): `.agents/hooks.json`, hook 이름이 최상위 키. 이벤트 `SessionStart`·`PreToolUse`·`PostToolUse`·`PreInvocation`·`PostInvocation`·`Stop`. 명령의 작업 디렉터리는 문서 예시(상대 경로)에 따라 작업 공간 루트로 가정했다.
- Pi: 선언형 hook 없이 TypeScript 확장(`.pi/extensions/`)만 제공해 미지원.

2026-12-23 지시서 0018에서 `v0.2.0`의 `basic`을 적용한 폴더로 실제 세션을 실행해 확인한 내용(Linux, Claude Code 2.1.356 `claude -p`, codex-cli 0.171.0 `codex exec`):

- SessionStart hook이 두 agent에서 자동 실행되고 지시서 목록이 세션 문맥에 들어간다. 두 agent 모두 안내 파일을 읽고 `find-skills`를 인식하며, 완료 스크립트로 지시서를 완료 처리했다.
- 확인 규칙(`git commit`)은 승인 없이 실행되지 않고, 거부 규칙(`git push --force`·`-f`, `rm -rf`)은 거부된다. Claude는 `.env` 읽기도 거부한다. 규칙을 뺀 대조군과 비교했으며, Codex의 `git commit`과 `rm -rf`는 규칙이 없어도 샌드박스·자체 정책이 막는다.
- Codex는 폴더를 신뢰하기 전에는 거부 규칙도 적용하지 않아 강제 push가 실행된다. 결과 화면과 README에서 안내한다.
- Claude Code는 자신의 세션 임시 폴더(scratchpad) 안의 `CLAUDE.md`를 읽지 않는다. 안내 파일은 일반 폴더에서 시험한다.

2026-12-23 지시서 0017에서 사용자 결정으로 정한 기본 preset:

- 이 저장소 루트의 `harness-registry.json`과 `presets/`에 두고 배포 패키지에 포함한다. `basic`(네 경로와 DB, 완료 스크립트)과 `research`(지시서·참고 문서·산출물)를 제공한다.
- 두 preset 모두 Git 권한 규칙(`git-read`·`git-write-ask`·`no-destructive`)은 켜고, 코드를 실행하는 세션 시작 hook(Claude·Codex)과 외부 skill `find-skills`(`vercel-labs/skills`)는 끈 상태로 제공한다.
- SessionStart hook의 일반 stdout은 Claude Code([hooks](https://code.claude.com/docs/en/hooks))와 Codex([session_start.rs](https://github.com/openai/codex/blob/main/codex-rs/hooks/src/events/session_start.rs)) 모두 세션 문맥에 추가된다.

2026-12-03 지시서 0013에서 사용자 결정과 공식 문서로 정한 권한 규칙 계약:

- 사용자 결정: preset `permissions`는 v1 선택 필드. 공통 규칙 모델에 사용자가 규칙을 추가할 수 있다. 프로젝트 기반이므로 공유 설정 파일에 넣는다. 대상은 Claude·Codex로 제한한다. 내장 목록과 기본 선택은 이후 갱신한다.
- Claude Code([permissions](https://code.claude.com/docs/en/permissions)): `.claude/settings.json`의 `permissions.allow`·`ask`·`deny`, deny → ask → allow 순 평가. 프로젝트 `allow`는 작업 공간 신뢰 후에만 적용된다. 실제 세션에서 `Read(./.env)` 거부 적용과 미신뢰 작업 공간의 allow 무시를 확인했다.
- Codex([rules](https://developers.openai.com/codex/rules)): `.codex/rules/*.rules`의 `prefix_rule(pattern, decision, justification)`, decision `allow`·`prompt`·`forbidden`, 가장 엄격한 결정 적용. codex-cli 0.171.0의 `codex execpolicy check`로 생성 파일의 판정을 확인했다.
- Antigravity의 권한 목록은 사용자 전역 설정에만 있고, Pi는 확장으로만 차단할 수 있어 지원하지 않는다.
