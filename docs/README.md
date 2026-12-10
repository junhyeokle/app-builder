# 문서 목록

`docs/` 안의 문서와 저장소의 다른 주요 문서. 지금 상태는 언제나 [STATUS.md](STATUS.md)가 기준이다.
"기록"이라고 적은 문서는 그날의 내용을 그대로 두었고, 맨 위에 2026-12-11 기준 상태 표시를 붙였다.

## 현황

- [STATUS.md](STATUS.md) — 되는 것 / 일부 / 아직 / 뺀 것 / 최근 고친 것 / 결정할 것 / 확인 덜 된 것
- [../README.md](../README.md) — 무엇인지, 사용 흐름, 구조, 로컬 실행, 점검 스크립트, 안전 모델, 배포 조건
- [../FEATURE_GAPS.md](../FEATURE_GAPS.md) — 생성 앱이 못 하던 것 (2026-12-01 기록 + 줄마다 지금 상태)
- [../ROADMAP.md](../ROADMAP.md) — 2026-10~11 작업 기록 (맨 위에 항목별 지금 상태)
- [../MILESTONES.md](../MILESTONES.md) — V0.1 마일스톤 기록
- [../PROBLEM.md](../PROBLEM.md) — 초기 사용 중 발견한 문제와 2026-11-04 감사 기록
- [../THOUGHT.md](../THOUGHT.md) — 2026-10 아이디어 메모 (맨 위에 지금 상태)

## 운영·설정

- [ops/preview-origin.md](ops/preview-origin.md) — 미리보기 주소 분리 설정
- [ops/usage-limits.md](ops/usage-limits.md) — 사용량 한도, 서버 전용 쓰기, 계정 삭제
- [ops/load-check.md](ops/load-check.md) — 열어 보기 검사의 동작과 한계
- [../relay/README.md](../relay/README.md) — 로그인 중계 (경로, 로그인 방식, 개발 스위치, Cloud Run 명령)
- [../platform/README.md](../platform/README.md) — 플랫폼 코드 안내
- [../app-template/README.md](../app-template/README.md), [../app-template/src/ui/README.md](../app-template/src/ui/README.md) — 생성 앱 뼈대, UI 키트
- [../generator/apps-db/migrations/README.md](../generator/apps-db/migrations/README.md) — 앱 DB 마이그레이션 (손으로 적용)
- [../generator/apps-db/harness/README.md](../generator/apps-db/harness/README.md) — 로컬 DB 시험 장치

## 설계

- [research/owner-decisions-2026-12-07.md](research/owner-decisions-2026-12-07.md) — 소유자 결정 기록 (12-07~12-10, 일부는 12-11에 바뀜)
- [research/data-spec-design.md](research/data-spec-design.md) — 앱 데이터 양식과 컴파일러 (구현됨)
- [research/shared-data-design.md](research/shared-data-design.md) — 앱 안의 공유 데이터 (방향 구현됨)
- [research/isolation-options.md](research/isolation-options.md) — 앱 격리 방식 (결정됨)
- [research/generation-pipeline-design.md](research/generation-pipeline-design.md) — 단계별 생성 (1단계 구현)
- [research/device-link-design.md](research/device-link-design.md) — 기기 연결 (코드 있음)
- [research/calc-parts-design.md](research/calc-parts-design.md) — 계산 부품 (설계만)
- [research/creator-connection-design.md](research/creator-connection-design.md) — 내 Supabase 연결 (설계만)
- [research/platform-services-design.md](research/platform-services-design.md) — 바깥 기능과 요금제 (대부분 보류)
- [research/app-services-design.md](research/app-services-design.md) — 앱 서비스 백엔드 (기록)
- [research/kit-design-spec-2026-12-10.md](research/kit-design-spec-2026-12-10.md) — UI 키트 디자인 규격 v2 (대부분 반영)
- [research/generator-design-guidelines-draft.md](research/generator-design-guidelines-draft.md) — 생성 AI용 디자인 안내 초안 (연결 안 됨)

## 조사·점검 기록

플랫폼 화면과 시안 점검 (2026-12-10):

