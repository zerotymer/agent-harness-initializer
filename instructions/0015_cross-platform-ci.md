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

(작업 중 기록)
