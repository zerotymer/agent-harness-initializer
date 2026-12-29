# 초기 설정 저장소 규격

상태: 초안 — 신규 구현을 위한 제안 규격
규격 버전: 1
작성일: 2026-11-30
기준 문서: [SPEC v0.5](SPEC.md)

## 1. 목적과 배포 단위

누구나 Git 저장소에 초기 설정을 배포하고 TUI에서 목록을 조회·선택·적용할 수 있게 한다. skills 저장소와 유사한 배포 경험을 목표로 하며, 기존 skills CLI가 이 규격을 읽는다고 가정하지 않는다. skills 설치는 별도로 `npx skills`에 위임한다.

배포 단위는 preset이다. 하나의 저장소에 하나 이상의 preset을 둔다. 초기 버전은 하나의 preset을 선택하고 사용자 선택으로 기본값을 조정한다. preset 간 상속·합성·의존성 해결은 제공하지 않는다.

## 2. 저장소 구조

```text
harness-presets/
├── harness-registry.json
├── README.md
└── presets/
    └── basic/
        ├── harness-preset.json
        ├── hooks/
        │   └── task-start.mjs
        ├── scripts/
        │   └── task-helper.mjs
        └── templates/
            └── guidance.md
```

루트 `harness-registry.json`은 검색용 카탈로그이고, 각 `harness-preset.json`이 설치 계약이다. agent 선택·설치 확인은 preset 조회보다 먼저 수행하며, 설치된 agent가 없으면 preset 단계는 잠긴다. hook 스크립트·일반 스크립트·템플릿 등 설치할 파일은 manifest에서 모두 명시한다. 저장소 전체를 프로젝트에 복사하지 않는다. 참고 문서 본문과 다운로드 아카이브는 설치 파일에 포함하지 않는다.

## 3. 카탈로그

```json
{
  "schemaVersion": 1,
  "presets": [
    {
      "id": "basic",
      "name": "Basic Harness",
      "description": "지시서, DB와 스크립트 초기 설정",
      "manifest": "presets/basic/harness-preset.json"
    }
  ]
}
```

- `schemaVersion`과 `presets`는 필수다. preset의 `id`, `name`, `description`, `manifest`도 필수다.
- `id`는 저장소 내에서 고유하며 소문자 영문·숫자·하이픈으로 구성한다. 길이는 1~64자이고 첫 글자는 영문 또는 숫자다.
- `manifest`는 저장소 루트 기준 상대 경로다. 카탈로그 ID와 manifest ID는 같아야 한다.
- 카탈로그 목록은 고정 dummy가 아닌 실제 저장소 파일에서 읽는다. 중앙 검색 서비스는 요구하지 않는다.

## 4. Preset manifest

다음은 hooks와 skills를 기본적으로 선택하지 않는 최소 사용 예시다. 경로와 DB 선택은 최초 설정의 적용 전 TUI에서 변경할 수 있다. 완료 후에는 변경할 수 없다.

```json
{
  "schemaVersion": 1,
  "id": "basic",
  "version": "1.0.0",
  "name": "Basic Harness",
  "description": "프로젝트 로컬 harness 초기 설정",
  "license": "MIT",
  "agents": [],
  "defaults": {
    "paths": {
      "instructions": "instructions",
      "references": "references",
      "output": ".output",
      "scripts": ".scripts"
    },
    "database": true
  },
  "skills": [],
  "hooks": [],
  "files": [
    {
      "id": "task-helper",
      "source": "scripts/task-helper.mjs",
      "destination": {"root": "scripts", "path": "task-helper.mjs"}
    }
  ],
  "guidance": [],
  "referenceLinks": []
}
```

