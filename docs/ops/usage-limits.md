# 사용량 한도, 서버 전용 쓰기, 계정 삭제

README에서 옮겨 온 설정 설명이다. 기준 코드: `platform/lib/usage-limits.ts`, `platform/lib/generator-runs.ts`, `platform/lib/supabase/admin.ts` (2026-12-11 확인).

**아래 숫자는 코드에 적힌 기본값일 뿐, 출시 정책이 아니다.** 실제 출시 한도는 출시 전에 정한다. 로컬 개발에서는 `platform/.env.local`에서 한도를 크게 풀어 두고 쓴다 (`.env.local`은 커밋되지 않으므로 이 저장소로는 값을 확인할 수 없다).

모든 변수는 `platform/.env.local`에 두는 서버 전용 값이다. `NEXT_PUBLIC_`를 붙이지 않는다.

## 서버 전용 쓰기

| 이름 | 용도 |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | 프로젝트 행 쓰기, 사용량 기록, 계정 삭제가 모두 이 키로 간다 (`platform/lib/supabase/admin.ts`). 플랫폼 DB를 `platform/supabase/schema.sql`로 만들었다면 **필수**다 (사용자의 직접 쓰기가 이미 막혀 있음). 없으면 개발에서는 경고와 함께 사용자 세션으로 쓰고, 운영(`NODE_ENV=production`)에서는 503. |
| `APP_BUILDER_ALLOW_NO_SERVICE_KEY` | `1`이면 운영에서도 위 키 없이 동작. 쓰지 말 것. |
| `APP_BUILDER_USAGE_KEY_SALT` | 위 키가 있으면 필수, 32자 이상 (`openssl rand -hex 32`). 없거나 짧으면 유료 작업이 503으로 거절되고 오류가 한 번 기록된다. 사용량은 정규화한 이메일의 솔트 해시별로 센다. 그래서 계정을 지우고 다시 만들어도 한도가 초기화되지 않는다. 솔트를 바꾸면 모두의 기록이 초기화된다. |

## 사람별 한도 (최근 24시간, 코드 기본값)

| 이름 | 기본값 | 세는 것 |
|---|---|---|
| `APP_BUILDER_MAX_QUESTIONS_PER_DAY` | 60 | 설계 대화 턴 |
| `APP_BUILDER_MAX_GENERATIONS_PER_DAY` | 10 | 앱을 만드는 턴 |
| `APP_BUILDER_MAX_MODIFICATIONS_PER_DAY` | 30 | 수정 턴 |
| `APP_BUILDER_MAX_APK_BUILDS_PER_DAY` | 3 | APK 빌드 |
| `APP_BUILDER_MAX_PROJECTS_PER_USER` | 20 | 프로젝트 수 (기간 없음) |
| `APP_BUILDER_MAX_DEVICES_PER_USER` | 3 | 기기 연결 수 (`platform/lib/device-link.ts`) |

## 서버 전체 한도

| 이름 | 기본값 | 뜻 |
|---|---|---|
| `APP_BUILDER_MAX_GLOBAL_PAID_TURNS_PER_DAY` | 300 | 하루 전체 생성 + 수정 |
| `APP_BUILDER_MAX_GLOBAL_APK_BUILDS_PER_DAY` | 20 | 하루 전체 APK 빌드 |
| `APP_BUILDER_MAX_CONCURRENT_GENERATIONS` | 3 | 동시에 도는 채팅 턴 |
| `APP_BUILDER_MAX_CONCURRENT_TURNS_PER_USER` | 1 | 한 사람의 동시 턴 |
| `APP_BUILDER_GENERATOR_TIMEOUT_MINUTES` | 45 | 생성기 한 번의 상한 (1~120으로 자름). 넘으면 끊고 시간 초과로 알림. 모델 호출 예산은 이 값에서 15분을 뺀 것 (`APP_BUILDER_BUILD_BUDGET_MS`로 직접 지정 가능). |

## 잠금 (작업 중 표시)

| 이름 | 기본값 | 뜻 |
|---|---|---|
| `APP_BUILDER_CHAT_LOCK_STALE_MINUTES` | 15 | 채팅 턴 잠금이 이보다 오래되면 풀린 것으로 본다 |
| `APP_BUILDER_APK_LOCK_STALE_MINUTES` | 60 | APK 빌드 잠금. 넘으면 실패로 기록 |

잠금이 3분 넘게 걸려 있으면 주인에게 "잠금 풀기" 버튼이 보인다 (`POST /api/projects/<slug>/unlock`, `UNLOCK_AFTER_MS`).

## 적용 순서

1. `platform/supabase/migrations/2026-12-01_usage_events.sql` 적용
2. 서비스 키와 솔트를 넣고 재시작
3. `platform/supabase/migrations/2026-12-01_server_only_project_writes.sql` 적용

## 계정 삭제

- 중간에 멈춘 계정 삭제는 다음 삭제 요청이나 `node --env-file=.env.local scripts/sweep-account-deletions.mjs` (`platform/`에서 실행)가 마저 끝낸다. 운영에서는 이 스크립트를 주기적으로 (예: 15분마다) 돌린다.

## 출시 전 확인 (플랫폼 계정)

- 플랫폼 Supabase Auth 설정에서 이메일 변경은 **꺼 둔다** (또는 가입 때 사용량 키를 고정). 사용량 키가 현재 주소에서 나오므로, 주소를 바꾸면 하루 한도가 0부터 다시 시작한다.
- 플랫폼 로그인은 이메일 + 비밀번호뿐이고, 계정 삭제 때 현재 비밀번호를 묻는다. 다른 로그인 방식(OAuth, 매직 링크)을 넣으면 삭제 확인 방법도 새로 필요하다.

## 점검

`node platform/scripts/probe-server.mjs` — 오프라인. 서버 전용 쓰기, 사용량 한도, 동시 실행 상한, 생성기 실행 수명, 계정 삭제를 가짜 Supabase 클라이언트로 돌린다.
