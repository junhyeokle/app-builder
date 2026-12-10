# 현재 상태 (2026-12-11)

이 문서 하나가 지금 상태의 기준이다. 다른 문서와 다르면 이 문서가 맞다. 코드와 커밋(`main`, 2026-12-11 `1a6423a`까지)을 읽고 적었다. 코드로 확인하지 못한 것은 "확인 안 됨"이라고 적었다.

표시: ✅ 됨 · 🟡 일부 · ⬜ 아직 · ❌ 뺌 · 🔧 고침

## 되는 것

| 항목 | 상태 | 근거 |
|---|---|---|
| 새 프로젝트는 항상 프리폼(템플릿 없이 처음부터) | ✅ | `platform/app/api/projects/route.ts` (`mode: 'freeform'`) |
| 설계 대화 → 첫 답이나 두 번째 답에 설계서(설계서) 표시 | ✅ | `generator/freeform-analyze.js` `--plan`, `generator/lib/design-sheet.js` |
| 설계서 내용: 기능(켜고 끄기, AI가 넣은 것은 "AI가 추가"), 화면, 디자인(분위기 14가지 + 직접 고른 색), 함께 쓰기(함께 / 혼자, 누가 무엇을 보는지), 로그인 방식(이메일 / 가입만 / 아이디만 / 없음) | ✅ | `generator/lib/design-sheet.js`, `platform/app/projects/[slug]/sheet-panel.tsx` |
| "이대로 만들기"를 눌러야만 빌드 시작. 켜진 기능이 없으면 거절 | ✅ | `sheet-panel.tsx`, `platform/app/api/projects/[slug]/build/route.ts` |
| 못 만드는 것은 대화에서 말하고 대안을 제안. 빌드를 막지 않음 | ✅ | `generator/lib/core-gaps.js` 머리말 (2026-12-11 결정) |
| 빌드: 모델이 코드 작성 → 타입 검사 → 웹 내보내기 → 열어 보기 검사 → 미리보기 | ✅ | `generator/freeform.js`, `generator/lib/build-validate.js` |
| 자동 수리: 최대 4번. 코드를 30% 넘게 줄이는 수리는 적용하지 않고 다시 요청 | ✅ | `generator/lib/auto-repair.js` (`maxAttempts` 4, `SHRINK_SUSPICION_RATIO` 0.7) |
| SQL 검사(허용 문장 형태 + 프로젝트 접두어)에 걸리면 SQL만 다시 쓰게 함, 최대 2번 | ✅ | `generator/freeform.js` `SQL_REPAIR_ROUNDS = 2`, `generator/lib/sql-guard.js` |
| 열어 보기 검사(화면 없는 Chrome). 검사용 가짜 백엔드 탓인 오류만 경고로 낮춤 | ✅ | `generator/lib/load-check.js`, [docs/ops/load-check.md](ops/load-check.md) |
| 만든 뒤 채팅: 먼저 질문인지 변경인지 가름. 질문은 답만, 변경은 수정 파이프라인 | ✅ | `generator/post-build-chat.js` |
| 수정: 토큰으로 구분한 블록 형식, 못 읽으면 한 번 다시 요청, 실패하면 되돌림 | ✅ | `generator/freeform-modify.js` |
| 실패 안내: 어느 단계에서 실패했는지 + "자세히"(비밀값 가림. 운영에서는 기본 꺼짐) | ✅ | `platform/lib/user-errors.ts` |
| 작업 잠금: 채팅 15분, APK 60분 지나면 풀린 것으로 봄. 3분 넘으면 주인이 "잠금 풀기" | ✅ | `platform/lib/generator-runs.ts`, `.../[slug]/unlock/route.ts` |
| 모델 고르기: 기본 모델 없음. `APP_BUILDER_GENERATION_MODEL`, `APP_BUILDER_CHAT_MODEL`을 꼭 넣어야 함. 작업 화면의 고르기는 항상 모델을 보냄 | ✅ | `generator/lib/llm/catalog.js` (`DEFAULTS = {}`), `generator/.env.example`, `platform/lib/model-catalog.ts` |
| 미리보기: 서명된 2시간 링크, 다른 주소(origin)에서만 | ✅ | `platform/lib/preview-origin.ts`, [docs/ops/preview-origin.md](ops/preview-origin.md) |
| UI 키트: 부품 55개, 분위기 14개 × 밝게/어둡게, 차트 색, 직접 고른 색(대비 보정) | ✅ | `app-template/src/ui/catalog.json`, `app-template/src/ui/README.md` |
| 폰 설정 `needs`: 마이크, 백그라운드 소리, 정확한 알람, 가로 고정 / 회전 | ✅ | `generator/lib/scaffold.js` `APP_NEEDS` |
| 앱별 대시보드: 상태, 할 일, 공유 링크와 QR(2시간), 데이터 보기·고치기·지우기(영향 수 표시), 바꾼 기록, 이름 바꾸기, 웹 링크 멈추기, 앱 지우기 | ✅ | `platform/app/projects/[slug]/dashboard/` |
| 코드 보기, 코드 다운로드(zip) | ✅ | `.../[slug]/code`, `.../[slug]/download` |
| 플랫폼 계정: 이메일 + 비밀번호, 비밀번호 재설정, 계정 삭제 | ✅ | `platform/app/login/`, `platform/app/account/` |
| 사용량 한도 코드 (사람별, 서버 전체, 동시 실행) | ✅ | `platform/lib/usage-limits.ts`. 실제 숫자는 아래 "결정이 필요한 것" |
| 폰 크기 작업 화면 (720px 아래: 옆 목록은 서랍, 대화 / 미리보기 / 설계서는 하나씩) | ✅ | 커밋 `b93bfec` |