- [research/platform-ux-audit-2026-12-10.md](research/platform-ux-audit-2026-12-10.md) — 플랫폼 화면 점검 25건 (5건 고침, 4건 일부)
- [research/design-board-ux-review-2026-12-10.md](research/design-board-ux-review-2026-12-10.md), [research/design-board-tidy-review-2026-12-10.md](research/design-board-tidy-review-2026-12-10.md) — 설계서 시안 검토
- [research/dashboard-ux-review-2026-12-10.md](research/dashboard-ux-review-2026-12-10.md), [research/dashboard-v4-review-2026-12-10.md](research/dashboard-v4-review-2026-12-10.md) — 대시보드 시안 검토
- [research/ux-patterns-2026-12-10.md](research/ux-patterns-2026-12-10.md) — 앱 종류별 UX 관행

보안 검토:

- [research/app-wall-security-review.md](research/app-wall-security-review.md) — 앱 벽 초안 공격 (X1~X10)
- [research/heavy-test-2026-12-06/review-spec.md](research/heavy-test-2026-12-06/review-spec.md), [review-spec-3](research/heavy-test-2026-12-06/review-spec-3.md), [review-spec-4](research/heavy-test-2026-12-06/review-spec-4.md), [review-spec-5](research/review-spec-5.md) ~ [review-spec-14](research/review-spec-14.md) — 데이터 양식 보안 검토 라운드
- [research/review-calc-parts-1.md](research/review-calc-parts-1.md), [2](research/review-calc-parts-2.md), [3](research/review-calc-parts-3.md) — 계산 부품 설계 검토

시험과 측정:

- [research/model-comparison-2026-12-02/README.md](research/model-comparison-2026-12-02/README.md) — 모델 3개 × 앱 5개 비교 (판정: [judge-ab](research/model-comparison-2026-12-02/judge-ab.md), [judge-cd](research/model-comparison-2026-12-02/judge-cd.md), [judge-e](research/model-comparison-2026-12-02/judge-e.md))
- [research/heavy-test-2026-12-06/](research/heavy-test-2026-12-06/) — 무거운 앱 시험: [coverage-audit](research/heavy-test-2026-12-06/coverage-audit.md), [model-comparison](research/heavy-test-2026-12-06/model-comparison.md), [generation-stage1-report](research/heavy-test-2026-12-06/generation-stage1-report.md), [review-generation](research/heavy-test-2026-12-06/review-generation.md), [data-spec-m1-report](research/heavy-test-2026-12-06/data-spec-m1-report.md), [core-gap-report](research/heavy-test-2026-12-06/core-gap-report.md), [review-core-gap](research/heavy-test-2026-12-06/review-core-gap.md)
- [research/records-and-rules-measurement.md](research/records-and-rules-measurement.md) — "기록과 규칙" 방식 측정

외부 조사:

- [research/capability-catalog.md](research/capability-catalog.md) — 생성 앱 역량 목록 (2026-12-01)
- [research/research-integrations.md](research/research-integrations.md) — 키 없는 연동
- [research/toss-payments.md](research/toss-payments.md) — 토스페이먼츠
- [research/supabase-platform-facts-2026-12-07.md](research/supabase-platform-facts-2026-12-07.md) — Supabase 사실 확인
- [research/design-sources-2026-12-09.md](research/design-sources-2026-12-09.md) — 공개 디자인 자료와 라이선스

2026-11 독립 감사:

- [../app_platform_audit/reports/FINAL_REPORT.md](../app_platform_audit/reports/FINAL_REPORT.md) — 최종 보고 (맨 위에 항목별 지금 상태)
- [../app_platform_audit/reports/REMEDIATION_LOG.md](../app_platform_audit/reports/REMEDIATION_LOG.md) — 수정 기록
- 나머지(`sessions/`, `evidence/`, `registry/`, `reviews/`)는 감사 과정 기록이다. 고치지 않았다.

## 시안 (실제 화면에 적용 안 됨)

HTML을 브라우저로 직접 연다.

- `mockups/design-board/` — 설계서 시안 (round 7~11, tidy). 실제 설계서는 이보다 단순하게 만들어짐
- `mockups/dashboard/` — 대시보드 시안 (v1~v5). 실제 대시보드는 이보다 훨씬 작음
- `mockups/platform-fixes/` — 플랫폼 수정 미리보기
- `mockups/platform-design/` — 플랫폼 새 디자인 3안: [a-warm](mockups/platform-design/a-warm/NOTES.md), [b-clean](mockups/platform-design/b-clean/NOTES.md), [c-sunset](mockups/platform-design/c-sunset/NOTES.md). 아직 고르지 않음
- [../experiments/ui-parts-spike/REPORT.md](../experiments/ui-parts-spike/REPORT.md) — UI 부품 실험 (실제 키트의 바탕)
