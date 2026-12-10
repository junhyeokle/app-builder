# App Builder

> 지금 무엇이 되고 무엇이 안 되는지는 **[docs/STATUS.md](docs/STATUS.md)** 에 한 장으로 있다. 이 README와 다르면 STATUS가 맞다. 문서 목록은 [docs/README.md](docs/README.md).

코딩을 모르는 사람이 한국어로 대화하면 실제 모바일 앱(Expo / React Native)을 만들어 주는 플랫폼이다.
AI가 먼저 고칠 수 있는 설계서(설계서)를 쓰고, 만든 사람이 확인한 뒤에 앱을 만든다.
만든 앱은 브라우저에서 미리 보고, 채팅으로 고치고, 앱마다 있는 대시보드에서 관리한다.
여러 사람이 같은 데이터를 쓰는 앱은 플랫폼이 운영하는 공유 DB와 로그인 중계(relay) 위에서 돈다.

마지막 갱신: 2026-12-11 (`main` `1a6423a` 기준).

## 1. 사용 흐름 (지금 실제로 이렇게 동작함)

1. 플랫폼에 이메일과 비밀번호로 로그인한다.
2. 첫 화면에서 만들고 싶은 앱을 적는다. 새 프로젝트는 항상 프리폼이다 (정해진 템플릿 없음).
3. AI가 짧게 대화하고, **첫 답이나 두 번째 답**에서 설계서를 대화 옆에 띄운다. 설계서에는:
   - 기능 (켜고 끌 수 있음. AI가 넣은 것은 "AI가 추가" 표시와 "왜?" 버튼)
   - 화면
   - 디자인: 분위기 14가지 중 하나, 밝게 / 어둡게 / 폰 따라가기, 직접 고른 색
   - 함께 쓰기: 여러 사람이 같은 데이터를 쓰는지 혼자 쓰는지, 누가 무엇을 보고 바꾸는지 한 줄씩
   - 로그인 방식: 이메일 확인 후 사용 / 가입만 하면 바로 사용 / 아이디만 입력 / 로그인 없음
4. 플랫폼이 못 만드는 것을 요청하면, 대화에서 "아직 안 돼요"라고 말하고 가장 가까운 대안을 제안한다. 대답으로 대안을 받을지 정한다. 빌드를 막는 관문은 없다. 설계서에는 "아직 안 되는 것" 목록만 남는다.
5. 설계서를 고친 뒤 **"이대로 만들기"** 를 눌러야만 빌드가 시작된다.
6. 빌드: 코드 작성 → 타입 검사 → 웹 내보내기 → 화면 없는 Chrome으로 열어 보기 → 미리보기. 중간에 실패하면 자동 수리(최대 4번)한다.
7. 실패하면 어느 단계에서 멈췄는지 알려 주고, "자세히"로 실제 오류 끝부분을 보여 준다 (비밀값은 가림. 운영에서는 기본으로 꺼짐).
8. 만든 뒤 채팅: 먼저 질문인지 변경 요청인지 가른다. 질문은 답만 하고, 변경은 수정 파이프라인으로 가서 검사를 통과하면 반영, 실패하면 되돌린다.
9. 대시보드: 앱 상태, 공유 링크와 QR(2시간짜리), 앱 데이터 보기·고치기·지우기, 바꾼 기록, 웹 링크 멈추기, 이름 바꾸기, 앱 지우기. 여러 사람 앱이면 주인 코드, 사장님 자리 비우기, 로그인 방식 바꾸기, 데이터 다시 만들기.
10. 원하면 코드를 zip으로 받거나 안드로이드 APK를 만든다 (EAS Build).

## 2. 상태 요약

자세한 근거와 전체 목록은 [docs/STATUS.md](docs/STATUS.md).