## 일부 되는 것

| 항목 | 상태 | 무엇이 되고 무엇이 안 되나 |
|---|---|---|
| 여러 사람이 쓰는 앱 | 🟡 | 된다: 모델이 쓴 데이터 양식 → 검사 → 컴파일 → 공유 앱 DB(B)에 설치. 로그인은 전부 중계(relay)가 하고 토큰에 앱 표시(`app`)를 붙임. 역할(주인 자리는 주인 코드로, 다른 역할은 역할이 줌), 초대 코드로 가입, 개수·합계 같은 계산 값, 사람별 생성 한도, 불변 조건, 자기 참조. 조건: `generator/.env`에 `APP_BUILDER_SHARED_DATA=on`. 주의: 데이터 양식 단계는 여러 역할과 초대 코드를 받지만, 설계 대화와 설계서 프롬프트는 아직 "주인과 나머지 사용자 두 종류뿐, 초대 전용 모임 없음"이라고 말한다 (`generator/lib/capabilities.js`, `design-sheet.js`). 그래서 대화에서 먼저 제안되지는 않는다. 안 된다: 아래 "아직 안 되는 것". 근거: `generator/lib/shared-data/spec-writer.js`, `relay/README.md` |
| 공유 앱 카드 (대시보드) | 🟡 | 주인 코드, "사장님 자리 비우기", 로그인 방식 바꾸기, "데이터 다시 만들기"가 있음 (`owner-card.tsx`). 사람 내보내기, 역할 바꾸기, 신고는 없음 |
| 다른 기기에 바뀐 내용 보이기 | 🟡 | 실시간이 아니라 4초마다 다시 불러옴 (`spec-writer.js`의 생성 규칙) |
| 대시보드의 개인정보 | 🟡 | 항상 가려서 보여 줌. 눌러서 보기와 본 기록은 없음 |
| 기기 연결 (ESP32 같은 장치가 앱에 값 보내기) | 🟡 | 플랫폼·생성기 코드와 화면은 있음 (`platform/app/projects/[slug]/device-panel.tsx`, `generator/lib/devices.js`). DB 마이그레이션 파일 머리말은 "NOT APPLIED" (`generator/apps-db/migrations/2026-12-04_device_link.sql`). 실제 DB 적용 여부는 확인 안 됨 |
| 실제 폰에서 여러 사람 앱 쓰기 | 🟡 | 중계가 노트북의 플랫폼 경로(`/api/relay`)에서만 돈다. Cloud Run 배포는 안 함 |
| APK 빌드 (EAS) | 🟡 | `generator/build-apk.js` 있음. UI 키트·여러 사람 앱 이후 APK를 다시 만들어 설치해 봤는지는 확인 안 됨 |
| 플랫폼 화면 새 디자인 | 🟡 | 시안만 `docs/mockups/platform-design/` (3안). 실제 화면에는 적용 안 함 |

## 아직 안 되는 것

