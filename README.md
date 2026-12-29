# agent-harness-initializer

프로젝트에서 코딩 agent를 쓰기 위한 기본 구성(agent harness)을 터미널 화면에서 한 번에 설정하는 도구입니다.

> A terminal UI that sets up an agent harness (instructions, Git rules, agent guidance, skills and hooks) for Claude Code, Codex, Antigravity and Pi in a project. The interface is in Korean.

## 실행

설정할 프로젝트 폴더에서 실행합니다. 설치는 필요 없습니다.

```sh
npx https://github.com/zerotymer/agent-harness-initializer/releases/download/v0.3.0/agent-harness-initializer-0.3.0.tgz
```

새 버전은 [Releases](https://github.com/zerotymer/agent-harness-initializer/releases)에서 확인하고 주소의 버전 두 곳을 바꿔 실행합니다. npm 레지스트리에는 등록하지 않았으므로 `npx agent-harness-initializer`로는 실행하지 마세요.

- Node.js 24.15 이상이 필요합니다. Linux, macOS, Windows를 지원합니다.
- 대화형 터미널에서만 동작합니다. 그 외 환경에서는 안내만 출력하고 아무것도 바꾸지 않습니다.
- Git 저장소의 preset을 쓸 때는 `git`이 필요합니다.

## 하는 일

화면에서 다음을 고르고, 변경 내용을 검토한 뒤 적용합니다.

| 단계      | 내용                                                                        |
| --------- | --------------------------------------------------------------------------- |
| agent     | Claude, Antigravity(Gemini), Codex, Pi 중 선택하고 설치 여부를 확인         |
| 설정 출처 | 기본 preset, 내장 기본값, 로컬 폴더 또는 Git 저장소의 preset                |
| 경로·DB   | 지시서, 참고 문서, 산출물, 스크립트 폴더와 작업 상태용 SQLite DB            |
| skills    | preset이 제안하는 skill을 `npx skills`로 설치                               |
| hooks     | agent 설정 파일에 hook 등록 (Claude, Codex, Antigravity)                    |
| 권한      | 허용·확인·거부 규칙 등록 (Claude, Codex)                                    |

적용하면 선택에 따라 폴더, `.gitignore` 규칙, `CLAUDE.md`·`AGENTS.md`, `README.md`, `harness.json`과 `harness.lock.json`을 만듭니다.

## agent를 처음 실행할 때

적용한 hook과 권한 규칙은 agent에서 폴더를 신뢰해야 모두 작동합니다.

- **Claude:** 처음 실행할 때 나오는 신뢰 확인을 수락해야 hook과 허용 규칙이 적용됩니다. 확인·거부 규칙은 바로 적용됩니다.
- **Codex:** 폴더를 신뢰하기 전에는 거부 규칙을 포함한 권한 규칙과 hook이 모두 꺼져 있습니다. hook은 `/hooks`에서도 따로 신뢰해야 합니다.

## 기존 파일

- 검토 화면에서 적용하기 전에는 프로젝트 파일을 바꾸지 않습니다. 단, 화면에서 agent 설치를 선택하면 그 설치는 바로 시스템에 반영됩니다.
- 기존 문서에는 표시된 관리 블록만 추가합니다. 같은 경로에 내용이 다른 파일이 있으면 덮어쓸지 건너뛸지 묻습니다. 이름이 같은 다른 skill이 이미 있으면 설치하지 않습니다.
- 수정하기 전의 파일은 `.harness/backups/`에 남깁니다.
- 적용이 중단되면 같은 폴더에서 다시 실행해 끝나지 않은 항목만 재시도합니다.
- 설정을 마친 프로젝트에서 다시 실행하면 상태를 읽기 전용으로 확인합니다. `h`를 누르면 hook을 추가하거나 끄거나 삭제하고, `s`를 누르면 skill을 추가하거나 제거할 수 있습니다. 다른 설정 변경은 아직 지원하지 않습니다.

## preset

도구에 기본 preset 두 개가 들어 있습니다. 네트워크 없이 쓸 수 있습니다.

| preset     | 용도                           | 경로                               | DB   | 스크립트                   |
| ---------- | ------------------------------ | ---------------------------------- | ---- | -------------------------- |
| `basic`    | 지시서 중심의 개발             | 지시서, 참고 문서, 산출물, 스크립트 | 사용 | `complete-instruction.mjs` |
| `research` | 참고 문서와 산출물 중심의 조사 | 지시서, 참고 문서, 산출물          | 없음 | 없음                       |

- 권한 규칙은 켜져 있습니다. Git 조회는 허용하고, commit·push 등은 확인하며, 강제 push·재귀 삭제 명령은 거부합니다. 명령의 앞부분만 비교하므로 모든 우회를 막지는 못합니다.
- 세션을 시작할 때 진행 중인 지시서를 알려 주는 hook(Claude, Codex)과 `find-skills` skill은 꺼져 있습니다. 필요하면 화면에서 켭니다.
- `node .scripts/complete-instruction.mjs 0001`은 지시서 `0001`을 완료 폴더로 옮기고 완료 기록을 남깁니다.

여러 프로젝트에 같은 구성을 쓰려면 preset 저장소를 만듭니다. 형식은 [BUNDLE_SPEC](https://github.com/zerotymer/agent-harness-initializer/blob/main/references/BUNDLE_SPEC.md)에 있고, [examples](https://github.com/zerotymer/agent-harness-initializer/tree/main/examples)에 예제가 두 개 있습니다. 저장소를 가져올 때 그 안의 코드를 실행하지 않습니다. hook 스크립트는 설치 후 agent가 실행하므로, 적용 전에 검토 화면에서 내용을 확인하세요.

## 개발

```sh
npm ci
npm test
npm run typecheck && npm run lint && npm run format:check
```

설계 문서는 [references/](https://github.com/zerotymer/agent-harness-initializer/tree/main/references), 배포 절차는 [RELEASING](https://github.com/zerotymer/agent-harness-initializer/blob/main/references/RELEASING.md)에 있습니다.

## 라이선스

[MIT](LICENSE)
