# 0015 — 세 OS CI 구성과 OS별 실패 수정

> UUID: ee826ce8-8deb-49e3-b5d2-e9ff4cd642e6
> Status: IN_PROGRESS

## 목표

SPEC §10이 정한 Linux·macOS·Windows 검증을 GitHub Actions로 자동화하고, 처음 실행에서 드러나는 OS별 실패를 고친다. 배포 준비(0016 이후)의 선행 작업이다.

## 선행

- 0012, 0014

## 근거

- `references/SPEC.md` §10 지원 OS, §11-1, §11-10
- 지금까지의 검증은 Linux에서만 했다. 0014의 강제 종료 테스트는 Windows에서 건너뛴다.

## 작업

### 1. CI 워크플로

- `.github/workflows/ci.yml`: push마다 실행하고, 외부 fork의 PR에서도 실행한다. 권한은 `contents: read`만 준다.
- 테스트: 세 OS의 Node 24 최신과, Linux의 최소 버전(24.15.0)·Node 26.
- 정적 검사(typecheck, lint, format:check)는 Linux에서 한 번만 한다.
- 패키지 확인: 세 OS에서 `npm pack`한 파일을 공백·한글 경로에서 `npx`로 실행해, 비대화형 안내·종료 코드 1·파일 미생성을 확인한다.

### 2. 테스트의 OS 의존 제거

- 가짜 명령(shebang 스크립트)을 Windows에서는 `.cmd`로 만들어 실제 실행 경로를 검증한다.
- PATH 구분자, 경로 구분자, 줄바꿈(`.gitattributes`), `npx` 직접 실행에 의존하는 부분을 고친다.
- Windows에 없는 기능(파일 권한, POSIX 신호)만 건너뛰고, 이유를 테스트에 적는다. 강제 종료 시나리오(0014의 4·7)는 Windows에서도 실행한다.

### 3. 제품 코드 확인

실패가 테스트가 아니라 제품 문제이면 제품을 고친다. 미리 의심되는 곳:

- 원격 preset checkout이 사용자의 `core.autocrlf`에 따라 파일 내용과 해시를 바꾸는지
- `cmd.exe /c`로 실행할 때 명령 경로와 인자에 모두 공백이 있으면 동작하는지

## 완료 조건

- 모든 CI 작업이 통과한다.
- 건너뛰는 테스트마다 이유가 있고, 제품 결함을 숨기려고 건너뛴 것이 없다.
- 발견한 문제와 수정이 이 지시서의 "결과" 절에 기록된다.

## 결과

첫 실행에서 Linux는 통과했고 macOS 4건, Windows 2건이 실패했다.

제품 결함(수정함):

- **원격 preset의 줄바꿈:** 사용자의 `core.autocrlf`가 켜져 있으면(Windows의 일반적인 설정) 받은 파일이 CRLF로 바뀌어 내용과 lock 해시가 OS마다 달랐다. checkout에 `core.autocrlf=false`, `core.eol=lf`를 지정했다. 저장소가 `.gitattributes`로 직접 지정한 줄바꿈은 그대로 따른다.
- **Windows `.cmd` 실행:** 명령 경로와 인자에 모두 공백이 있으면(`C:\Program Files\nodejs\npx.cmd`와 공백이 든 로컬 skill 경로) `cmd.exe`가 바깥 따옴표를 벗겨 실행하지 못했다. `cmd.exe /d /c call <경로> <인자>`로 바꿨다.

테스트 문제(수정함): 임시 폴더의 심볼릭 링크(macOS `/var`)와 짧은 이름(Windows `RUNNER~1`), shebang 스크립트, PATH 구분자 `:`, `npx` 직접 실행.

Windows에서 건너뛰는 테스트와 이유:

- 실행 권한 비트·디렉터리 권한이 필요한 것: Windows에 없는 기능이다. 쓰기 실패 후 재시도는 `interrupt.test.tsx`의 시나리오 3이 대신 검증한다.
- 심볼릭 링크를 만드는 preset 테스트: Windows에서는 별도 권한이 필요하다.
- SIGTERM·SIGHUP(0014의 시나리오 9): Windows는 이 신호를 알리지 않고 프로세스를 끝낸다. 강제 종료 시나리오 4·7은 Windows에서도 통과한다.
- 클립보드의 POSIX 도구 테스트: Windows는 `clip.exe`만 쓴다. `clip.exe`로 실제 복사하는 것은 자동으로 검증하지 않는다.

CI로 확인하지 못하는 것: 실제 터미널에서의 TUI 조작, 실제 agent 설치와 agent의 hook 실행.
