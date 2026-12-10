# Capability catalogue for generated apps (2026-12-01)

> **기록 문서 (2026-12-11 표시)** — 2026-12-01 분석이다. 지금 플랫폼이 무엇을 만들 수 있다고 말하는지는 코드 `generator/lib/capabilities.js`가 기준이다. 현황은 [docs/STATUS.md](../STATUS.md).

Scope: what end-user app requests need, decomposed into capabilities, with today's status in this repo and the cheapest honest way to deliver each. Read-only analysis; nothing was executed except file reads and three web searches.

## Evidence keys used below

| Key | What it is |
|---|---|
| PKG | `app-template/package.json` dependencies (29 entries). Only these are offered to the model: `generator/lib/capabilities.js:39-44` reads `dependencies` only |
| TRANS | Present in `app-template/node_modules` only as transitive deps, NOT offered to the model: `expo-file-system`, `expo-keep-awake`, `expo-asset`, `@expo/dom-webview`, `react-native-drawer-layout` |
| NODEP | No new packages possible: shared symlinked node_modules (`generator/lib/scaffold.js:8-24`), `capabilities.js:68`, `env-constraints.js:23` |
| APPJSON | `app.json` cannot be written by the model (`generator/freeform.js:130`); current plugins are only `expo-router` and `expo-splash-screen` (`app-template/app.json:28-37`); `orientation: portrait` (`app.json:6`); `scheme: apptemplate` shared by all apps (`app.json:8`) |
| NOSRV | No server code, cron, webhooks (`capabilities.js:69`) |
| NOAPI | "No way to call third-party APIs" (`capabilities.js:70`) - blocks even keyless public APIs |
| EMAILONLY | Email/password auth only (`capabilities.js:71`) |
| PERUSER | Every RLS policy must contain `auth.uid() = user_id`; no public/shared tables (`generator/lib/db-rules.js:31,40`, `capabilities.js:72`) |
| SQLSTMT | Only create table / enable RLS / add column / create policy / create index (`db-rules.js:35`); function allow-list `generator/lib/sql-guard.js:481-485` (no views, functions, triggers, extensions, publications) |
| NORT | No realtime: `alter publication` rejected (`capabilities.js:73`) |
| NOPUSH | `capabilities.js:74` |
| NOSTORE | No file storage (`capabilities.js:75`) |
| ANDROID | Builds are Android only (`generator/build-apk.js:126`) |
| KO | App UI language fixed to Korean (`generator/lib/app-language.js:10`) |
| FG | `FEATURE_GAPS.md` row (line number) |
| WEBPREV | Preview = `expo export -p web` served in an iframe (`capabilities.js:63-65`) |

Status meaning: WORKS = a generation can deliver it today; PARTIAL = a reduced or on-device-only version can be delivered, or it is technically possible but the prompt forbids it; MISSING = refused at discovery, faked, or impossible.

Class meaning (one per row, the dominant blocker): A = Expo/JS package + prompt rule only; B = platform-owned backend service or shared key; C = database-model change; D = app owner's own account unavoidable; E = not feasible / store-policy limited.

Preview notation for A rows: Web = works in the web preview; Go = works in Expo Go; Dev = needs a development/EAS build; Plugin = needs an `app.json` config plugin or permission entry. Package/preview compatibility is from Expo docs knowledge and marked (inf.) where not re-checked for SDK 57.

Cross-cutting prerequisite for every A row that is not already installed: per-project dependency install (break NODEP) and a validated `app.json` edit channel (break APPJSON). Without those two, no A item below is "trivial".

---

