# platform/ — 웹 플랫폼 (Next.js)

만든 사람이 쓰는 웹 화면과 서버 API다. 전체 설명은 [../README.md](../README.md), 현재 상태는 [../docs/STATUS.md](../docs/STATUS.md).

## 하는 일

- 로그인, 비밀번호 재설정, 계정 삭제 (`app/login/`, `app/account/`). Supabase A(플랫폼 DB).
- 작업 화면 (`app/projects/[slug]/`): 대화, 설계서 패널(`sheet-panel.tsx`), 미리보기, 코드 보기, 모델 고르기(`model-picker.tsx`), 기기 연결 패널.
- 앱별 대시보드 (`app/projects/[slug]/dashboard/`).
- 미리보기 제공 (`app/preview/[slug]/`). 별도 주소 설정은 [../docs/ops/preview-origin.md](../docs/ops/preview-origin.md).
- 생성기 실행: `generator/*.js`를 자식 프로세스로 부르고, 실행 목록·잠금·취소를 관리 (`lib/generator-runs.ts`).
- 노트북에서 돌리는 로그인 중계 경로 (`app/api/relay/v1/[...path]/`, `lib/relay.ts`). 중계 설명은 [../relay/README.md](../relay/README.md).

## 주요 API (`app/api/projects/[slug]/`)

| 경로 | 하는 일 |
|---|---|
| `chat` | 대화 턴 (설계, 만든 뒤 질문 / 수정) |
| `sheet`, `build` | 설계서 저장, "이대로 만들기" |
| `progress`, `cancel`, `unlock` | 진행 상태, 취소, "잠금 풀기" |
| `preview-url` | 2시간짜리 서명 미리보기 링크 |
| `code`, `download` | 코드 보기, zip |
| `apk` | APK 빌드 (EAS) |
| `app-data`, `dashboard-layout`, `pause` | 대시보드 데이터, 구성, 웹 링크 멈춤 |
| `shared-app`, `owner-code`, `owner-reset`, `login-method`, `data-remake` | 여러 사람 앱 관리 |
| `device` | 기기 연결 |

## 실행

```sh
npm ci
npm run dev      # http://localhost:3000
npm run build    # 운영 빌드 확인
npm run lint
```

환경 변수는 `platform/.env.local`에 둔다 (예시 파일 없음). 이름과 용도는 [../README.md](../README.md) "환경 변수", 한도는 [../docs/ops/usage-limits.md](../docs/ops/usage-limits.md).

DB: `supabase/schema.sql`과 `supabase/migrations/` (날짜 순서로 적용).

## 점검

```sh
node scripts/probe-server.mjs            # 서버 전용 쓰기, 한도, 생성기 실행, 계정 삭제
node scripts/probe-preview-token.mjs     # 미리보기 토큰과 주소
node scripts/probe-user-errors.mjs       # 실패 안내, "자세히"
node scripts/probe-dashboard-guards.mjs  # 대시보드 보호
```

## 주의

- 서버 프로세스는 정확히 하나여야 한다 ([../README.md](../README.md) "배포 조건").
- 이 Next.js 버전은 예전과 다르다. 코드를 고치기 전에 [AGENTS.md](AGENTS.md)를 읽는다.
