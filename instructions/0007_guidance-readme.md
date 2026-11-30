# 0007 — agent 안내 파일과 프로젝트 README

> UUID: a293964c-a095-49f4-be9b-3b694ef55108
> Status: TODO

## 목표

설치·확인을 마친 선택 agent에 맞춰 `CLAUDE.md`·`AGENTS.md`와 프로젝트 `README.md`를 생성한다.

## 선행

- 0004 디렉터리 구조, 0006 agent 어댑터

## 근거

- `references/SPEC.md` §3 최초 안내 파일과 README

## 작업

- Claude는 `CLAUDE.md`, Antigravity·Codex·Pi는 `AGENTS.md`. 여러 agent가 `AGENTS.md`를 공유하면 공통 정책은 한 번만 쓰고 agent별 내용은 관리 블록으로 구분한다.
- 내장 템플릿으로 항상 생성한다. 지시서 규약은 다시 쓰지 않고 `instructions/README.md`를 따르라고 안내한다. 생성하지 않은 선택 경로·DB는 넣지 않는다.
- `README.md`: 선택한 agent, 준비한 경로와 Git 정책, 사용 시작 방법, 설치 미완료 항목, 참고 문서 수동 배치 방법. 기술 스택이나 실행 명령을 지어내지 않는다.
- 기존 파일은 원문을 보존하고 관리 블록만 추가·갱신한다. agent가 없으면 이 단계는 실행하지 않는다.

## 완료 조건

- SPEC §11-15, 16을 검증하는 테스트가 통과한다.
