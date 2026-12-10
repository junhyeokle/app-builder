# 방향 A — 따뜻하고 친근하게 (warm)

> **현재 상태 (2026-12-11)** — 시안이다. 실제 플랫폼 화면에는 적용하지 않았다. 3안 중 하나를 고르는 것은 결정이 필요한 일이다 ([docs/STATUS.md](../../../STATUS.md)).

정적 목업이에요. 실제 플랫폼 코드는 바꾸지 않았어요. 파일: `landing.html`(로그인 전), `home.html`(로그인 후 내 앱), `workspace.html`(만들기 화면. 위쪽 노란 줄무늬 띠에서 a~e 상태를 바꿔요. `#a`~`#e`, 휴대폰 대화 탭은 `#d-chat`으로 바로 열 수 있어요).

## 토큰

```css
:root{
  --paper:#FFF8F0;      /* page: off-white with a little peach */
  --paper-deep:#FBEEDD; /* canvas behind documents, sunken bands */
  --card:#FFFFFF;
  --ink:#241A12;        /* warm brown-black, 17:1 on white */
  --ink-2:#4A3E33;      /* body copy, 9.8:1 on paper */
  --muted:#6B5D50;      /* secondary copy, 6.0:1 on paper, 5.6:1 on paper-deep */
  --line:#EADCC9; --line-strong:#8C7660; /* inputs: 4.3:1 on white */
  --accent:#FF6B2C;     /* tangerine; always carries INK text (6.0:1), never white */
  --accent-ink:#B13F0B; /* accent used as text, 5.6:1 */
  --accent-soft:#FFE3D3;
  --butter:#FFE9A8; --mint:#CDEBD9; --sky:#D6E8FA; --lilac:#E6DDF7; --peach:#FFD9C2; /* drawn shapes only */
  --ok:#1E7A45; --bad:#B42318;
  --r-pill:999px; --r-card:24px; --r-inner:16px; --r-chip:10px; /* phone frames 32–50px */
  --display:"Black Han Sans";            /* headlines and big numbers only */
  --body:"Gothic A1" 400/500/700/800;    /* everything else */
}
```
Type scale: display 80 / 52 / 40 / 32; UI 20 (section) / 17 (lead) / 16 (body) / 14 (secondary) / 12–13 (tags). Korean copy everywhere has `word-break: keep-all`. Focus: 3px ink outline, 2–3px offset.

## 참고한 것 (VoltAgent/awesome-design-md)

- **Wise**: one accent only, used as a fill with dark text instead of white; a very heavy display face for the big moment (Black Han Sans plays the role of the weight-900 display); 24px card radius everywhere; the single "signature" interactive card (here the share link + QR card on the dashboard).
- **Airbnb**: the accent is rare — 90% of each screen is neutral, the orange appears only on the one action that moves you forward; the pill-shaped "ask" box with the action button inside it on the landing page; one shadow tier only.
- **Clay**: warm off-white canvas instead of cold white; product fragments drawn small inside soft coloured shapes instead of screenshots; footer and closing band stay light.
- **Notion**: the pastel tint family (peach, butter, mint, sky, lilac) as category colour — used here for section icons in the 설계서 and the app tiles on home, never for text.
- **Lovable**: warm neutral borders, pill buttons, the soft "inset" bottom edge on the primary button, restraint (two weights do most of the work).
Nothing copied: no logos, names, illustrations or copy.

## 레이아웃 결정

- **로그인 전 소개 페이지**(감사 #25): the hero *is* a working demo — three steps (말하기 → 설계서 고치기 → 앱 받기) cycle on their own and can be clicked. Example apps are drawn phones in the real 분위기 catalogue colours (cozy, playful, fresh, finance), so they double as a preview of the mood picker. One action, "앱 만들어 보기", repeated top and bottom.
- **Workspace = chat on the left, one big canvas on the right whose content follows the stage**: 설계서 → 만드는 중 → 미리보기. The persistent project sidebar is gone; the app list lives on `home.html`. A three-step progress pill in the top bar always says where you are.
- **설계서 looks like a document**, not a form: big editable name, sections with coloured icons, switches on the right, "AI가 추가/AI가 정함" lilac tags, login as three choice cards (the unavailable one is shown dashed, not hidden), mood as visual swatches, "아직 안 되는 것" in red-dashed boxes. The build button is sticky at the bottom of the document so it never scrolls away.
- **기다리는 5분**(감사 #4): elapsed clock + honest range (보통 4~6분), a striped bar driven by stage, a dark "지금 하는 일" line that names the screen being made, four phone screens that colour in one by one, the six stages with times, the 설계서 features ticking off, and a mint "창을 닫아도 계속 만들어요 / 다 되면 메일 받기" card.
- **완성 화면에 개발자 말 없음**(감사 #15): "코드" and "APK 빌드" are replaced by "친구에게 보내기" (link), "내 휴대폰에 설치하기" (설치 파일) and "바뀐 기록" (versions). The failure is a red card in the chat that says what stayed the same (버전 3 그대로), offers two next steps, and hides the technical reason and a 도움 요청 번호 under "자세히". The chat input is never locked after a failure (감사 #1).
- **앱 관리** is a top-level tab next to 만들기 (disabled until the app exists); the share link + QR card is the largest thing on it.
- **휴대폰**(감사 #2): one pane at a time with a bottom tab bar (대화 / 설계서·진행·미리보기 / 앱 관리); a red dot on 대화 when a failure message arrived while you were on the preview. The model picker became "빠르게 / 보통 / 꼼꼼하게" (감사 #12).

## 실제 제품 정보 구조에 바꿀 것

1. `/` before login = the landing page; after login = `home` (list + new-app box), instead of redirecting to a reused blank project.
2. Drop the always-on project sidebar; project switching goes through home (with find and paging, 감사 #5).
3. One canvas per project whose default view follows status (`chatting` → 설계서, `building` → progress read from `progress_stage` on load, `done` → preview), so returning mid-build shows progress.
4. Make 앱 관리 (dashboard) a sibling tab of 만들기 in the project header, not a separate page you have to find.
5. Move 코드 보기 / 기기 연결 / 저장소 주소 behind a "더 보기 › 개발자용" menu; primary surfaces speak only in 링크 / 설치 / 버전.
6. Keep failures inside the chat as structured cards (what stayed, what to do, 자세히), never as raw server text.
