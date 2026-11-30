# 0010 — hook 등록

> UUID: d7c119ad-5223-446e-b564-21eaee38c988
> Status: TODO

## 목표

선정한 agent 한 종류에서 hook 등록을 구현한다.

## 선행

- 0008 preset 저장소
- **사용자 결정: 대상 agent, hook 스크립트 배치 위치, 이벤트 계약(SPEC §12).** 결정 전에는 조사 결과만 제시하고 구현하지 않는다.

## 근거

- `references/SPEC.md` §8 Hook 설치, `references/BUNDLE_SPEC.md` §5 템플릿과 hook 계약
- `references/PREVIOUS_DESIGN_REVIEW.md` §3 과제 4(hook 실행 계약)

## 작업

- 대상 agent의 공식 문서로 hook 이벤트·설정 파일 위치·등록 형식을 확인해 어댑터에 정의한다.
- hook은 agent 설정 파일에 등록하고, 스크립트는 그 설정이 참조하는 위치에 둔다. `.scripts` 경로에 의존하지 않는다.
- 기존 hook을 보존하고 안정적인 ID로 중복 등록을 막는다. 설정은 임시 파일로 검증한 뒤 교체하고 복구 사본을 남긴다.
- 설치 중 hook 코드를 실행하지 않는다. 미리보기에서 코드·이벤트·설정 변경을 보여준다.
- 생성한 경로만 `HARNESS_*` 환경 변수로 전달한다.
- 등록한 hook을 `.harness/history.jsonl`에 추가 기록한다.

## 완료 조건

- SPEC §11-7을 검증한다. `.scripts`를 생성하지 않아도 hook이 동작한다.