| 항목 | 상태 | 메모 |
|---|---|---|
| 배포 | ⬜ | 한 대의 컴퓨터에서만 돈다(플랫폼 + 생성기 + 로컬 디스크). 오래 켜 둔 서버 한 대가 필요하다. README "배포 조건" 참고 |
| 중계 Cloud Run 배포 | ⬜ | 명령은 `relay/README.md`에 있음. 실행 안 함 |
| 승인 후 가입 (join by approval) | ⬜ | 기다리는 사람을 볼 방법이 DB에 없음 |
| 코드로 역할 받기 | ⬜ | 주인 자리만 코드로 받음 |
| 파일 칸 / 사용자가 사진 올리기 | ⬜ | `file` 열은 거절됨 |
| 서버 동작(actions) | ⬜ | DB 쪽은 컴파일되지만 앱 쪽 호출이 없음. 모델이 쓰는 데 막혀 있음 |
| 4초보다 빠른 실시간 | ⬜ | 지금은 4초 간격 다시 불러오기 |
| 카드 결제 | ⬜ | 요청하면 "아직 안 돼요"라고 말함 (`generator/lib/payment-policy.js`) |
| 전화번호(SMS) 로그인 | ⬜ | 요청하면 "가입만 하면 바로 사용"으로 바꾸고 알림 (`design-sheet.js` `PHONE_LOGIN_LIMIT`) |
| 백그라운드 위치, 음성 인식 | ⬜ | 설치된 패키지로 못 함 (`scaffold.js` `APP_NEEDS` 주석) |
| 앱별 계정 (한 이메일 = 한 공유 앱 제한 풀기) | ⬜ | `relay/README.md` "One e-mail = one shared-data app" |
| 생성 앱 사용자의 탈퇴, 비밀번호 재설정 | ⬜ | 중계에 그런 경로가 없음 (`relay/README.md` 경로 목록). 구글 플레이는 계정이 있는 앱에 앱 안 탈퇴를 요구함 |
| 데이터를 지키면서 칸 지우기·이름 바꾸기 | ⬜ | 지금은 "데이터 다시 만들기"(전부 지움)뿐 |
| APK 없이 내 폰에서 바로 열기, 설치된 앱 업데이트 | ⬜ | expo-updates나 개발용 앱 없음 |
| 채팅에 이미지 첨부 | ⬜ | "+" 메뉴는 "준비 중" (`attach-menu.tsx`) |
| 앱 안 AI, 키가 필요한 외부 API, 서버 푸시, 이메일·문자 발송 | ⬜ | 키 보관소와 서버 코드가 없음 (`generator/lib/capabilities.js`) |
| 프로젝트를 지울 때 앱 DB의 테이블도 지우기 | ⬜ | `platform/app/api/projects/[slug]/route.ts` DELETE는 행, 파일, 기기만 지움 |
| 진행 상태를 한국어 문장 대신 코드값으로 | ⬜ | `project-workspace.tsx`의 `CONVERSATIONAL_STAGES`가 아직 문장을 비교 |
| 설치된 앱에 수정 반영(업데이트), 되돌리기 화면, 같이 편집 | ⬜ | |
| 이용약관, 개인정보처리방침 | ⬜ | 플랫폼에 페이지 없음 |
| 운영 로그·모니터링·백업 | ⬜ | |

## 뺀 것

| 항목 | 상태 | 이유 / 언제 |
|---|---|---|
| 템플릿 파이프라인으로 새 프로젝트 만들기 | ❌ | 2026-11 이후 새 프로젝트는 프리폼만. `analyze.js` / `generate.js` / `modify.js`는 예전 템플릿 프로젝트를 위해서만 남음 |
| 못 만드는 기능이 있으면 버튼을 눌러야 빌드되는 관문 | ❌ | 2026-12-11 결정. 대화로 알리고 대안 제안, 설계서에는 목록만 (`core-gaps.js`) |
| 기본 모델 | ❌ | 2026-12-11. 모델을 정하지 않으면 아무것도 돌지 않음 |
| iOS 빌드, 스토어 제출 | ❌ | 지금 범위 밖 |
| 설계서의 되돌리기, 충돌 표시, 폰 화면 눌러서 고치기 (시안에만 있던 것) | ❌ | 실제 설계서는 단순하게 감. 바로 저장 (`sheet-panel.tsx`) |
| 대시보드의 알림, 요금제·사용량 막대, 앱 넘기기, 사람 내보내기, 신고 (시안에만 있던 것) | ❌ | 실제 대시보드는 시안보다 훨씬 작게 만듦 |

