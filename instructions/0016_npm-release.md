# 0016 — npm 배포 준비 (GitHub Actions)

> UUID: e5190e14-d290-491d-ad6e-4caec8574ad8
> Status: IN_PROGRESS

## 목표

`npx agent-harness-initializer`로 실행할 수 있도록 npm 공개 배포를 준비한다. 배포는 GitHub Actions로 한다(2026-12-22 사용자 결정).

## 선행

- 0015

## 결정

- 배포 방식: GitHub Actions(사용자 결정). 저장소에 npm 토큰을 두지 않고 trusted publishing(OIDC)을 쓴다.
- `v*` 태그를 push하면 검사 후 `npm stage publish`로 올리고, 관리자가 npm에서 2FA로 승인해야 공개된다. 새 trusted publisher의 기본 허용 범위이며 npm이 권장한다.
- 아래는 제안값이며 사용자가 PR에서 확인한다: 라이선스 MIT, 첫 버전 `0.1.0`, 기본 preset 저장소 없이 내장 기본값만 제공.

## 작업

1. `package.json`: 공개 배포에 필요한 항목(버전, 라이선스, 저장소)을 채우고 `private`를 없앤다. 패키지에는 실행에 필요한 파일만 넣는다.
2. `LICENSE`, 사용자용 `README.md`를 작성한다.
3. `.github/workflows/release.yml`: 태그와 버전 일치, main 포함 여부, 전체 검사를 확인한 뒤 배포한다. OIDC 권한은 배포 작업에만 준다.
4. `references/RELEASING.md`: 최초 1회 설정과 이후 배포 절차를 기록한다.

## 완료 조건

- 패키지 내용과 배포 명령을 dry-run으로 확인하고, CI가 통과한다.
- 실제 게시, npm 계정 설정, 태그 push는 사용자가 한다. 이 지시서에서 수행하지 않는다.