| 영역 | 상태 | 한 줄 |
|---|---|---|
| 대화 → 설계서 → 빌드 | ✅ 됨 | 프리폼만. "이대로 만들기"로 시작 |
| 자동 수리, SQL 다시 쓰기, 열어 보기 검사 | ✅ 됨 | 수리 4번, SQL 2번, 가짜 백엔드 탓 오류는 경고 |
| 만든 뒤 채팅 (질문 / 수정) | ✅ 됨 | 실패하면 되돌림 |
| 미리보기 주소 분리 | ✅ 됨 | 설정은 [docs/ops/preview-origin.md](docs/ops/preview-origin.md) |
| 모델 고르기 | ✅ 됨 | 기본 모델 없음. 환경 변수 두 개 필수 |
| UI 키트 | ✅ 됨 | 부품 55개, 분위기 14개, 차트 색 |
| 앱별 대시보드 | ✅ 됨 | 시안보다 훨씬 작은 범위 |
| 사용량 한도 | 🟡 일부 | 코드는 있음. 출시 때 숫자는 출시 전에 정함 |
| 여러 사람이 쓰는 앱 | 🟡 일부 | 역할, 초대 코드, 계산 값, 한도는 됨. 승인 가입, 사진 올리기, 서버 동작, 실시간은 아직 |
| 실제 폰에서 여러 사람 앱 | 🟡 일부 | 중계가 노트북에서만 돎 |
| 기기 연결 (센서 장치 → 앱) | 🟡 일부 | 코드는 있음. DB 적용 여부 확인 안 됨 |
| 플랫폼 새 디자인 | 🟡 일부 | 시안만 (`docs/mockups/platform-design/`) |
| 배포 | ⬜ 아직 | 한 대의 컴퓨터에서만 돎 |
| 결제, 전화번호 로그인, 앱 안 AI, 푸시 | ⬜ 아직 | 요청하면 대화에서 "아직 안 돼요" |
| iOS, 스토어 제출 | ❌ 뺌 | 지금 범위 밖 |
| 새 프로젝트를 템플릿으로 만들기 | ❌ 뺌 | 예전 템플릿 프로젝트용 코드만 남음 |

2026-12-11 변경의 브라우저 확인은 진행 중이다. 통과했다고 적지 않는다.

## 3. 구조

```
 브라우저 (만든 사람)
    │  로그인, 대화, 설계서, 대시보드
    ▼
 platform/  Next.js 서버 (한 프로세스) ──────────────► 플랫폼 DB (Supabase A)
    │  generator/*.js를 자식 프로세스로 실행               platform_projects, 플랫폼 계정,
    │  /preview/<slug>/<token>/  (별도 주소)              사용량 기록
    │  /api/relay  (중계를 노트북에서 돌릴 때)
    ▼
 generator/  Node 스크립트 ──► AI 모델 (Claude / Gemini)
    │  freeform-analyze.js (대화, 설계서)
    │  freeform.js (빌드), freeform-modify.js (수정), post-build-chat.js (질문/변경 가르기)
    │  build-apk.js (EAS)
    ├──► 로컬 디스크: GENERATED_PROJECTS_DIR/<slug>/  (생성된 Expo 프로젝트, git 스냅샷, dist/)
    │                 .state/  (대화 세션, 로그, 삭제 기록)
    └──► 앱 DB (Supabase B) ◄──── relay/ (로그인 중계, core.js)
            모든 생성 앱의 테이블(접두어),          생성된 앱이 여기로 가입·로그인하고
            공유 데이터 앱의 역할·명단              앱 표시가 붙은 10분짜리 토큰을 받음

 app-template/  Expo 뼈대, UI 키트(src/ui), 웹 대체물(platform-stubs). 생성 프로젝트가 node_modules를 링크로 같이 씀.
```

- DB가 둘인 이유: 2026-11-04까지는 하나였고, 그래서 생성된 앱에 가입한 사람이 같은 계정으로 플랫폼에 로그인할 수 있었다. 지금은 A(플랫폼)와 B(생성된 앱)로 나뉘어 있다.
- 생성 앱끼리는 B를 같이 쓴다. 혼자 쓰는 앱은 테이블 접두어 + "내 데이터만" 규칙(RLS), 여러 사람 앱은 앱 표시(`app` claim) 벽으로 나뉜다.
- 예전 템플릿 파이프라인(`analyze.js`, `generate.js`, `modify.js`)은 예전 템플릿 프로젝트를 위해서만 남아 있다.