## 최근에 고친 것 (2026-12-08~11)

| 항목 | 상태 | 커밋 |
|---|---|---|
| 실패한 프로젝트에서 입력창이 잠기던 문제, 목록 줄 메뉴, 프로젝트 목록 더 보기·찾기 | 🔧 | `4932e53` |
| 폰 너비 작업 화면, 대시보드 쓰기가 자기 키만 합침, 빌드가 미리보기 버전을 올림, 켜진 기능 없으면 빌드 거절, 한국어 오류 | 🔧 | `b93bfec` |
| 여러 사람 앱: 부모의 상태를 자식 행 규칙이 따르게 함, 대시보드 제목·열 이름 항상 한국어 | 🔧 | `b462a44` |
| 앱별 로그인 방식, 개발 스위치, 주인 자리 비우기, 데이터 다시 만들기, 데이터 양식 규칙 넓힘 | 🔧 | `878170c` |
| 설계서 범위, 설계 대화, 수정 흐름, 질문 / 변경 가르기 | 🔧 | `69ec42a` |
| 수리 라운드, 열어 보기 경고, SQL 검사 수정, 모델 명시 | 🔧 | `75d55c1` |
| UI 키트: 직접 고른 색, 차트 색, 배지·목록·떠 있는 버튼 배치 | 🔧 | `866f816` |
| 실패 안내 "자세히", 잠금 풀기, 모델 고르기, 설계서 패널, 채팅 | 🔧 | `fce8eab` |

## 결정이 필요한 것

| 항목 | 지금 |
|---|---|
| 출시 때 사용량 한도 숫자 | 코드 기본값만 있음 (`docs/ops/usage-limits.md`). 출시 전에 정함 |
| 새 사용자에게 처음 보여 줄 모델 | 플랫폼 코드는 `claude-sonnet-5-5`를 먼저 보여 줌 (`PLATFORM_DEFAULT_MODEL_ID`, 키가 있을 때). 확정은 안 됨 |
| 배포 대상 (어떤 서버, 어떤 디스크) | 정하지 않음 |
| 전화번호 로그인 (유료 SMS) | 지금은 제공 안 함 |
| 앱별 계정으로 바꾸는 시점 | 정하지 않음 (`relay/README.md`) |
| 플랫폼 새 디자인 3안 중 하나 | 시안 단계 (`docs/mockups/platform-design/`) |
| 대시보드 개인정보: 눌러서 보기 + 본 기록을 할지 | 지금은 항상 가림 |

## 확인이 덜 된 것

- 2026-12-11 변경들의 브라우저 확인은 진행 중이다. 통과했다고 말할 수 없다.
- 공유 앱 DB(B)에 `generator/apps-db/migrations/2026-12-07_app_data_v2.sql`이 적용됐는지: 파일 머리말은 "DRAFT - NOT APPLIED"다. 실제 B 상태는 이 저장소로 확인 안 됨.
- 중계 문서가 말하는 B의 인증 속도 한도 변경 (`relay/README.md` "Hosted setting the owner must change")을 했는지: 확인 안 됨.
- 로컬 `.env.local`에서 한도를 얼마로 풀어 두었는지: 파일이 커밋되지 않아 확인 안 됨.
- `APP_BUILDER_SHARED_DATA=on`이 실제로 쓰는 `generator/.env`에 켜져 있는지: 커밋된 파일에는 없어서 확인 안 됨. 꺼져 있으면 설계서는 "함께 쓰기는 아직 쓸 수 없어요"로 나온다.
- 설계 대화 쪽 역량 설명(`generator/lib/capabilities.js`)은 "주인 말고 다른 역할, 초대 전용 모임은 아직 없다"고 말하는데, 데이터 양식 작성기(`spec-writer.js`)는 둘 다 받는다. 서로 어긋남 (코드에서 본 것. 실제 대화에서 어떻게 나오는지는 확인 안 됨).
- 생성 성공률: 측정된 숫자 없음.
- 실제 기기(APK)에서 UI 키트와 `needs` 설정이 제대로 도는지: 확인 안 됨.
- 사파리에서 모델 고르기, 화면 낭독기: 확인 안 됨.