## 1. Accounts, roles, users

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 1 | Email/password sign-up and login | 이메일로 회원가입하고 로그인하게 해줘 | PARTIAL - works, but confirmation mail shares the Supabase default sender, about 2 mails/hour across ALL apps (FG:47); `env-constraints.js:24` | B | Platform SMTP (Resend/SES) configured on the generated-apps Supabase project; per-app sender name/redirect | S |
| 2 | Per-app user pool (users of app X are not users of app Y) | (implicit in every login app) | MISSING - one `auth.users` for all apps (FG:38, `db-rules.js:40`) | C | Either a per-app membership table `app_users(app_id,user_id)` checked in every policy + JWT claim, or a Supabase project per app. Blocks rows 3-6, 20-30 | L |
| 3 | Admin vs user roles | 관리자만 공지를 쓸 수 있게 해줘 | MISSING - PERUSER forbids any non-owner policy | C | Platform-owned `app_roles` table + `security definer` helper `has_role(app,role)` added to the guard's allow-list; owner is admin by default | M |
| 4 | Teams / groups / shared workspaces | 가족끼리 같이 쓰는 장보기 목록 | MISSING - refused at discovery (FG:38) | C | Validated "membership" policy template (`exists (select 1 from members m where m.group_id = ... and m.user_id = auth.uid())`) accepted by sql-guard; depends on #2 | M |
| 5 | Invitations (link or email) | 초대 링크로 팀원 추가 | MISSING | C | Invite-token table + accept RPC (needs #4); email delivery uses B-gateway; deep link uses #63 | M |
| 6 | Password reset | 비밀번호 찾기 | PARTIAL - redirect may land on wrong place (FG:46, inferred) | B | Per-app redirect URL allow-list + hosted reset page on platform domain (B-web) + SMTP (#1) | S |
| 7 | Guest / anonymous use with server data | 로그인 없이 바로 쓰게, 나중에 가입 | MISSING - no-login apps must stay on-device (`db-rules.js:30`) | B | Enable Supabase anonymous sign-ins (project setting) + captcha to limit abuse; RLS stays per-user | S |
| 8 | Kakao login | 카카오로 로그인 | MISSING - EMAILONLY | B | Platform-owned Kakao app as Supabase provider; browser OAuth via installed `expo-web-browser`; per-app redirect; `account_email` needs Kakao Biz app review (research note s.2). Consent screen shows platform name | M |
| 9 | Google login | 구글 로그인 | MISSING - EMAILONLY | B | Platform OAuth client; native `signInWithIdToken` needs Dev build; browser flow works on web preview | M |
| 10 | Naver login | 네이버 로그인 | MISSING | B | Naver is not a built-in Supabase provider (inf.): platform auth bridge (B-functions) that exchanges Naver token and mints a Supabase session | M |
| 11 | Apple login | 애플 로그인 | MISSING; no iOS build (ANDROID) | E | Required on iOS only if other social logins exist (App Store 4.8, inf.). Ship with iOS (#99); until then not applicable | M |
| 12 | Phone number OTP auth | 전화번호 인증으로 가입 | MISSING | B | Supabase phone auth with a Korean SMS provider (SMS hook via B-functions); per-app cost quota | M |
| 13 | Profile with avatar | 프로필 사진 설정 | PARTIAL - profile row works, photo needs #31/#32 | B | Storage bucket (B-storage) + image picker | S |
| 14 | In-app account deletion (store requirement) | 회원탈퇴 기능 | MISSING (FG:45) | B | Deletion RPC/function with service role scoped to the app's user (B-functions), plus a hosted web deletion URL required by Google Play (B-web) | S |

## 2. Shared and public data

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 15 | Owner-published read-only content (menu, notices, product catalogue, quiz bank) | 카페 메뉴를 앱에 올리고 손님이 보게 | MISSING as data; only hard-coded in source (FG:39) | C | "public read" table shape: select allowed to app members (needs #2), insert/update only `has_role('admin')` | M |
| 16 | User-generated public posts / feed | 동네 커뮤니티 게시판 | MISSING (`db-rules.js:40`) | C | Shared-read, owner-write policy template; pagination indexes | M |
| 17 | Comments, likes, follows | 댓글과 좋아요 | MISSING | C | Same as #16 + unique constraints for likes; counts via view or RPC (#22) | M |
| 18 | Direct messages (1:1, group) | 1대1 채팅 | MISSING | C | Conversation + participant tables with membership policy (#4 shape); live delivery needs #36 | M |
| 19 | Booking with no double-booking | 미용실 예약, 같은 시간 중복 예약 안 되게 | MISSING - shared slots impossible; conflict check impossible (SQLSTMT) | C | Shared slot table + exclusion/unique constraint (`unique(resource_id, start_at)`) or booking RPC; owner role (#3) | M |
| 20 | Marketplace listings (shop, real estate, used goods) | 중고거래 앱 | MISSING | C | Public listings (#16) + images (#31) + search (#24) + location (#45) | L |
| 21 | Matching (dating, mentoring, carpool) | 서로 좋아요 하면 매칭 | MISSING | C | Mutual-like table + matching RPC hiding other users' private fields (column-level exposure via views) | M |
| 22 | Tamper-proof counters (points, stamps, stock, votes, coupons) | 스탬프 10개 모으면 쿠폰 | PARTIAL - built but computed on device, forgeable (FG:59) | C | Allow-listed `security definer` RPCs with server-side checks; CHECK constraints | M |
| 23 | Leaderboards / rankings | 퀴즈 점수 순위표 | MISSING | C | Public-read view over per-user scores exposing only nickname+score (views currently rejected, SQLSTMT) | S |
| 24 | Search: substring on own data | 내 메모 검색 | WORKS (inf.) - client `.ilike()` on own rows is allowed by RLS | A | Prompt rule: use `ilike` + index; debounce | S |
| 25 | Search: Korean full-text across shared data | 상품 이름으로 검색 (형태소) | MISSING | C | `pg_bigm` or PGroonga extension on the shared DB (platform-installed), allow-listed index form; depends on #16 | M |
| 26 | Server-side aggregates (sums, stats, monthly reports) | 월별 지출 합계 | PARTIAL - only client-side (FG:43) | C | Allow-listed view/RPC templates (`create view ... with (security_invoker)`) | M |
| 27 | Schema evolution (rename/drop/type change) | 이 칸 없애줘 | PARTIAL - add column only (FG:42, SQLSTMT) | C | Data-preserving migration steps (rename, drop with backup, cast) through guard | M |
| 28 | Content moderation: report / block / hide | 신고하기, 차단하기 | MISSING | C | report + block tables; policies that hide blocked users' rows; owner review queue in owner console (#95) | M |
| 29 | Auto-moderation (profanity, image NSFW) | 욕설 자동 필터 | MISSING | B | Gateway call to moderation model on insert (needs DB trigger -> function, or client calls gateway before insert) | M |
| 30 | Rate limiting / anti-spam on writes | 도배 방지 | MISSING | B | Gateway per-user quotas; for direct DB writes, RPC with rate check or Supabase captcha on sign-up | M |

## 3. Realtime and background

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 36 | Live updates / chat delivery | 채팅이 바로바로 보이게 | MISSING (NORT) | B | Platform adds approved tables to `supabase_realtime` publication on the model's request (guard-approved), client uses `supabase.channel()` (already in supabase-js). RLS applies to Postgres Changes. Web preview works | M |
| 37 | Presence / typing indicators | 접속중 표시 | MISSING | B | Realtime Presence/Broadcast channels with per-app channel naming + authorization | S |
| 38 | Scheduled jobs while app closed (daily summary, expiry, reminders by push/email) | 매일 아침 9시에 할 일 요약 메일 | MISSING (NOSRV, FG:57) | B | Cron runner (pg_cron or platform scheduler) invoking per-app functions; job table with owner-defined schedules | M |
| 39 | Outgoing webhooks on data change | 주문 들어오면 슬랙으로 | MISSING (NOSRV) | B | DB trigger -> platform function -> destination; triggers currently rejected (SQLSTMT) | M |
| 40 | On-device background tasks | 앱 꺼져 있어도 주기적으로 동기화 | MISSING | E | `expo-background-task` (Dev, Plugin) runs at OS discretion (min ~15 min, not guaranteed); alternative: server cron #38 + push #41 | M |

## 4. Notifications and messaging out

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 41 | Push notifications (remote) | 새 댓글 달리면 알림 | MISSING (NOPUSH) | B | Expo push service; platform FCM project + APNs key; device-token table; send API in gateway. Not Go since SDK 53 (research note s.2), not Web | M |
| 42 | Local scheduled notifications / reminders | 매일 밤 10시 일기 쓰라고 알림 | MISSING - refused at discovery (FG:22) | A | `expo-notifications` + Plugin (Android `SCHEDULE_EXACT_ALARM`/POST_NOTIFICATIONS); Go yes for local (inf.), Web no; prompt rule for in-app fallback on web | S |
| 43 | E-mail sending (receipts, invites, reports) | 예약 확정되면 이메일 보내줘 | MISSING (FG:58) | B | Gateway `sendEmail` with platform domain (Resend/SES), per-app quota, unsubscribe; custom from-domain optional (D) | S |
| 44 | SMS sending | 예약 하루 전 문자 | MISSING | B | Korean SMS API (e.g. NHN/Solapi) via gateway. Korean law requires a pre-registered sender number; platform number by default, owner's own number = D (number ownership proof) | M |
| 45a | KakaoTalk 알림톡 | 주문 완료를 카톡으로 | MISSING | D | Owner must own a Kakao Business channel and get each template approved; platform as dealer (via provider) can register owner's 발신프로필. Shortest flow: owner enters channel ID, approves link request in Kakao Business, templates submitted by platform | L |
| 45b | Open device composers (SMS, mail, phone call) | 전화 걸기 버튼 | PARTIAL - `Linking.openURL('tel:')` via RN core works (inf.); `expo-sms`/`expo-mail-composer` not installed | A | `Linking` prompt rule (Web yes for mailto/tel); `expo-sms` Go yes, Web no | S |

## 5. Media and files

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 31 | Pick photo from gallery | 사진 첨부 | MISSING (FG:23) | A | `expo-image-picker` + Plugin (photo permission text). Web yes (file input), Go yes | S |
| 32 | Upload/store images and files | 게시글에 사진 올리기 | MISSING (NOSTORE) | B | Supabase Storage bucket per app with path policy `(storage.foldername(name))[1] = auth.uid()::text`; size/type limits; public bucket for #15/#16 content | M |
| 33 | Camera capture | 영수증 사진 찍기 | MISSING | A | `expo-camera` (or image-picker `launchCameraAsync`) + Plugin; Go yes; Web partial (getUserMedia, inf.) | S |
| 34 | Image resize/crop/compress | 업로드 전에 줄이기 | MISSING | A | `expo-image-manipulator`; Web yes, Go yes (inf.) | S |
| 35 | Video playback | 운동 영상 보기 | MISSING | A | `expo-video`; Web yes, Go yes | S |
| 46 | Audio playback / sound effects | 알람 소리, 효과음 | MISSING (FG:27) | A | `expo-audio`; Web yes, Go yes; audio files need asset path (#88) or URLs | S |
| 47 | Audio recording | 음성 메모 녹음 | MISSING | A | `expo-audio` recorder + Plugin (mic permission); Go yes; Web partial (inf.) | S |
| 48 | Video upload / streaming | 운동 인증 영상 업로드 | MISSING | B | Storage #32 with large-file resumable upload; transcoding not available (alt: cap length/size) | M |
| 49 | PDF view | 강의자료 PDF 보기 | MISSING | A | Web: iframe; native: `react-native-webview` loading the PDF URL (Android needs viewer, inf.) or `react-native-pdf` (Dev). Prefer WebView path | M |
| 50 | PDF generation (invoice, report) | 견적서 PDF로 만들기 | MISSING | A | `expo-print` (`printToFileAsync` native; Web = browser print) + `expo-sharing` | S |
| 51 | CSV / Excel export | 가계부 엑셀로 내보내기 | MISSING | A | CSV string or `xlsx` (SheetJS, pure JS) + `expo-file-system` (TRANS, must be declared) + `expo-sharing`; Web: Blob download | S |
| 52 | File import (CSV, documents) | 엑셀에서 연락처 가져오기 | MISSING | A | `expo-document-picker` + `papaparse`/`xlsx`; Web yes, Go yes | S |
| 53 | Image display from URLs | 상품 이미지 보여주기 | WORKS - `expo-image` in PKG | A | none | - |
| 54 | Charts / graphs | 체중 변화 그래프 | PARTIAL - bars from Views only, no lines (FG:24) | A | `react-native-svg` + `react-native-gifted-charts` (also needs `expo-linear-gradient`); Web yes, Go yes | S |
| 55 | Gradients, blur | 그라데이션 배경 | MISSING (FG:25) | A | `expo-linear-gradient`, `expo-blur`; Web yes, Go yes | S |
| 56 | Embedded web page / YouTube | 유튜브 영상 넣기 | MISSING | A | `react-native-webview` (Go yes, Web no -> iframe fallback via platform-specific file) or `react-native-youtube-iframe` | S |

## 6. Location and maps

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 57 | Current GPS position | 내 위치 기준으로 | MISSING | A | `expo-location` + Plugin (foreground permission text); Web yes (geolocation), Go yes | S |
| 58 | Map display with markers | 지도에 가게 표시 | MISSING - faked as empty box 2/2 (FG:21) | B | Keyless tiles (MapLibre + OpenFreeMap, terms to verify) or platform-owned Google/Kakao key; native map needs Dev build; Web needs separate web map component (research note s.2) | M |
| 59 | Korean address search (우편번호) | 주소 입력할 때 우편번호 찾기 | MISSING | A | Daum Postcode service (keyless) in `react-native-webview` (Go yes) / script embed on Web; no key | S |
| 60 | Geocoding / place search (address -> coordinates, POI) | 주변 카페 검색 | MISSING (NOAPI) | B | Kakao Local REST API (platform REST key) via gateway; also fixes CORS on Web preview | S |
| 61 | Distance search over shared data | 내 주변 5km 매물 | MISSING | C | PostGIS (or lat/lng bounding-box index + haversine RPC) on shared listings (#16) | M |
| 62 | Geofencing / background location | 회사 도착하면 출근 체크 | MISSING | E | `expo-location` background + `expo-task-manager` (Dev, Plugin); Google Play background-location declaration and review per app; alternative: foreground check-in button with distance validation | L |

## 7. Device features

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 63 | Deep links / per-app URL scheme | 링크 누르면 앱의 그 화면 열기 | PARTIAL - `expo-linking` in PKG, but every app's scheme is `apptemplate` (APPJSON) so links collide across installed apps | A | Per-project `scheme` written by the platform at scaffold; universal/app links need platform domain + assetlinks (B-web). Not testable in Bolt preview/Expo Go either (Bolt docs) | S |
| 64 | Share sheet | 친구에게 공유하기 | PARTIAL - RN core `Share` works on native, Web via `navigator.share` partial (inf.); not mentioned in prompts | A | Prompt rule; `expo-sharing` for files | S |
| 65 | Clipboard | 쿠폰 코드 복사 | MISSING (FG:27) | A | `expo-clipboard`; Web yes, Go yes | S |
| 66 | Haptics / vibration | 버튼 누를 때 진동 | MISSING | A | `expo-haptics` (Web no-op), RN core `Vibration` already works on Android | S |
| 67 | QR / barcode scan | QR 찍어서 스탬프 적립 | MISSING (FG:23) | A | `expo-camera` barcode scanning + Plugin; Go yes; Web support limited (inf.) | S |
| 68 | QR code generation | 내 회원 QR 보여주기 | MISSING | A | `react-native-qrcode-svg` + `react-native-svg`; Web yes | S |
| 69 | Biometric unlock | 지문으로 잠금 해제 | MISSING | A | `expo-local-authentication` + Plugin (Face ID text); Web no; Go Android yes, iOS Face ID no (inf.) | S |
| 70 | Step counter / sensors | 만보기 | MISSING | A | `expo-sensors` Pedometer (iOS history, Android live only, inf.), Accelerometer; Web mostly no; Go yes | S |
| 71 | Health data (Health Connect / HealthKit) | 삼성헬스 걸음수 가져오기 | MISSING | E | Dev build + store health-data declarations per app; alternative: in-app pedometer #70 + manual entry | L |
| 72 | Contacts | 연락처에서 친구 불러오기 | MISSING | A | `expo-contacts` + Plugin; Web no; Play sensitive-permission scrutiny | S |
| 73 | Device calendar write | 예약을 내 캘린더에 추가 | MISSING | A | `expo-calendar` + Plugin; Web no (alt: .ics download) | S |
| 74 | Keep screen awake | 레시피 보는 동안 화면 안 꺼지게 | MISSING - `expo-keep-awake` is TRANS only | A | Declare in PKG so the model is told; Web yes (Wake Lock, inf.) | S |
| 75 | NFC | NFC 태그로 출석 | MISSING | A | `react-native-nfc-manager` (Dev, Plugin); Web no; Go no | M |
| 76 | Bluetooth / IoT devices | 블루투스 체중계 연결 | MISSING | A | `react-native-ble-plx` (Dev, Plugin); Web no; Go no; device-specific protocols make generation unreliable | L |
| 77 | Home-screen widgets | 홈화면 위젯으로 D-day | MISSING | E | Native widget code (Android `react-native-android-widget`, iOS `expo-widgets`, inf.) - Dev build, partly non-JS; alternative: notification/shortcut | L |
| 78 | Kiosk / locked single-app mode | 매장 태블릿 주문 키오스크 | MISSING | E | Android lock-task needs device-owner provisioning; alternative: screen pinning instruction + keep-awake #74 + landscape #87 | M |
| 79 | Orientation / tablet layouts | 태블릿 가로 화면 | MISSING (APPJSON `portrait`) | A | `app.json` orientation per project + `expo-screen-orientation`; Web n/a | S |
| 80 | Network / battery / device info | 오프라인이면 안내 | PARTIAL - `expo-device` in PKG; network state absent | A | `@react-native-community/netinfo` or `expo-network`; Web yes | S |

## 8. Payments, ads, analytics

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 81 | Card / easy-pay for physical goods & services (PG) | 상품 결제 (카드, 카카오페이) | MISSING (FG:66) | D | Owner must be the merchant (사업자등록 + PG contract, KYC). Shortest: PortOne/Toss onboarding link from platform, owner pastes nothing; platform holds webhook verification (B-functions). Test mode can run in Web preview | L |
| 82 | In-app purchase / subscriptions for digital goods | 프리미엄 구독 | MISSING | D | Store rules force IAP for digital goods; needs owner's Play/App Store developer account and products; `react-native-iap`/RevenueCat (Dev); server receipt check (B) | L |
| 83 | Ads (AdMob) | 배너 광고 넣기 | MISSING | D | Owner AdMob account (revenue must go to owner); `react-native-google-mobile-ads` (Dev, Plugin with app ID); Web no. Shortest: owner pastes AdMob app ID + unit IDs | M |
| 84 | Usage analytics for the owner | 몇 명이 썼는지 보고 싶어 | MISSING | B | Platform event endpoint (gateway) + auto screen-view tracking in template + owner console charts (#95) | M |
| 85 | Crash/error reporting | 앱 오류 확인 | MISSING | B | Platform-owned Sentry org (one DSN per app via API) or own error endpoint; `@sentry/react-native` needs Plugin for native symbols | M |

## 9. AI and external data

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 86a | In-app AI chat / summarisation / classification | 일기 쓰면 AI가 감정 분석 | MISSING (NOAPI, FG:68) | B | LLM gateway with per-app token, quota, credits (research note s.2) | M |
| 86b | AI image generation | 프로필 일러스트 만들어줘 | MISSING | B | Same gateway + storage #32 for results | S |
| 86c | OCR (receipt, business card) | 영수증 찍으면 금액 자동 입력 | MISSING | B | Gateway to vision LLM / OCR API | S |
| 86d | Speech-to-text | 말로 메모 | MISSING | B | Record (#47) + gateway STT. On-device `expo-speech-recognition` exists (Dev) as alternative | S |
| 86e | Text-to-speech | 단어 읽어주기 | MISSING | A | `expo-speech` (Web yes via SpeechSynthesis, Go yes); premium voices via gateway | S |
| 86f | Translation | 메뉴 영어로 번역 | MISSING | B | Gateway (LLM or Papago key) | S |
| 86g | Recommendations | 취향에 맞는 레시피 추천 | MISSING | B | Simple: rule/SQL RPC (#26); smarter: gateway embeddings + pgvector (C) | M |
| 87 | Weather | 오늘 날씨 보여줘 | MISSING (NOAPI) | B | Gateway to 기상청 via 공공데이터 (platform key) or Open-Meteo (commercial use needs paid plan, verify) | S |
| 88b | 공공데이터포털 APIs (bus, pharmacies, air quality, holidays) | 근처 약국 찾기 | MISSING (NOAPI) | B | Platform serviceKey per API (each API needs separate approval), gateway cache; most lack CORS so Web preview needs the proxy anyway (inf.) | M |
| 89 | Exchange rates | 환율 계산기 | PARTIAL - technically fetchable keyless, but prompt forbids (NOAPI) | B | Gateway cached endpoint (한국수출입은행 key or ECB); relaxing NOAPI for keyless CORS-enabled APIs is a short-term option | S |
| 90 | Stocks / crypto prices | 내 주식 수익률 | MISSING | B | Gateway with licensed data provider; market-data licence terms may restrict redistribution | M |
| 91 | News / blog search | 관련 뉴스 보여주기 | MISSING | B | Gateway to Naver Search API (platform key, daily quota) or RSS fetch | S |
| 92 | Web scraping / fetch arbitrary URL | 이 사이트 가격 가져와 | MISSING | B | Gateway fetch with allow-list, robots/terms respect, caching; often legally restricted - offer RSS/API instead | M |
| 93 | Google Sheets / Notion / Slack / Discord integration | 신청서 내용을 구글시트에 저장 | MISSING | D | Data lives in owner's workspace: Slack/Discord = owner pastes incoming-webhook URL (shortest); Sheets/Notion = OAuth connect on platform, tokens in vault (B), triggered by #39 | M |
| 94 | Calendar sync (Google Calendar) | 구글 캘린더랑 연동 | MISSING | D | Owner/end-user OAuth (Google verification for calendar scope); alternative: .ics export or device calendar #73 | L |

## 10. App owner operations, data, offline, i18n, look

| # | Capability | Example request | Status today (evidence) | Class | What delivering it needs | Effort |
|---|---|---|---|---|---|---|
| 95 | Owner back-office (view users, edit content, export data, moderate) | 관리자 페이지에서 주문 확인 | MISSING (FG:112) | B | Platform-hosted owner console per app reading the app's tables with service role, scoped by app; or a generated in-app admin screen gated by #3 | L |
| 96 | Owner data import/seed (upload menu CSV) | 상품 100개 엑셀로 등록 | MISSING | C | Public/owner tables (#15) + console import (#95) | M |
| 97 | Test vs live data separation | 테스트 데이터 따로 | MISSING (FG:116) | C | Two schemas/prefixes per app and a promote step | L |
| 98 | Offline use with later sync | 지하철에서도 기록하고 나중에 동기화 | PARTIAL - AsyncStorage in PKG; no sync rules | A | Prompt pattern: local queue + upsert by client-generated uuid + last-write-wins; full conflict handling is L | M |
| 99 | iOS app | 아이폰에서도 | MISSING (ANDROID) | D | Owner Apple Developer account ($99/yr): App Store 4.2.6 rejects apps from app-generation services unless submitted by the content owner (inf. from guideline text, verify). Shortest: App Store Connect API key upload, EAS submit | L |
| 100 | Play Store release under owner's name | 플레이스토어에 올려줘 | MISSING (FG:106) | D | Owner Play Console account; per-app package name + upload key; platform generates AAB and listing | L |
| 101 | Store listing assets, privacy-policy page, deletion URL | 개인정보처리방침 만들어줘 | MISSING | B | Platform-hosted pages per app (B-web) generated from capabilities used; data-safety form draft | M |
| 102 | App icon & splash generation | 앱 아이콘 만들어줘 | MISSING (FG:25, APPJSON) | B | Image generation via gateway + write to `assets/` + `app.json` icon fields | M |
| 103 | OTA updates to installed app | 수정하면 깔린 앱에도 반영 | MISSING (FG:107) | B | `expo-updates` + EAS Update channel per app, publish on each modification | M |
| 104 | Dark mode / theming | 다크모드 지원 | WORKS - `userInterfaceStyle: automatic` (`app.json:9`), `use-color-scheme` hooks in template | A | none (freeform must write its own; prompt rule) | - |
| 105 | Custom fonts | 귀여운 손글씨 폰트로 | PARTIAL - `expo-font` in PKG but no font files and no asset write | A | `@expo-google-fonts/*` packages (Noto Sans KR, Gowun, etc.); Web yes, Go yes | S |
| 106 | Icons | 아이콘 넣어줘 | WORKS - `@expo/vector-icons`, `expo-symbols` in PKG | A | none | - |
| 107 | Animations / gestures / drag reorder | 드래그로 순서 바꾸기 | PARTIAL - reanimated + gesture-handler in PKG; reorder hand-rolled | A | `react-native-reorderable-list` or similar (inf.), Web yes | S |
| 108 | Multi-language UI | 영어/한국어 지원 | PARTIAL - Korean only (KO) | A | `expo-localization` + `i18n-js`; per-project language list; Web yes | S |
| 109 | KRW / date formatting | 금액에 원 단위 콤마 | WORKS (inf.) - `Intl`/`toLocaleString('ko-KR')` on Hermes and web; no prompt rule | A | Prompt rule: currency integers, `Asia/Seoul` timezone, dates via `Intl.DateTimeFormat` | S |
| 110 | Date/time pickers and calendar UI | 날짜 골라서 예약 | PARTIAL - hand-rolled only | A | `react-native-calendars` (pure JS, Web yes) + `@react-native-community/datetimepicker` (Web no -> web fallback) | S |
| 111 | Simple 2D games / canvas | 간단한 미니게임 | PARTIAL - reanimated/Views only | A | `@shopify/react-native-skia` (Go yes; Web needs CanvasKit wasm setup, inf.) or keep Views | M |
| 112 | Accessibility | 글씨 크게 보기 | PARTIAL (no rule) | A | Prompt rule: accessibilityLabel, font scaling | S |
| 113 | Shareable web version / public link | 친구에게 링크로 앱 보여주기 | MISSING (FG:103) | B | Public preview host per app (separate origin) | M |
| 114 | Pull-to-refresh, lists, forms, timers in foreground | 타이머, 목록 | WORKS - RN core | A | none | - |

---

## Counts

121 rows (row numbers are not contiguous; some are split as 45a/45b, 86a-g, 88b). Counted mechanically from the tables above.

| Status | Count |
|---|---|
| WORKS | 6 (#24, #53, #104, #106, #109, #114) |
| PARTIAL | 19 |
| MISSING | 96 |

| Class | Count |
|---|---|
| A (package + prompt) | 46 |
| B (platform service) | 41 |
| C (DB model) | 20 |
| D (owner account) | 8 |
| E (infeasible / policy) | 6 |

## (1) Category-B grouped by shared building block

| Building block | Unlocks (rows) | Notes |
|---|---|---|
| B1. API gateway: per-app token, quota, credit metering, secrets vault, CORS-safe proxy | AI 86a-d, 86f, 86g; weather 87; 공공데이터 88b; FX 89; stocks 90; news 91; scraping 92; email 43; SMS 44; geocoding 60; auto-moderation 29; rate limiting 30; analytics 84; icon generation 102; push send 41 (send API) | Largest single unlock (~20 rows). Also makes the web preview able to call APIs that lack CORS |
| B2. Server functions / RPC runtime (platform-reviewed templates, `security definer`) | account deletion 14, Naver bridge 10, phone OTP hook 12, webhooks out 39, PG webhook verification 81, IAP receipt check 82 | Overlaps with C: many C rows (#19, #21, #22, #26) are "allow-listed RPC templates" in the same mechanism |
| B3. Auth configuration on the generated-apps project (SMTP, OAuth providers, anonymous, per-app redirect allow-list) | 1, 6, 7, 8, 9, 12 | Requires the per-app user pool decision (C #2) first or the providers are shared across apps |
| B4. Storage buckets with per-app/per-user path policies | 13, 32, 48, 86b output, 102 assets, 96 import files | Single Supabase Storage setup |
| B5. Realtime (guard-approved publication management + channel auth) | 36, 37 (+ 18 chat, 20 marketplace live) | Depends on shared-data C rows to be useful |
| B6. Scheduler / cron runner | 38, plus timed pushes/emails for 41, 43, 44 | pg_cron or platform job table calling B1/B2 |
| B7. Push infrastructure (FCM project, APNs key, token table) | 41 | Needs Dev build path; send goes through B1 |
| B8. Platform-hosted web pages per app (privacy policy, deletion URL, reset page, OAuth callback, app links, public share link) | 6, 14, 63, 101, 113 | Static/SSR on platform domain |
| B9. Owner console | 84, 85, 95, 96, 28 queue | Needs C #2/#3 |
| B10. Release infra (EAS Update channel, per-app identifiers) | 103, and prerequisite for 99/100 | |

Minimum set that unlocks the most: B1 (gateway) + B4 (storage) + B3 (SMTP/OAuth) + C #2/#3/#4 (per-app users, roles, membership policy templates). Those four cover roughly 45 of the 75 B/C/D/E rows directly or as prerequisite.

## (2) Category-A quick wins (no server, works in web preview)

Installed already, only a prompt rule needed:
- #24 own-data search (`ilike`), #109 KRW/date formatting rules, #112 accessibility rules, #64 RN `Share`, #45b `Linking` tel/mailto, #104 dark mode, #106 icons, #66 `Vibration` (Android).
- #74 keep-awake: `expo-keep-awake` is already in node_modules (TRANS); add to PKG so the model is told.
- #51 export: `expo-file-system` already in node_modules (TRANS); declare it.

One package each, Web yes, Expo Go yes, no `app.json` change:
- #54 charts: `react-native-svg` + `react-native-gifted-charts` + `expo-linear-gradient` (also #55, #68 QR generate via `react-native-qrcode-svg`).
- #55 `expo-blur`; #65 `expo-clipboard`; #34 `expo-image-manipulator`; #35 `expo-video`; #46 `expo-audio` (playback); #86e `expo-speech`; #52 `expo-document-picker` + `papaparse`/`xlsx`; #50 `expo-print` (Web = print dialog); #105 `@expo-google-fonts/noto-sans-kr` etc.; #108 `expo-localization` + `i18n-js`; #110 `react-native-calendars`; #80 `expo-network`.

Need only an `app.json` permission string (still Web yes): #31 `expo-image-picker`, #57 `expo-location` (foreground), #33 `expo-camera` (Web partial), #79 orientation, #63 per-app `scheme` (platform-side, one line in scaffold).

## (3) What the web preview cannot show, and how others preview

Native-only or web-degraded: push (#41), local scheduled notifications (#42), native maps (#58 with expo-maps/react-native-maps), WebView embeds (#49, #56, #59 need web fallbacks), biometrics (#69), pedometer/sensors (#70), health data (#71), contacts (#72), device calendar (#73), NFC (#75), Bluetooth (#76), widgets (#77), background location/geofencing (#62), background tasks (#40), IAP (#82), AdMob (#83), haptics (#66, no-op), native date picker (#110), barcode scanning (#67, limited on web), SMS composer (#45b), native social login with ID token (#9), deep links/app links (#63), app icon/splash (#102), orientation lock (#79), kiosk (#78). Also behaviour differences: `Alert.alert` (already banned, `env-constraints.js:19`), keyboard handling, safe areas, gestures, `@expo/ui` components (FG:28).

Competitors:
- Rork: Pro plan = QR code opened in Expo Go; Max = native SwiftUI with a browser installer on Mac (rork.com/faq). Expo Go cannot load native modules outside the Expo SDK; no Rork doc found on dev builds for custom native modules (unverified).
- a0.dev: react-native-web preview in browser plus QR to its own a0 app or Expo Go; changes sync live (docs.a0.dev/development/testing/web-preview). A custom container app means they control which native modules are present (inf.).
- Bolt: "Device Preview" button shows a QR for Expo Go; first open takes a while to build; Bolt docs state Universal/App Links do not work in the preview or Expo Go (support.bolt.new/integrations/expo).
- Replit / PlayCode docs: Expo Go supports only Expo SDK modules; anything else needs a development build.

Implication: the common pattern is web preview + Expo Go QR (served by a per-project Metro/tunnel or an Expo Update). Our equivalent options: (a) publish each modification as an EAS Update and open it in Expo Go or in a platform-owned dev-client app that bundles every allow-listed native module (the a0 approach, inf.) - this covers almost every native row above without a 21-minute APK; (b) keep APK builds for final checks. Push (#41) cannot be previewed in Expo Go since SDK 53; only the dev-client route covers it.

## (4) Top 10 by frequency x failure severity today

| Rank | Capability | Why |
|---|---|---|
| 1 | Shared/public data + per-app user pool + roles (#2, #3, #4, #15, #16) | Underlies community, booking, shop, menu, team, chat, leaderboard; refused today; also a data-exposure risk if done wrong |
| 2 | Photo pick + upload storage (#31, #32) | Asked in most consumer apps (profile, posts, receipts, listings); refused |
| 3 | Push + local reminders (#41, #42) | Asked in to-do, habit, booking, delivery, chat; refused, and the "remind on next open" substitute is weak |
| 4 | Charts (#54) | Every tracker/finance/fitness app; silently degraded to bars |
| 5 | Maps + location + Korean address search (#57-#60) | Delivery, real estate, store finders; currently faked (empty box) - the worst failure type |
| 6 | Booking without double-booking (#19) + date/calendar pickers (#110) | Very common Korean SMB request (미용실, 학원, 병원); impossible today |
| 7 | In-app AI (#86a-d) | Requested reflexively in AI-builder users; refused |
| 8 | Realtime chat (#18, #36) | Community/dating/delivery; refused |
| 9 | Social login, Kakao first (#8) + working signup mail (#1) | Korean users expect Kakao; shared 2 mails/hour breaks every login app once >2 people sign up per hour |
| 10 | Payments (#81) | Shop, booking deposit, delivery; refused; needs owner merchant onboarding |

Sources for section 3:
- https://rork.com/faq
- https://docs.a0.dev/development/testing/web-preview
- https://support.bolt.new/integrations/expo
- https://expo.dev/blog/bolt-expo-integration-announcement
- https://docs.replit.com/learn/mobile/expo
- https://dev.to/davekurian/rork-can-scaffold-a-react-native-app-it-cant-follow-you-to-the-app-store-9h