| 필드 | 계약 |
|---|---|
| `schemaVersion` | 필수 정수. v1 구현은 `1`만 허용 |
| `id`, `version` | 필수. ID는 카탈로그와 일치, version은 SemVer 문자열 |
| `name`, `description`, `license` | 필수 표시 정보. 배포자는 설치 파일의 라이선스·고지를 함께 제공 |
| `agents` | 필수 문자열 배열. 도구가 정의한 agent 어댑터 ID. 빈 배열은 agent 전용 기능이 없음을 뜻함 |
| `defaults.paths` | 필수 객체. `instructions`는 필수 문자열. `references`, `output`, `scripts`는 선택 문자열이며, 생략하면 해당 경로의 기본값은 생성 안 함 |
| `defaults.database` | 필수 boolean. `agents.db` 생성 기본값 |
| `skills` | 필수 배열. 각 항목은 `id`, `source`, `selected`를 필수로, `names` 문자열 배열을 선택으로 가짐. source는 skills CLI가 지원하는 소스 식별자, names는 선택할 skill 이름 |
| `hooks` | 필수 배열. 각 항목은 `id`, `agent`, `event`, `source`, `selected`를 가짐. source는 manifest 폴더 기준 hook 스크립트 상대 경로 |
| `files` | 필수 배열. 항목별 `id`, `source`, `destination` 필수. source는 manifest 폴더 기준 상대 경로 |
| `guidance` | 필수 배열. 항목별 `id`, `agent`, `source` 필수. 어댑터가 정한 안내 파일의 관리 블록에 추가 템플릿 삽입. 기본 안내·README 생성은 이 배열이 비어도 필수 |
| `permissions` | **선택** 배열(v1에서 추가, 없으면 권한 설정 없음). 항목별 `id`, `selected` 필수, `description` 선택. 내장 묶음 ID `bundle` 또는 공통 규칙 배열 `rules` 중 하나만 가짐. 규칙은 `decision`(`allow`·`ask`·`deny`)과 `command`(명령 앞부분 토큰 배열)·`read`·`edit`(프로젝트 상대 glob, `{{paths.*}}` 사용 가능) 중 하나 |
| `referenceLinks` | 필수 배열. 항목별 `title`, `url` 필수. 사용자에게 보여주는 HTTPS 안내 링크이며 자동 다운로드하지 않음 |

추가 필드와 오타는 검증 오류로 처리한다. ID는 각 배열 내에서 고유하며 files·guidance의 대상 관리 블록 및 파일도 서로 충돌할 수 없다. `selected`는 boolean이다. hooks·guidance에 사용한 agent는 `agents`에 선언되어야 한다. 모르는 어댑터 또는 이벤트가 있으면 선택 불가 사유를 표시하고 해당 기능을 적용하지 않는다. 사용자가 선택한 미지원 기능은 적용 단계로 넘어가기 전에 해제해야 한다.

`files.destination.root`는 `scripts`만 허용한다. `path`는 그 경로 내부의 상대 경로다. scripts 경로를 생성하지 않으면 `files` 항목은 설치하지 않으며 계획에 건너뜀으로 표시한다. 다른 항목은 영향을 받지 않는다. v1은 references에 파일을 배치하거나 임의 프로젝트 설정 파일을 통째로 복사하는 기능을 제공하지 않는다. 안내 파일과 hook 설정은 어댑터만 수정한다.

agent 어댑터 ID는 `claude`, `antigravity`, `codex`, `pi`다. preset의 `agents`는 기능의 지원 대상이며 최초 agent 선택을 강제하거나 변경하지 않는다. 빈 배열인 공통 preset도 선택한 agent에 맞는 기본 안내 파일과 README를 생성한다.

완료 기록, `instructions/README.md`, DB 스키마·Git 정책은 초기화 도구가 관리하며 preset이 SQL이나 ignore 원문으로 변경하지 못한다. 생성할 기본 경로와 DB 활성화 여부만 조정한다.

## 5. 템플릿과 hook 계약