## 4. 로컬에서 돌리기

### 준비물

- Node 24 (플랫폼 점검 스크립트 일부는 Node 23.6 이상이 `.ts`를 직접 읽는 기능을 씀)
- git
- Supabase 프로젝트 두 개 (A: 플랫폼, B: 생성 앱)
- Chrome 또는 Chromium (열어 보기 검사)
- Docker (DB 점검 스크립트 중 "LOCAL ONLY" 표시가 있는 것)
- APK를 만들 때만: Expo 계정의 robot 토큰

### 설치

```sh
cd app-template && npm ci      # 생성 프로젝트가 이 node_modules를 링크로 씀
cd ../generator && npm ci
cd ../platform && npm ci
cd ../relay && npm ci          # 중계를 따로 돌릴 때만
```

플랫폼 DB(A): `platform/supabase/schema.sql`을 적용하고 `platform/supabase/migrations/`를 날짜 순서로 적용한다. 앱 DB(B)의 마이그레이션은 `generator/apps-db/migrations/`에 있고 자동으로 적용되지 않는다. 사람이 검토 후 손으로 적용한다 ([generator/apps-db/migrations/README.md](generator/apps-db/migrations/README.md)).

### 환경 변수 (이름과 용도만. 값은 절대 커밋하지 않는다)

`generator/.env` ([generator/.env.example](generator/.env.example) 참고):

| 이름 | 용도 |
|---|---|
| `APP_BUILDER_GENERATION_MODEL` | **필수.** 코드를 쓰고 고치는 모델 id (`generator/lib/llm/catalog.js`). 플랫폼은 프로젝트에서 고른 모델을 대신 넘긴다 |
| `APP_BUILDER_CHAT_MODEL` | **필수.** 대화, 만든 뒤 질문 답, 함께 쓰기 판정에 쓰는 모델 id |
| `APP_BUILDER_SPEC_MODEL`, `APP_BUILDER_SHARED_DECIDE_MODEL` | 선택. 데이터 양식 작성, 함께 쓰기 판정만 다른 모델로 |
| `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` | 모델 제공자 키. 키가 없는 제공자의 모델은 고르기에서 "준비 중" |
| `PLATFORM_DATABASE_URL` | A 연결 문자열 (Session mode pooler) |
| `APPS_DATABASE_URL` | B 연결 문자열. **session mode**(5432 또는 direct)여야 함. SQL 적용 때 연결에 `lock_timeout` / `statement_timeout`을 걸기 때문 (`generator/lib/sql-guard.js`) |
| `APP_BUILDER_SHARED_DATA` | `on`이면 여러 사람 앱 경로를 켬. 꺼져 있으면 모든 앱이 "자기 데이터만" |
| `APPS_SUPABASE_URL`, `APPS_SUPABASE_ANON_KEY`, `APPS_JWT_SECRET` | 중계와 여러 사람 앱용 B 정보 (`relay/README.md`) |
| `RELAY_BASE_URL` | 생성 앱이 부를 중계 주소. 없으면 `<PLATFORM_ORIGIN>/api/relay` |
| `EXPO_TOKEN`, `EAS_ACCOUNT` | APK 빌드용 Expo robot 계정 |
| `GENERATED_PROJECTS_DIR` | 생성 프로젝트를 둘 곳. 기본은 저장소 옆 `app-builder-generated-projects/`. 저장소 **밖**이어야 함 |
| `APP_BUILDER_STATE_DIR` | 세션·로그 폴더. 기본 `GENERATED_PROJECTS_DIR/.state` |
| `APP_BUILDER_CHROME`, `APP_BUILDER_REQUIRE_LOAD_CHECK` | 열어 보기 검사 ([docs/ops/load-check.md](docs/ops/load-check.md)) |
| `APP_BUILDER_GENERATION_EFFORT` | 선택. 생성 노력 수준 `low` / `medium` / `high` / `xhigh` |

