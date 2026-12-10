# B — clean, precise, premium

> **현재 상태 (2026-12-11)** — 시안이다. 실제 플랫폼 화면에는 적용하지 않았다. 3안 중 하나를 고르는 것은 결정이 필요한 일이다 ([docs/STATUS.md](../../../STATUS.md)).

A static mock-up only. Nothing here is wired to `platform/`. Open `landing.html`, `home.html` and `workspace.html` directly in a browser. The workspace has a dashed "목업 상태" strip at the top for switching between the five states. It is not product UI. Opening `workspace.html#c` starts in a given state (a–e).

## Tokens

```css
:root {                                 /* light */
  --canvas:#F5F6F8; --surface:#FFFFFF; --surface-2:#F0F2F5; --surface-3:#E8EBEF;
  --ink:#15181E; --body:#3E4450; --muted:#5D6470;           /* muted on canvas 5.5:1 */
  --hairline:#E2E5EA; --hairline-strong:#C9CED6; --field-border:#8C94A0;  /* inputs 3.1:1 */
  --accent:#00775F; --accent-ink:#FFFFFF; --accent-soft:#E3F3EE; --accent-text:#00664F;
  --warn:#9A5B00; --warn-soft:#FBF1DE; --danger:#B42318; --danger-soft:#FCEBE9;
}
:root[data-theme="dark"] {              /* also used by prefers-color-scheme: dark */
  --canvas:#0D0F13; --surface:#14171C; --surface-2:#1A1E24; --surface-3:#22272E;
  --ink:#EEF0F3; --body:#C3C8D1; --muted:#949BA7;           /* muted on canvas 6.9:1 */
  --hairline:#252A31; --hairline-strong:#363C45; --field-border:#646C7A;
  --accent:#4FD1B0; --accent-ink:#04261D; --accent-soft:#10302A; --accent-text:#6FDDC1;
  --warn:#F2B65A; --warn-soft:#2E2413; --danger:#FF8A7F; --danger-soft:#34191A;
}
--font: "IBM Plex Sans KR";  /* 400/500/600/700, one family. Plex's engineered strokes read as "precise" */
--fs-display: clamp(40px … 68px) / 1.08 / -0.035em;  --fs-h1: clamp(30px … 44px);  --fs-h2: clamp(24px … 32px)
--fs-h3: 20px; --fs-title: 17px; --fs-body: 15px / 1.6; --fs-small: 13px; --fs-cap: 12px
--space: 4 8 12 16 24 32 48 72 96;   --radius: 6 (chips) · 10 (controls) · 14 (panels) · pill
```
Every text pair was checked numerically. The lowest is warn on warn-soft at 4.84:1. `word-break: keep-all` is set on `body`.

## What came from which reference (principles only)
- **Linear**: a ladder of surfaces with hairlines instead of shadows. The accent appears only on the brand mark, focus ring and primary action. Display type with tight negative tracking.
- **Vercel**: a near-monochrome base, with ink-black used as a second, quieter "strong" button (`btn-ink`). Elevation is a 1px ring plus one long soft shadow, used only on the phone.
- **Stripe**: tabular figures wherever numbers sit in a row (elapsed time, counts, dates). The light display weight comes back in the "how it works" step numbers.
- **Mercury**: one saturated action colour against a pale, slightly cool canvas. Two worlds (light and dark) that share one structure.
- **Claude**: hierarchical radii (chip < control < panel < phone). The product is shown at real scale (live phone screens) instead of illustrations.
- **Deliberately not taken**: indigo or purple accents (Linear, Stripe and Mercury all use them, and on this kind of product they read as the generic AI-SaaS look), gradient meshes, cream and coral, monospace labels. The accent is a deep **green-teal**. It reads as "go / it's live", and it is not the blue the generated apps use by default (the kit's "깔끔한 기본" mood is #2D5BE3), so the platform's colour and the app's colour never compete.

## Layout decisions
- **The phone is the hero everywhere.** The landing demo, the sheet's side pane, the build screen, the preview and the home thumbnails all use the same CSS phone. The generated app keeps its own mood colours inside it, so the frame stays neutral and the app inside it is the colourful part.
- **The workspace is three working panes, not a sidebar + chat + preview.** The project list moves out to `home.html`, which frees the left edge for the conversation. The middle pane changes with the stage: the 설계서 as a document → the build → the live preview → the dashboard. The right pane supports it: the preview before the build, "기다리는 동안" during the build, and sharing after.
- **The journey sits in the top bar** (대화 → 설계서 → 만들기 → 완성) while the app is being made. Once the app exists, it is replaced by a 만들기 / 관리 switch, because after that point the stages no longer matter.
- **The build screen is worth watching.** It shows elapsed time against "보통 4~6분", six named stages with a filling bar, and the phone drawing the current screen block by block. It also has a checklist of what is being made, with times, and a plain-language "방금 한 일" feed. Beside it are the promise that closing the window is safe, an "알림 받기" switch, and what you can do once the app is ready.
- **Failure is a card in the chat.** It says what stopped, in plain words, and confirms the app is still as it was. It offers one concrete next action plus "그대로 두기". The technical detail stays behind "자세히", which also has a copy button.
- **Developer words are gone from primary surfaces.** "APK 빌드" becomes "안드로이드 폰에 설치하기" (folded under 나누기). The code view is removed. The model picker becomes "AI 품질: 균형". Status is always a word, never a dot alone.
- **Responsive.** At 1440 all three panes show. Below 1280 the conversation stays and the other two panes become tabs. Below 760 there is one pane at a time with a bottom tab bar (대화 / stage pane / helper pane). The panes scroll internally, and the page never scrolls sideways.

## Suggested IA changes for the real product
1. Add a public `/` landing page. Logged-in users go to `/apps` (the home list), not to a blank workspace that gets reused.
2. Remove the persistent project sidebar from the workspace. Switching apps happens through the home list (with search, filters and paging). This also fixes the 30-item limit and the hover-only "⋯" menu.
3. Make one URL per app with two modes, `/apps/[slug]` (만들기) and `/apps/[slug]/manage` (관리). The dashboard becomes a peer of the builder, not a separate page.
4. Make the build state server-truth (`progress_stage` plus start time), so returning to an app mid-build resumes the same screen. Let people type during a build and queue it as "완성 뒤 이어서".
5. Move the code view and device-link tools to an "고급" area under 관리, out of the main flow.

## Known weak spots
- The QR codes are decorative patterns, not scannable.
- The bars and segmented controls inside the phone screens use `em` units. At the smallest thumbnail size (92px wide on phone-width home) they are illegible. They are meant only as shapes.
- The build screen's stage names and the "방금 한 일" lines are invented. The real generator reports one stage string today, so this needs per-step progress events from the generator.
- The sheet's 기능 switches and mood picker work in the mock (the mood changes the side preview live). Free-text edits are not reflected anywhere.
- In dark mode the phone bezel sits close to the canvas. A 1px ring separates them, but it is less crisp than in light mode.