- Claude는 `CLAUDE.md`, Antigravity·Codex·Pi는 `AGENTS.md`를 사용한다. 공통 본문과 README는 초기화 도구가 생성하며 preset guidance는 선택한 agent의 추가 관리 블록으로 삽입한다. 같은 AGENTS.md를 사용하는 복수 agent도 파일 충돌로 취급하지 않는다.
- 안내 템플릿에는 `{{paths.instructions}}`, `{{paths.references}}`, `{{paths.output}}`, `{{paths.scripts}}`만 사용한다. 생성하지 않은 경로의 변수를 사용한 템플릿은 적용 전에 오류로 표시한다. 미지정 변수·표현식·코드 실행은 오류다.
- 변수 값은 프로젝트 상대 경로다. 이 치환은 안내 문서에만 적용한다. 스크립트 코드를 문자열 치환하지 않는다.
- hook은 agent의 설정 파일에 등록되며, hook 스크립트는 어댑터가 정한 위치(`<agent 폴더>/hooks/agent-harness-initializer/`)에 배치하고 그 설정에서 참조한다. scripts 경로와 무관하다. 어댑터별 위치는 §6을 따른다.
- hook의 `event`는 해당 agent 어댑터가 검증하는 값이다. 공통 이벤트 이름을 임의로 만들지 않는다.
- 스크립트의 실행 방식과 경로 인코딩은 어댑터가 결정한다. preset이 셸 명령 문자열을 제공하지 않는다. hook 스크립트는 Node ES 모듈(`.mjs`)만 허용하며 다른 확장자는 검증 오류다.
- hook 실행 시 프로젝트 루트와 확정 경로는 어댑터가 제공하는 환경 변수 `HARNESS_PROJECT_ROOT`, `HARNESS_INSTRUCTIONS_DIR`, `HARNESS_REFERENCES_DIR`, `HARNESS_OUTPUT_DIR`, `HARNESS_SCRIPTS_DIR`로 전달한다. 생성하지 않은 경로의 변수는 설정하지 않는다. 경로 값은 실행 환경에서 해석한 절대 경로이며 공유 설정에는 상대 경로만 저장한다. 이 전달을 보장할 수 없는 어댑터는 해당 hook을 지원하지 않는다.
- hook 코드는 사용자가 선택한 agent의 권한으로 나중에 실행된다. 설치 미리보기에서 코드와 이벤트를 확인할 수 있어야 한다.

## 6. 가져오기와 적용

1. 첫 화면에서 agent를 선택하고 설치 확인을 마친다. agent 선택은 필수가 아니다. 설치된 agent가 하나 이상이면 미설치 선택 agent를 설치한 뒤, Git 저장소 HTTPS URL과 선택적 ref, 또는 로컬 저장소 디렉터리를 지정한다. agent를 선택하지 않았거나 설치된 agent가 없으면 이 단계 이후는 경로 선택만 가능하다. 단축 `owner/repo` 표기는 후속 기능이다.
2. 원격 소스는 ref를 commit으로 해석하여 임시 경로로 가져온다. 생략 시 기본 브랜치의 commit을 사용한다. 사용자의 Git 줄바꿈 변환 설정(`core.autocrlf`)은 적용하지 않아 파일 내용과 해시가 OS마다 같다. 저장소 hooks·submodule·LFS 처리·빌드 스크립트를 실행하지 않는다. private 저장소 인증은 v1 필수 범위가 아니다.
3. 카탈로그와 manifest를 검증하고 preset 설명·지원 기능·파일 미리보기를 보여준다. 원격 소스 접근 실패 시 로컬 소스를 선택할 수 있게 한다.
4. 사용자가 preset을 선택하고 경로·skills·hooks를 조정한다. 외부 skills 설치의 네트워크 요구사항도 표시한다.
5. 최종 계획과 충돌을 보여주고 적용한다. 기본 구조, agent 안내 파일, README를 생성하고 `.gitignore`가 없으면 만들고 있으면 관리 블록을 추가·갱신한다. 이후 선택한 skills 설치를 외부 CLI에 위임한다.
6. 항목별 결과를 보고하고, 도구가 설치한 skills·hooks를 `.harness/` 설치 이력에 추가한다. 외부 설치 실패 시 전체 성공으로 표시하지 않으며 완료된 로컬 변경을 구분한다.

모든 소스·대상 경로는 정규화 후 루트 이탈, 심볼릭 링크, 중복 및 중첩 충돌을 확인한다. 가져오기 크기와 파일 수, 네트워크 시간에는 제한을 둔다. 제한의 기본 수치는 구현에서 명시한다. 저장소 설정이나 매니페스트에 임의 실행 기능을 추가하지 않는다.

구현(지시서 0008)의 기본값과 동작:

