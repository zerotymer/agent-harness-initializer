# 0004 — 디렉터리 구조·Git 규칙·instructions 규칙 문서

> UUID: 41743b56-f28e-4874-b53a-e477dea374d6
> Status: TODO

## 목표

경로 선택에 따른 디렉터리, `.gitignore` 관리 블록, `instructions/README.md`를 생성한다. agent가 없을 때의 결과물은 이 지시서 범위로 완성된다.

## 선행

- 0003 변경 계획과 로컬 적용 엔진

## 근거

- `references/SPEC.md` §4 디렉터리와 Git 정책, §5, §6 지시서 폴더 규칙 문서·작성·완료 규약

## 작업

- `instructions`는 필수, `references`·`.output`·`.scripts`는 선택이며 이름을 바꿀 수 있다. 선택 경로끼리 의존하지 않는다.
- `instructions/completed.log`(빈 파일)와 `instructions/.completed/`를 만든다. 비어 있는 `.completed`·`references`·`.scripts`에는 `.gitkeep`을 둔다.
- `.gitignore`: 없으면 생성, 있으면 관리 블록 추가·갱신. 실제 선택 경로로 규칙을 만들고 생성하지 않은 경로의 규칙은 넣지 않는다. `!/instructions/README.md`, `!/instructions/completed.log`, `.completed` 예외를 포함한다.
- `instructions/README.md`를 항상 생성한다. 폴더 용도, `NNNN_TITLE.md`(0000부터·머리말 UUID) 작성 규칙, `<UUID>.md` 보관, `completed.log` 형식(`순번 | UUID | 제목 | 상태 | 변경일`, 상태는 항상 `DONE`), 하위 파일별 Git 정책, DB를 만든 경우 위치와 관리 책임을 실제 생성 항목만 기록한다.
- Git 저장소가 없으면 Git 검증을 못 했다고 표시한다. 상위 ignore 규칙·`.git/info/exclude` 충돌과 이미 추적 중인 제외 대상은 결과에 표시하고 인덱스를 바꾸지 않는다.

## 완료 조건

- SPEC §11-2, 3, 4, 17과 §11-18의 README 생성 부분을 검증하는 테스트가 통과한다.
