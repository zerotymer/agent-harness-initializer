# 0008 — preset 저장소 가져오기·검증과 설정 파일

> UUID: c9bc33b6-37de-4010-8999-49bfe9aa4eb5
> Status: TODO

## 목표

`references/BUNDLE_SPEC.md`의 카탈로그·manifest 규격을 구현하고 `harness.json`·`harness.lock.json`을 기록한다.

## 선행

- 0003 변경 계획과 로컬 적용 엔진, 0001의 원격 가져오기 방식 결정

## 근거

- `references/BUNDLE_SPEC.md` 전체, `references/SPEC.md` §5 설정과 상태 파일, §9

## 작업

- 카탈로그·manifest의 JSON Schema를 만들고 엄격하게 검증한다(추가 필드·중복 ID·잘못된 참조·미지원 schemaVersion·누락 파일·경로 이탈을 적용 전에 거부).
- 원격 HTTPS 저장소는 ref를 commit으로 해석해 임시 경로로 가져온다. 저장소의 hooks·submodule·LFS·빌드 스크립트를 실행하지 않는다. 크기·파일 수·시간 제한을 둔다. 로컬 디렉터리 소스도 지원한다.
- 내장 기본 preset을 제공한다. preset은 agent 선택을 바꾸거나 설치 명령을 주입할 수 없다.
- `harness.json`(선택 결과)과 `harness.lock.json`(출처·리비전·해시만)을 기록한다. 설치 결과·절대 경로·자격증명은 공유 파일에 넣지 않는다. agent가 없어 경로만 적용한 경우 `harness.json`을 만들지 않는다.
- 같은 규격의 예제 preset 저장소 두 개를 만든다.

## 완료 조건

- SPEC §11-11, 12와 BUNDLE_SPEC §8 검증 기준을 만족한다.