- 원격 가져오기 제한: git 명령마다 60초, 파일 2,000개, 전체 20MB. manifest·카탈로그 JSON은 1MB, manifest가 참조하는 파일은 각 1MB까지.
- 가져오기: `https://` URL만 허용하고 URL에 사용자 이름·토큰·`?`·`#`을 넣을 수 없다. ref는 `git ls-remote`로 commit을 해석하고(태그는 peel), 해당 commit만 `--depth=1`로 가져온다. 템플릿 없는 `git init`, 빈 `core.hooksPath`, `core.symlinks=false`(링크는 일반 파일로), LFS 필터 비활성, submodule 미사용, 인증 프롬프트 비활성.
- 내장 기본값 `default`: 기본 경로 네 개, DB 끔, skills·hooks·files·guidance 없음.
- 기본 preset(지시서 0017): 이 저장소의 `harness-registry.json`과 `presets/`를 배포 패키지에 포함해 네트워크 없이 읽는다. 공유 설정의 `source`는 내장 기본값과 같은 `{"type":"builtin"}`이며 `preset`의 ID·버전·해시로 구분한다.
- preset guidance는 해당 agent 안내 파일의 `preset-<id>` 관리 블록에 들어가며, 선택한 agent의 항목만 적용한다. 같은 안내 파일을 쓰는 agent들의 항목이 같은 `source`를 가리키면 첫 항목만 넣는다.
- hook 어댑터(2026-12-03 공식 문서 확인, [SPEC.md](SPEC.md) §13):

  | agent | 설정 파일 | 스크립트 위치 | 등록 형식 |
  |---|---|---|---|
  | Claude | `.claude/settings.json` | `.claude/hooks/agent-harness-initializer/` | `hooks.<event>`에 `{ "command": "node", "args": ["${CLAUDE_PROJECT_DIR}/…/run.mjs", "<id>"] }`(셸 없음) |
  | Codex | `.codex/hooks.json` | `.codex/hooks/agent-harness-initializer/` | `hooks.<event>`에 git 루트 기준 셸 명령 |
  | Antigravity | `.agents/hooks.json` | `.agents/hooks/agent-harness-initializer/` | 최상위 키 `agent-harness-initializer-<id>`, 도구 이벤트는 matcher `.*` |
  | Pi | 없음 | — | TypeScript 확장만 있어 미지원 |

- 이벤트는 어댑터가 공식 이벤트 목록으로 검증한다. 목록에 없는 이벤트와 어댑터가 없는 agent의 hook은 미지원으로 표시되어 선택되지 않는다. matcher는 v1에서 지정하지 않는다(모든 발생).
- 모든 hook은 `node run.mjs <id>`로 실행된다. `run.mjs`는 자기 위치에서 프로젝트 루트를 구하고 `HARNESS_PROJECT_ROOT`와 생성한 경로의 `HARNESS_*_DIR`만 설정한 뒤(물려받은 다른 `HARNESS_*_DIR`는 제거) `<id>.mjs`를 실행하며 stdin·stdout·stderr·종료 코드를 그대로 전달한다. 파일에는 상대 경로만 들어 있다.
- 등록은 안정적인 식별(Claude: runner 인자와 id, Codex: 명령 문자열, Antigravity: hook 이름)로 중복을 막고 기존 항목을 보존한다. JSON이 아니거나 같은 이름이 다른 내용이면 충돌로 표시하고 수정하지 않는다. 설정은 임시 파일에서 JSON을 검증한 뒤 교체하고 원본은 `.harness/backups/`에 남긴다.
- Codex는 프로젝트를 신뢰하고 각 hook을 `/hooks`에서 검토·신뢰해야 실행한다. 미리보기에서 이를 안내한다.
- 권한 규칙(지시서 0013, [SPEC.md](SPEC.md) §13): 내장 묶음, preset의 `permissions`, 사용자가 TUI에서 추가한 공통 규칙을 합쳐 중복을 제거한다. Claude는 `.claude/settings.json`의 `permissions.allow`·`ask`·`deny`에 `Bash(<토큰> *)`·`Read(./<glob>)`·`Edit(./<glob>)`로 병합하고, Codex는 도구 전용 `.codex/rules/agent-harness-initializer.rules`에 `prefix_rule`(allow·prompt·forbidden)로 쓴다. Codex는 파일 규칙이 없어 `read`·`edit`는 적용하지 않고 미리보기에 표시한다. Antigravity·Pi는 지원하지 않는다. 허용 규칙은 두 토큰 이상이어야 하고 셸 문법·`*`·프로젝트 밖 경로는 거부한다. 내장 묶음(`git-read`·`git-write-ask`·`npm-scripts`·`protect-secrets`·`no-destructive`)과 기본 선택(`protect-secrets`)은 임시값이며 이후 갱신한다. 전역 동작 설정(`defaultMode`·`approval_policy`·`sandbox_mode`)은 바꾸지 않는다.
- `harness.lock.json`: `source`(git이면 `url`·`commit`), `preset`(`id`·`version`·`manifest` 경로·`manifestSha256`), 설치한 `files`(`id`·`source`·`sha256`·`destination`), 적용한 `guidance`, 선택한 `hooks`, 권한을 고른 경우 `permissions.sha256`(해석된 규칙의 해시), 재실행 검증용 `generated`(도구가 통째로 만든 파일: `id`·`path`·`sha256`, 보존 파일·설정 파일·preset 파일 제외)와 `blocks`(관리 블록: `id`·`path`·`syntax`·`block`·`sha256`, 줄바꿈을 LF로 맞추고 끝 줄바꿈을 뺀 본문의 해시), 선택한 `skills`(`id`·`source`·`names`·`revision`. `names`는 preset에 있을 때만 있고 0.3.0까지는 기록하지 않았다. `revision`은 `null`. lock은 설치 전에 만들어지며, 해석된 commit은 skills CLI의 `skills-lock.json`과 `.harness/history.jsonl`에 남는다).