`app-template/.env` ([app-template/.env.example](app-template/.env.example)): B의 공개 URL과 anon 키. 생성 앱에 들어간다.

`platform/.env.local` (예시 파일 없음):

| 이름 | 용도 |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | A의 공개 URL과 anon 키 (브라우저 로그인) |
| `SUPABASE_SERVICE_ROLE_KEY`, `APP_BUILDER_USAGE_KEY_SALT` | 서버 전용 쓰기와 사용량 기록 ([docs/ops/usage-limits.md](docs/ops/usage-limits.md)) |
| `APP_BUILDER_MAX_*`, `APP_BUILDER_GENERATOR_TIMEOUT_MINUTES`, `APP_BUILDER_*_LOCK_STALE_MINUTES` | 한도와 잠금 ([docs/ops/usage-limits.md](docs/ops/usage-limits.md)) |
| `PREVIEW_ORIGIN`, `PLATFORM_ORIGIN`, `PREVIEW_TOKEN_SECRET`, `ALLOW_SAME_ORIGIN_PREVIEW`, `ALLOW_SHARED_PREVIEW_ORIGIN` | 미리보기 주소 분리 ([docs/ops/preview-origin.md](docs/ops/preview-origin.md)) |
| `APP_BUILDER_SHOW_ERROR_DETAIL` | "자세히" 켜기 / 끄기. 운영에서는 `1`일 때만 켜짐 |
| `APP_BUILDER_DEV_MODE` | 개발 스위치. `on` **이면서** `NODE_ENV=development`일 때만 켜짐 (Cloud Run에서는 항상 꺼짐). 중계 속도 제한을 풀고 실제 실패 이유를 보여 줌 ([relay/README.md](relay/README.md)) |
| `RELAY_ALLOWED_ORIGINS` | 플랫폼 안 중계 경로의 CORS 허용 주소 |
| `GENERATED_PROJECTS_DIR`, `APP_BUILDER_STATE_DIR` | 생성기와 같은 값 |

### 실행

```sh
cd platform && npm run dev     # http://localhost:3000
```

플랫폼이 생성기 스크립트를 자식 프로세스로 부른다. 생성기를 따로 띄울 필요는 없다. 중계는 기본으로 플랫폼 안 `/api/relay`에서 돈다. 따로 돌리려면 [relay/README.md](relay/README.md).

모델 목록 확인: `node generator/scripts/print-model-catalog.js` (JSON).

## 5. 점검 스크립트

모두 `generator/` 또는 `platform/`에서 `node scripts/<이름>`으로 돈다. 유료 모델 호출은 없다. 실패하면 0이 아닌 코드로 끝난다.

**돈 안 들고 DB도 필요 없음**

| 스크립트 | 보는 것 |
|---|---|
| `generator/scripts/auto-repair-probe.js` | 수리 라운드, 시간 예산, 코드를 지우는 수리 거절, 블록 형식 읽기 |
| `generator/scripts/sql-guard-probe.js` | SQL 검사의 통과 / 거절 판정 (기존 생성 프로젝트의 SQL도 참고로 돌림) |
| `generator/scripts/core-gap-probe.js` | 못 만드는 것을 대화에서 알리고 빌드를 막지 않는지 (가짜 SDK) |
| `generator/scripts/payment-decline-probe.js` | 결제 요청에 "아직 안 돼요"라고 말하는지 |
| `generator/scripts/generation-pipeline-probe.js` | 스트리밍 생성, 잘린 답 이어 받기, 멈춤 감지, 취소 |
| `generator/scripts/llm-layer-probe.js` | 모델 목록, 환경 변수로 모델 고르기, 사용량 계산 |
| `generator/scripts/design-sheet-test.js` | 설계서 검사기가 생성기와 플랫폼에서 같은 결과를 내는지 |
| `generator/scripts/modification-guard-probe.js` | 수정 보호, 미리보기 교체 (임시 git 저장소) |
| `generator/scripts/session-cancel-probe.js` | 취소되거나 죽은 대화 턴의 복구 |
| `generator/scripts/app-identity-probe.js` | 앱 식별자, 프로젝트 저장소 만들기 |
| `generator/scripts/device-link-probe.js` | 기기 연결의 생성기 쪽 (가짜 DB, 가짜 네트워크) |
| `generator/scripts/shared-data-spec-rules-check.js` | 데이터 양식 작성 규칙 (자식 행은 부모를 거쳐야 함 등) |
| `generator/scripts/phone-features-probe.js` | 웹 대체물, 오류 경계, 열어 보기 검사, 안드로이드 권한. **Chrome 필요** |
| `node --no-warnings generator/scripts/ui-kit-check.mjs` | UI 키트: 색 직접 쓰기 금지, 접근성 역할, 모든 분위기의 대비, 차트 색 |
| `platform/scripts/probe-server.mjs` | 서버 전용 쓰기, 사용량 한도, 동시 실행, 계정 삭제 |
| `platform/scripts/probe-preview-token.mjs` | 미리보기 토큰과 주소 |
| `platform/scripts/probe-user-errors.mjs` | 실패 안내, "자세히"가 운영에서 꺼지는지, 비밀값 가림 |
| `platform/scripts/probe-dashboard-guards.mjs` | 대시보드의 다른 사이트 요청 거절, 멈춤 상태 파일 검사 |

**Docker 필요 (로컬 임시 Postgres, 실제 DB 건드리지 않음)**

| 스크립트 | 보는 것 |
|---|---|
| `generator/scripts/app-data-regression.js` | v2 마이그레이션 + 보안 검토 공격 X1~X10 회귀 |
| `generator/scripts/data-spec-probe.js`, `data-spec-m2-probe.js` | 데이터 양식 검사기, 컴파일러, 접근 표 |
| `generator/scripts/data-spec-r3-probe.js`, `data-spec-r4-probe.js`, `data-spec-concurrency-probe.js` | 보안 검토 라운드의 공격 재현, 동시 요청 |
| `generator/scripts/data-spec-serializable-probe.js` | 직렬화 격리의 비용 측정 |
| `generator/scripts/app-wall-probe.js` | 예전 앱 벽 초안 (지금은 v2로 대체됨) |
| `generator/scripts/app-data-admin-probe.js` | 대시보드의 앱 데이터 접근. 끝까지 돌리려면 `APP_DATA_PROBE_DB_URL`에 **버려도 되는** Postgres |
| `generator/scripts/login-methods-check.js` | 앱별 로그인 방식 4가지를 로컬 B 대체물 + 중계로 |
| `generator/scripts/shared-data-multiuser-check.js` | 역할, 자기 참조, 계산 값, 한도를 생성된 클라이언트로 |
| `generator/scripts/shared-data-isolation-check.js` | 앱끼리 데이터가 안 보이는지 |
| `generator/scripts/shared-data-binding-check.js <spec>` | 계정이 한 앱에 묶이는 규칙 |
| `generator/scripts/shared-data-undo-check.js <spec>` | v2 마이그레이션 되돌리기 파일이 정확한지 |

**실제 B가 필요함**

| 스크립트 | 필요한 것 |
|---|---|
| `generator/scripts/relay-jwt-probe.js` | `APPS_SUPABASE_URL`, `APPS_JWT_SECRET`. B가 중계가 서명한 토큰을 받는지 (존재하지 않는 테이블을 두 번 읽음) |
| `generator/scripts/shared-data-check.js` | 이미 생성된 여러 사람 앱과 그 `.env`. 앱의 자체 클라이언트로 B에 실제 계정을 만듦 |

## 6. 안전 모델 (항상 지키는 것)