## 7. 프로젝트 설정과 설치 이력

상태는 가능한 한 저장하지 않고 실행할 때 현재 파일·설정·설치 상태를 읽어 판단한다.

| 파일 | 내용 | Git |
|---|---|---|
| `harness.json` | schemaVersion, 선택한 소스·preset ID, 최종 경로·DB·agent·skills·hooks·permissions(`bundles`·`sets`·`custom`) 선택 | 포함 |
| `harness.lock.json` | schemaVersion, 해석된 commit, preset 버전, manifest·설치 파일 SHA-256 | 포함 |
| `.harness/history.jsonl` | 도구가 설치한 skills·hooks 등의 설치 이력. 추가만 함. 한 줄에 JSON 하나. skill: `time`·`kind`·`id`·`name`·`source`·`scope`·`agents`·`ref`·`commit`·`hash`·`via`. hook: `time`·`kind`·`id`·`agent`·`event`·`config`·`script`·`sha256`. hook-removed: `time`·`kind`·`id`·`agent`·`config`·`script`·`deleted`(스크립트까지 삭제했는지). skill-removed: `time`·`kind`·`id`·`name`·`source`·`agents`·`via`. permission: `time`·`kind`·`agent`·`config`·`rules`. 이번 적용에서 설치·등록한 것만 | 제외 |
| `.harness/plan.json` | 중단·부분 실패 시 재시도할 적용 계획 | 제외 |
| `.harness/backups/` | 도구가 수정한 기존 파일의 복구 사본 | 제외 |

- lock은 선택한 원본의 출처·리비전·해시만 기록한다. 설치 성공·실패 같은 머신별 결과는 공유 파일에 넣지 않는다. skills CLI가 해석된 버전을 제공하지 않으면 정확한 리비전을 안다고 표시하지 않고 미확인으로 기록한다. 완전한 재현 가능성을 보장하려면 별도의 고정 소스 계약이 필요하다.
- 로컬 소스는 commit이 없을 수 있으므로 manifest와 선택 파일 해시를 기록한다. 로컬 절대 경로는 공유 파일에 넣지 않고 다른 환경에서는 사용자가 소스를 다시 지정한다. 원격 URL의 자격증명·토큰은 저장하지 않는다.
- 설치 이력은 후속 제거 기능([BACKLOG.md](BACKLOG.md) B-002, B-003)이 도구가 설치한 대상을 찾는 근거다. 실제 제거 여부는 그 시점의 현재 상태를 다시 읽어 확정하며, 이력만으로 파일 존재나 설치 성공을 단정하지 않는다.
- agent가 없어 경로만 적용한 경우 `harness.json`을 생성하지 않는다. 이후 재실행은 미초기화 프로젝트로 취급한다.

설정 파일이 있고 `.harness/`가 없는 경우(예: clone 직후) 기존 파일을 읽기 전용으로 검사한다. lock의 해시와 다르면 충돌로 표시하며 덮어쓰기·재초기화·자동 복구를 허용하지 않는다. 초기 설정 완료 후에는 요약과 읽기 전용 검증, skills·hooks 추가/제거([SPEC.md](SPEC.md) §7, §8)만 제공한다. preset 교체와 경로 변경은 [BACKLOG.md](BACKLOG.md)의 후속 범위다.