| 무엇 | 어떻게 |
|---|---|
| 모델이 쓴 SQL | 허용된 문장 형태만, 대상 테이블은 이 프로젝트의 접두어만, 모든 접근 규칙(RLS)은 검사를 통과해야 함. 통과 전에는 아무것도 적용 안 함 (`generator/lib/sql-guard.js`). 여러 사람 앱은 모델 SQL을 아예 돌리지 않고 플랫폼 컴파일러가 만든 SQL만 씀 |
| 여러 사람 앱의 로그인 | 앱은 B의 세션을 갖지 않는다. 모든 계정 동작은 중계를 거치고, 앱 자격 증명을 확인하고, 토큰에 `app` 표시를 붙인다. 계정은 만든 앱에 묶인다 (`relay/README.md`) |
| 미리보기 | 플랫폼과 다른 사이트의 주소에서, 서명된 2시간 링크로만 연다. 운영에서 설정이 없으면 503 |
| 생성 코드의 쓰기 범위 | 모델은 `src/` 아래에만 쓴다. 경로는 프로젝트 안인지 확인한다. 플랫폼 파일(UI 키트, 데이터 클라이언트, 기기 연결 파일)에 쓴 것은 버리고 다시 깐다 |
| 열어 보기 검사 | 샌드박스 Chrome, 바깥 네트워크 차단 |
| 비밀값 | 코드와 문서에 값을 두지 않는다. "자세히"와 저장되는 오류에서 비밀값을 가린다 |

남은 위험: 악성 앱이 자기 화면에서 비밀번호를 가로챌 수 있고, B의 로그인 풀이 하나라서 그 비밀번호가 다른 공유 앱에도 통한다. 해결책인 앱별 계정은 아직이다 (`relay/README.md` "Residual risk").

## 7. 배포 조건

**배포는 아직 안 했다.** 지금은 한 대의 컴퓨터에서 플랫폼, 생성기, 로컬 디스크가 같이 돈다. 서버리스로는 못 올린다 (자식 프로세스, Expo 도구, git, 디스크 상태에 의존). 오래 켜 두는 서버 한 대가 필요하다. 중계의 Cloud Run 배포 명령은 [relay/README.md](relay/README.md)에 있지만 실행하지 않았다.

### 서버 프로세스는 정확히 하나

플랫폼은 **하나의** 오래 사는 Next.js 서버 프로세스로 돌아야 한다. 인스턴스 하나, Node 프로세스 하나, 클러스터 모드 없음, 두 번째 복제본 없음, 두 버전이 동시에 요청을 받는 교체 없음. 아래 안전장치가 그 프로세스의 메모리에 있기 때문이다.

- 생성기 실행 목록과 사람별 턴 자리 (`platform/lib/generator-runs.ts`): 취소, 끝날 때까지 기다리기, 동시 실행 한도
- 계정 "삭제 중" 표시 (`platform/lib/account-marker.ts`): 삭제 중인 계정의 새 턴, APK 빌드, 프로젝트 생성, 기기 동작을 막음
- 기기 연결 상태 (`platform/lib/device-link.ts`): 사람별 발급 잠금(기기 수 한도, 삭제는 진행 중인 발급을 기다림), 프로젝트별 쓰기 줄, 기기 관리 프로세스 줄(4칸, 하나는 발급·삭제용), 10초 상태 캐시와 60초 `info` 캐시, 기기 요청 예산
- 중계 경로의 줄 (`platform/lib/relay.ts`: 실행 4 / 대기 24, 개발 스위치에서 16 / 64)
- 모델 목록 캐시 (5분, `platform/lib/model-catalog.ts`)
- 모든 요청이 같이 쓰는 디스크: 생성 프로젝트, `.state/` (세션, 로그, 계정 삭제 기록, `orphan-devices/`)

인스턴스가 둘이면 깨지는 것:

- 동시에 두 발급이 기기 수 한도를 둘 다 통과할 수 있다
- 한쪽의 삭제가 다른 쪽의 발급을 기다리지 않아 어떤 프로젝트도 모르는 기기가 남을 수 있다
- 동시 쓰기가 서로의 기기 표시를 지울 수 있다
- 삭제 중인 계정이 다른 인스턴스에서 일을 시작할 수 있다
- 취소가 다른 인스턴스의 실행에 닿지 않고, 동시 실행 한도가 두 배가 된다
- 공유 디스크가 없으면 미리보기, 삭제 기록, 남은 기기 기록이 갈라진다

이 조건을 풀려면 DB로 옮긴다: 발급 잠금(사람별 행 잠금이나 advisory lock), 기기 피드 쓰기(읽고-고치고-쓰기 대신 한 문장 `jsonb_set`), 삭제 중 표시와 실행·턴 목록(만료 있는 행), 요청 예산. 캐시는 프로세스마다 있어도 된다. 생성 프로젝트와 `.state/`는 공유 저장소가 필요하다.

중간에 멈춘 계정 삭제와 남은 기기는 다음 계정 삭제 요청이나 `node --env-file=.env.local scripts/sweep-account-deletions.mjs` (`platform/`에서)가 다시 처리한다. 운영에서는 이 스크립트를 주기적으로 (예: 15분마다) 돌린다.

### 운영에서 꼭 켤 것

- `PREVIEW_ORIGIN` 등 미리보기 분리 ([docs/ops/preview-origin.md](docs/ops/preview-origin.md))
- `SUPABASE_SERVICE_ROLE_KEY`, `APP_BUILDER_USAGE_KEY_SALT` ([docs/ops/usage-limits.md](docs/ops/usage-limits.md))
- `APP_BUILDER_REQUIRE_LOAD_CHECK=1`과 서버의 Chrome ([docs/ops/load-check.md](docs/ops/load-check.md))
- B의 인증 속도 한도 조정 ([relay/README.md](relay/README.md) "Hosted setting the owner must change")
- 플랫폼 Supabase에서 이메일 변경 끄기

## 8. 알려진 위험

- 빌드 통과는 "컴파일되고 열린다"는 뜻이지 "요청대로 동작한다"는 뜻이 아니다. 버튼이 엉뚱한 일을 해도 모든 검사를 통과한다. 그래서 미리보기를 꼭 본다.
- 웹 미리보기는 폰 전용 동작을 다 보여 주지 못한다. 폰 기능은 웹에서 대체물로 돈다. 마지막 확인은 APK 설치다.
- 생성 품질은 앱이 복잡할수록 떨어진다. 생성 성공률은 측정된 숫자가 없다.
- 데이터를 지키면서 칸을 지우거나 이름을 바꾸는 방법이 없다. "데이터 다시 만들기"는 전부 지운다. 미리보기와 수정은 실제 데이터에 바로 작용한다.
- 한 이메일은 한 공유 앱에만 쓸 수 있다 (B의 로그인 풀이 하나).
- 같은 요청에 다른 앱이 나올 수 있다 (temperature 0을 쓰지만 서버 쪽 변동이 남음, 일부 모델은 그 설정을 받지 않음).
- B의 마이그레이션 파일 머리말은 "적용 안 됨"이다. 실제 B 상태와 맞는지는 이 저장소로 확인되지 않는다 ([docs/STATUS.md](docs/STATUS.md) "확인이 덜 된 것").

## 9. 더 읽을 것

- [docs/STATUS.md](docs/STATUS.md) — 현재 상태
- [docs/README.md](docs/README.md) — 문서 목록
- [relay/README.md](relay/README.md) — 로그인 중계
- [platform/README.md](platform/README.md), [app-template/README.md](app-template/README.md), [app-template/src/ui/README.md](app-template/src/ui/README.md)
- [ROADMAP.md](ROADMAP.md), [MILESTONES.md](MILESTONES.md), [FEATURE_GAPS.md](FEATURE_GAPS.md) — 지난 기록 (위에 현재 상태 표시를 붙임)