재실행 판정은 저장값이 아니라 실행할 때 읽은 파일로 한다(지시서 0011): `.harness/plan.json`에 미완료 항목이 있으면 중단 상태, 아니면 `harness.json`이 있으면 초기화 완료(clone 직후처럼 `.harness/`가 없어도 같음), 둘 다 없으면 미초기화다. 읽을 수 없는 설정·계획 파일은 추측하지 않고 오류로 표시한다. 완료 상태의 검증은 lock의 `files`·`generated`·`blocks`를 현재 파일과 비교해 수정됨·없음을 충돌로 보고하며 아무것도 쓰지 않는다. DB는 공유되지 않으므로 없으면 안내만 한다. agent 설정 파일(`json-merge`로 병합한 hook·권한)은 사용자가 편집하는 파일이라 비교하지 않는다.

`.harness/plan.json`(`schemaVersion` 1)은 (초기 설정 이후의 변경이면 `purpose`가 `hooks` 또는 `skills`) 적용 전에 저장하는 검토된 계획이다. 항목별 `id`·`kind`·`path`·`action`·`baseline`·`next`(쓸 내용)·`resolution`·`outcome`(`pending`·`done`·`skipped`·`failed`)·`error`와 완료 시 추가할 이력, 외부 작업(skills) 항목별 `kind`(`skill`·`skill-removal`)·`request`·`status`(`pending`·`running`·`installed`·`failed`·`cancelled`·`skipped`)를 담고 항목마다 갱신한다. 재시도는 미완료 항목만 저장된 내용으로 다시 적용하며 각 항목의 baseline 해시가 현재 파일과 같아야 쓴다. 다르면 실패로 남기고 미리 표시한다. 단, 현재 파일이 그 항목의 `next`와 같으면(강제 종료로 결과를 저장하지 못한 경우, DB는 호환되는 파일이 있으면) 다시 쓰지 않고 `done`으로 기록한다. 이력은 `done`·`installed` 저장 직전에 추가하고, 같은 계획이 이미 남긴 줄은 반복하지 않는다. 완료 후 바뀐 파일도 표시만 한다. 외부 설치는 로컬 항목이 모두 끝난 뒤 실행하고, 실행 직전 `running`으로 기록한다. 다음 실행에서 `running`이 남아 있으면 결과 불명확으로 보고 사용자가 설치됨·재시도·포기를 정하기 전에는 재시도하지 않는다. 재시도는 새 apply ID로 백업해 첫 실행의 원본 백업을 보존한다.

중단·부분 실패 상태는 `.harness/plan.json`의 동일 계획에서 미완료 항목만 명시적으로 재시도한다. 재시도 중 경로·agent·preset·설치 선택을 바꿀 수 없다. 성공한 항목은 재실행하지 않으며 완료된 초기화를 다시 적용하는 기능으로 사용하지 않는다. 이 방식의 검증 결과와 남은 제약은 [BACKLOG.md](BACKLOG.md) B-004에 있다.

## 8. 검증 기준

- 서로 다른 배포자가 동일 규격으로 작성한 저장소 두 개를 코드 수정 없이 읽고 적용한다.
- agent 선택이 preset 선택보다 먼저이며 preset 없이도 안내 파일·README가 생성된다. agent가 없으면 preset 단계가 잠기고 `instructions/README.md`만 지시서 규칙을 전달한다.
- 카탈로그 다중 preset 선택, 로컬 소스, 고정 commit과 변경된 기본 경로를 검증한다.
- 선택 경로(references·output·scripts)를 끄면 해당 경로의 files·템플릿 변수·환경 변수만 빠지고 hook과 다른 항목은 동작한다.
- 미지원 schemaVersion, 중복 ID, 잘못된 참조, 미지원 hook, 누락 파일, 경로 이탈을 변경 전에 차단한다.
- preset을 가져오고 적용하는 동안 원본 저장소 코드를 실행하지 않는다.
- 사용자 수정 파일, 기존 안내의 관리 블록 밖 내용과 기존 hook을 보존한다.
- referenceLinks는 표시만 하며 문서 본문에 네트워크 요청을 하지 않는다.
- 공유 설정·lock과 로컬 설치 이력을 구분하고, lock에 설치 결과를 기록하지 않으며 부분 실패를 성공으로 기록하지 않는다.
- 완료된 초기화의 재실행은 읽기 전용이며 파일 해시·DB·설치 상태가 바뀌지 않는다. 부분 실패 재시도는 동일 계획의 미완료 항목에 한정된다.

구현 시 이 계약을 검증하는 JSON Schema와 예제 저장소를 제공한다. 스키마 파일은 구현 산출물이며 현재 저장소는 SPEC만 정의한다.
