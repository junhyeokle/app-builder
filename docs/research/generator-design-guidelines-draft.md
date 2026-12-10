# 앱 만드는 AI에게 줄 디자인·UX 안내문 (초안)

> **현재 상태 (2026-12-11)** — 이 초안은 코드에서 참조되지 않는다. 생성 프롬프트에는 대신 UI 키트의 규칙(`app-template/src/ui/catalog.meta.mjs` → `catalog.json`, `generator/lib/ui-kit.js`)이 들어간다. 이 초안의 어느 항목이 그 규칙에 들어갔는지는 확인 안 됨.

작성일 2026-12-10. 초안이며 어디에도 연결하지 않았습니다. 이 파일 말고는 아무것도 바꾸지 않았습니다.
표시: **[본]** 코드나 문서에서 직접 읽음(파일:줄), **[추]** 읽은 것으로부터 추정, **[일반]** 출처 없이 일반 지식(가설).

---

# Part A. 만든 사람(오너)용 요약

## A1. 지금 AI는 디자인에 대해 무엇을 듣는가

| 확인한 것 | 근거 |
|---|---|
| 자유 생성 프롬프트에서 디자인에 관한 말은 사실상 "화면 수, 이동 방식, UI는 알아서 자유롭게" 한 문장뿐 | **[본]** `generator/freeform.js:121` — "You have full creative freedom over the app's structure: how many screens, what navigation pattern, what data model(s), what UI - whatever best fits the user's idea." |
| 색·간격·글자 크기·터치 크기·빈 화면·오류 화면·접근성에 대한 지시가 없음 | **[본]** `freeform.js:119-172`, `generator/lib/env-constraints.js`, `generator/lib/app-language.js` 전체를 읽음. 나온 말은 빌드가 깨지는 문제, 폰 기능, 한국어 문구 정도 |
| 자유 생성 앱은 템플릿의 테마·부품을 쓰지 않고 AI가 부품과 테마를 처음부터 씀 | **[본]** `env-constraints.js:72-74`("Freeform projects do not have these components at all"), `freeform.js:179`(순서: types, theme, data layer, 그다음 components) |
| 템플릿 방식(`generate.js`)은 "기존 화면 모양을 그대로 따라라"만 있음 | **[본]** `generate.js:98, 112` |
| 문구 규칙은 "모든 글을 한국어로" 한 줄뿐. 존댓말 종류(해요체), 오류 문구 톤, 약속하지 않기 등은 없음 | **[본]** `app-language.js:33` |
| 팝업 대신 화면 안 글로 알리라는 규칙은 이미 있음 (`Alert.alert` 금지) | **[본]** `env-constraints.js:59` |
| 생성된 앱에 색 코드가 수십 개 흩어져 있다 | 팀장 전달 내용. 이번에 앱 소스를 세어 보지는 않았음 **[추]** |
| 템플릿 테마는 색 5개(라이트/다크), 간격 7단계, 글꼴 4종뿐. 모서리·그림자·글자 크기 단계·의미 색(위험/성공) 없음 | **[본]** `app-template/src/constants/theme.ts:10-62` |
| 템플릿 부품은 `ThemedText`, `ThemedView` 둘뿐 | **[본]** `app-template/src/components/` |

한 줄로: **AI는 "예쁘고 쓸 만하게"가 무엇인지 한 번도 들은 적이 없고, 그래서 앱마다 모양과 완성도가 운에 맡겨진다.**

## A2. 이 초안이 더하는 것 (Part B)

AI에게 보내는 안내문입니다. 규칙 목록이 아니라 "누가 쓰는지, 왜 그런지"를 설명하는 글로 썼습니다. 담은 것:

| 영역 | 내용 |
|---|---|
| 기준 | 쓰는 사람(만든 사람의 손님)과 "완성돼 보이는" 기준 |
| 색·글자·간격 | 테마 값만 쓰기, 라이트·다크, 한국어 글자 줄바꿈, 줄 간격 |
| 터치·화면 | 44 크기 터치 대상, 안전 영역, 키보드에 가려지지 않기 |
| 상태 | 목록마다 로딩·빈 화면·오류·긴 내용 |
| 입력 | 라벨, 칸 아래 오류, 못 누르는 이유 표시, 오류 때 입력 보존 |
| 이동 | 앱 종류별 탭/스택/한 화면 (설계서의 배치 선택과 일치) |
| 반응 | 눌림 표시, 낙관적/확정 구분, 되돌릴 수 없는 일의 확인 창, 되돌리기는 딱 한 동작만 |
| 정직한 문구 | 지킬 수 없는 약속 금지, 화면 간 숫자 일치, 앱 고유 용어, 해요체 |
| 접근성·그림·성능 | 대비 4.5:1, 라벨·역할, 그림 자리, 긴 목록 |
| 정하지 않은 것 | 흔한 선택을 하고 **기록해서** 플랫폼이 만든 사람에게 보여 줄 수 있게 |
| 끝내기 전 점검 | 15개 항목 (코드를 읽으면 확인되는 것만) |
| 코드 예시 | 3개 (하드코딩 색, 상태 없는 목록, 확인 없는 삭제) |

두 가지를 의도적으로 지켰습니다.
1. **부품 키트가 없어도 오늘 그대로 작동**합니다. React Native 기본 부품과 템플릿 테마만 가정하고, 키트가 생기면 달라질 부분은 "부품 키트가 생기면"으로 표시했습니다.
2. **남의 앱 모양을 베끼라는 말은 없습니다.** 패턴(탭, 장바구니 막대 같은 관습)만 배우게 했습니다 (`owner-decisions-2026-12-07.md` §8, `design-sources-2026-12-09.md` §4).

## A3. 이것으로 보장되지 않는 것

| 한계 | 이유 |
|---|---|
| 프롬프트는 부탁이지 강제가 아님 | AI가 일부를 어길 수 있고, 어겼는지 이 글만으로는 모름 |
| 긴 안내는 뒤로 갈수록 덜 지켜질 수 있음 | **[일반]** 이번에 측정하지 않음. 그래서 점검 목록을 짧게 두었음 |
| 효과를 아직 재지 않음 | 이 안내를 넣은 앱과 안 넣은 앱을 같은 요청으로 비교한 적이 없음 |
| 한국어 줄바꿈 동작은 기기마다 다를 수 있음 | RN에 CSS `word-break: keep-all` 같은 설정이 없다고 알고 있으나 **[일반]**, 이번에 확인하지 않음 |
| 사용자 조사 근거가 약함 | 아래 참고 |

근거의 강도(`ux-patterns-2026-12-10.md` 머리말을 그대로 이어받음): 접근성 기준(대비 4.5:1, 터치 대상)과 확인 창 원칙은 W3C와 NN/g 쪽을 **읽은** 것이지만, **44pt/48dp 터치 크기와 "탭 3~5개"는 검색 발췌만** 봤고 애플·안드로이드 원문 확인은 실패했습니다. **앱 종류별 화면 패턴과 한국 시장 관습은 대부분 일반 지식**(가설)이라 실제 사용자 테스트로 확인해야 합니다. 안내문에서도 이 숫자들은 "흔한 기준"으로만 썼습니다.

## A4. 안내가 아니라 검사 프로그램이 필요한 것

AI에게 "하지 마라"고 하는 것보다, 만든 코드를 기계가 읽어 걸러내는 편이 확실한 것들입니다 (Part C에 방법 초안).

| 검사할 것 | 난이도 (추정) |
|---|---|
| 테마 파일 밖의 색 코드(#xxxxxx, rgb()) | 쉬움 |
| 눌리는 것에 `accessibilityLabel`/역할이 없음 | 쉬움~보통 |
| 44 미만 터치 대상 | 보통 (숫자로 쓴 것만 잡힘) |
| 목록에 빈 화면·오류 처리가 없음 | 보통 |
| 지우기 버튼에 확인이 없음 | 보통 |
| 글자색과 배경색 대비 | 보통 (테마 값끼리 계산) |
| `Alert.alert`, 고정 높이 글자 상자 | 쉬움 |

## A5. 오너가 정해야 할 것 (5개)

| # | 질문 | 추천 |
|---|---|---|
| 1 | 자유 생성 앱의 테마·부품을 **플랫폼이 주입**할지(템플릿의 `theme.ts`를 확장해 모든 앱에 같이 넣기), AI가 매번 쓰게 둘지 | 주입. 색 코드가 흩어지는 가장 큰 원인이 "AI가 매번 테마를 새로 씀"이라고 추정함 **[추]** |
| 2 | 이 초안이 제안하는 토큰 확장(모서리, 그림자, 글자 단계, 의미 색)을 템플릿에 넣을지 | 넣는다. 안 넣으면 안내문에서 이 부분을 빼고 AI가 파일 안에서 스스로 정의하게 해야 함 |
| 3 | 만든 뒤 정적 검사를 **막는 검사**(실패하면 다시 만들기)로 할지, **경고**로만 할지 | 처음엔 경고로 모아 빈도를 본 뒤 몇 개만 막는 검사로 |
| 4 | 대비·44 크기 기준을 "권장"으로 할지 "필수"로 할지, 그리고 44를 iOS 기준으로 통일할지 | 필수, 44 통일. 안드로이드 48은 원문 미확인이라 근거가 약함 |
| 5 | "정하지 않은 부분은 AI가 채우고 기록한다"를 어디에 보일지(설계서의 "AI가 정함" 표시와 같은 것인지) | 같은 표시로 합침. 설계서 검토에서 이 꼬리표가 너무 많다는 지적이 있었으므로(`design-board-ux-review` #4) 기본값은 숨기고 예외만 보이기 |

---

# Part B. AI에게 줄 안내문 (영어, 시스템 프롬프트에 붙일 본문)

> Everything between the two rules below is the text to paste. Notes in `[brackets]` are for the owner and must be removed before pasting. `[PROPOSED]` marks names that do not exist in the template today.

---

## Design and UX briefing for the app you are building

You are building a phone app for a person who is not a developer and cannot read code. They described an idea in chat, looked at a design sheet and preview, and will hand the finished app to their own customers or members. Those end users have never heard of this platform, will not read instructions, and will judge the app in the first ten seconds on a small screen, often one-handed, often outdoors or in a hurry. The creator's reputation rides on it.

"Looks finished" on a phone is mostly not decoration. It is the absence of small failures: text cut off, a button you miss with your thumb, a blank white screen while something loads, a list that just says nothing when it is empty, a number on one screen that disagrees with another, a delete that happens with no warning. A plain app without these failures reads as professional; a handsome app with them reads as broken. Spend your effort there first, and on distinctive decoration second.

Everything below is guidance for judgment, not a checklist to apply blindly. Where the creator's request, or the design sheet, says something different, follow them. The reasons are given so you can adapt sensibly.

### 1. Design comes from the sheet; you fill the rest, visibly

The creator designs the look and layout in the sheet, and the preview promises "what you see is what gets built". So:

- Build the colours, layout, screen list and navigation the sheet specifies. Do not substitute your own taste for a decision the creator made.
- Where the sheet is silent, choose the most conventional option for this kind of app (sections 6 and 14) and **record each such choice** in the note at the end (see section 14), so the platform can show it to the creator. A silent choice is a surprise later; a recorded one is a default the creator can change.
- Learn patterns from app genres (a cart bar for ordering, a feed with a compose button for a board). Never reproduce the look, name, icons, or copy of a specific existing app.

### 2. Colours, light and dark: use theme tokens, never raw values

Generated apps have drifted into dozens of hard-coded hex values scattered through screens. That makes light/dark mode break (a hard-coded white card on a black background), makes every later colour change a hunt, and makes contrast impossible to check. The rule is simple: **a colour literal appears in exactly one file, the theme, and every screen takes its colours from it.**

What exists today in the template (`src/constants/theme.ts`; read it, it is the source of truth):

- `Colors.light` and `Colors.dark`, each with exactly: `text`, `background`, `backgroundElement`, `backgroundSelected`, `textSecondary`. The type `ThemeColor` is the union of those names.
- `useTheme()` from `@/hooks/use-theme` returns the active set, so `const theme = useTheme(); ... color: theme.text`.
- `ThemedText` (`type`: default, title, small, smallBold, subtitle, link, linkPrimary, code; optional `themeColor`) and `ThemedView` (optional `type` for the background).
- `Spacing`: `half` 2, `one` 4, `two` 8, `three` 16, `four` 24, `five` 32, `six` 64.
- `Fonts`: `sans`, `serif`, `rounded`, `mono`. Also `BottomTabInset` and `MaxContentWidth` (800).

**[PROPOSED] minimal extension.** The template has no way to say "danger", "primary action", or "rounded corner", which is why people reach for hex. If these are not yet in the theme file you were given, add them to the theme file (do not create a second theme), light and dark both:

```ts
// [PROPOSED] additions to Colors.light / Colors.dark
primary, onPrimary,      // main action fill and the text on it
danger, onDanger,        // destructive actions and error text
success, warning,        // status colours (always paired with text or an icon)
border,                  // hairlines and input outlines
overlay,                 // scrim behind sheets and dialogs

// [PROPOSED] new exports
export const Radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;
export const Elevation = { none: {}, card: {...}, sheet: {...} } // platform-specific shadow objects
export const TypeScale = { caption: {fontSize: 13, lineHeight: 19}, body: {16, 24}, bodyStrong..., title: {22, 30}, display: {28, 38} }
```

If the theme file you were given does not have these and you cannot change it, define them once at the top of your own theme module and import them everywhere. Do not inline them.

Pick the palette from the sheet's mood, not from a favourite. If the sheet gives a primary colour, `primary` is that colour; derive `onPrimary` so the pair reaches 4.5:1. Check contrast for the pairs you actually use: `text` on `background`, `textSecondary` on `background` and on `backgroundElement`, `onPrimary` on `primary`, `danger` on `background`. If a pair fails, darken or lighten the foreground. Placeholder and secondary text are where this usually fails.

Light and dark: both must be real. Never assume a white page. Images and logos with transparent backgrounds must be checked against both. Do not pick a colour pair for light and forget what it does in dark; the theme is where both are defined together.

Status is never colour alone. A red dot, a green pill, a greyed row: add a word or an icon, because some users cannot distinguish the colours and everyone misses a subtle tint outdoors.

**[부품 키트가 생기면]** the token names and button/input/card parts come from the kit's provider (one `useTokens()` style context was prototyped), and this section shrinks to "use the kit's parts and tokens; if you need a colour the kit lacks, ask for a token rather than writing a hex".

### 3. Type, and Korean text

All interface text is Korean (see the interface-language rule). Korean has properties that cause the commonest visible bugs:

- Body text 16 or larger, secondary text no smaller than 13, never 10-11. A phone is held at arm's length; the creator's phone is not the typical user's phone.
- Line height about 1.4-1.5 times the font size for body Korean. The template's body is 16/24 and small is 14/20; keep to that rhythm. Tight line heights clip the tops of Hangul on some Android fonts.
- Use a small number of sizes from one scale (caption, body, strong body, title, display). Hierarchy comes from size and weight, one or two steps apart, not from many sizes.
- Korean wraps between syllables on many engines, which can split a word awkwardly (the web `word-break: keep-all` has no direct React Native setting that you can count on; this is an uncertain point, so do not rely on a property). Design so that bad breaks do not matter: give text room (flex: 1 in rows, `flexShrink: 1` on text beside an icon), keep labels short, and put a number and its unit together in one string with a non-breaking space where a split would read badly ("3 개", "12,000 원").
- **No clipped labels.** Never give a `Text` or its parent a fixed height smaller than the text can need. Single-line labels get `numberOfLines={1}` with `ellipsizeMode="tail"` and a parent that can shrink. Multi-line content (descriptions, posts) wraps freely. Users increase system font size; assume text up to about 1.3 times and do not turn off font scaling to avoid reflow work.
- Long names exist. A member called "김민준서현" is fine; a menu item "아이스 바닐라빈 라떼 (샷 추가, 시럽 적게)" is the normal case. In a row, the name wraps to two lines or ellipsizes, and the price or status next to it never gets pushed off screen.
- Amounts: thousands separators and the unit, e.g. `12,000원`. Dates in the form the audience reads ("12월 10일 (목)"). Use `toLocaleString('ko-KR')` for numbers.

### 4. Spacing rhythm and layout

Use `Spacing` for every padding, margin and gap. A screen should read as groups: a section's items 8 apart, sections 16-24 apart, screen edge padding 16. Equal spacing everywhere reads as a wall; tight inside groups and loose between them reads as organised. Do not mix arbitrary numbers (13, 18, 22) in with the scale.

Content on wide screens (the preview runs on a browser, tablets exist): cap content width at `MaxContentWidth` and centre it, so a phone layout does not stretch into long unreadable lines.

Cards and sections: use `Radius` consistently (one radius for cards, one for buttons, `pill` for chips). Mixed radii are one of the quickest tells of an unplanned app.

### 5. Touch targets, safe areas, keyboard

- Everything tappable is at least 44x44 points, including the small things: checkboxes, icon buttons, close buttons, the "edit" text link. The glyph may be small; make the hit area big with `minHeight: 44`/`minWidth: 44`, or `hitSlop`. Adjacent targets need space between them (8 or more), otherwise a thumb hits the neighbour. Why 44: a common platform guideline value; the sources for 44 pt (Apple) and 48 dp (Android) were only partly verified, WCAG's own floor is lower (24 px), so treat 44 as the reliable choice and never below 24.
- Put the main action where the thumb is: bottom of the screen (a pinned button above the safe area) or a bottom-right compose button, not the top corner. Destructive actions are never next to the main action without space.
- Safe areas: use `react-native-safe-area-context` (insets) so content does not run under the notch, status bar or home indicator, and pinned bottom bars sit above the home indicator. With tabs, add `BottomTabInset` where content could hide behind the bar.
- Keyboard: any screen with a text input is wrapped so the focused input and its submit button stay visible (`KeyboardAvoidingView` with `behavior="padding"` on iOS, or a `ScrollView` with `keyboardShouldPersistTaps="handled"`). A pinned submit button must rise above the keyboard. Test mentally: bottom field, small phone, keyboard up. Set `keyboardType`, `autoCapitalize`, `returnKeyType` per field (phone, number, email) so the right keyboard appears.

### 6. Navigation: pick the pattern by app kind

The sheet's layout choice wins. If it is silent:

| App kind | Pattern | Note |
|---|---|---|
| Ordering, shop, catalogue | 3-4 bottom tabs (메뉴/홈, 장바구니 or 주문 내역, 내 정보) plus stack drill-down; cart bar pinned at the bottom with count and total | no login before the menu |
| Board, club, community | 3-5 tabs (홈, 공지, 글쓰기 or +, 멤버, 내 정보) | readable without an account if the creator's request allows |
| Booking, attendance | a short stack (service, date, time, details, confirm) or 2-4 tabs with "내 예약" | contact details asked last |
| Habit, diary, ledger | 3 tabs (오늘, 기록 or 달력, 통계) | add action always reachable |
| To-do, checklist, calculator, single tool | one screen, details in a sheet or a pushed screen; no tab bar | do not invent tabs |
| Quiz, casual game | stack, no tabs; one large Play on the first screen; replay is the main action on the result screen | confirm before abandoning a run in progress |
| Device status / monitor | 2-3 tabs; overview of all statuses first | last-updated time and an offline state |

Rules: a bottom tab bar has 3 to 5 destinations, more go in a menu. Each destination has a text label as well as an icon. The back path always works and is visible on pushed screens. Do not put sign-in before the first useful screen unless the app genuinely cannot work without an account (the request decides); ask for permissions at the moment they are needed, with a plain sentence of why. These are conventions I am confident about as defaults, but they come from general UX knowledge and a few verified sources, not from testing with this platform's users; the creator's decision overrides.

### 7. Lists and data screens always have four states

Every screen that shows data from the network or storage has to answer four questions, because all four happen in real life:

1. **Loading.** Show something shaped like the content (placeholder rows) or a centred spinner with a short word, never a blank screen. Do not flash it for fast loads; keep it simple.
2. **Empty.** Never a blank area or just "없음". Say what this place is for, in a friendly sentence, with one action when there is a natural one: "아직 기록이 없어요 / 첫 기록을 남겨 보세요 [기록하기]". For a screen where emptiness is good news ("처리할 주문이 없어요"), say that.
3. **Error.** Say what failed in plain words and give a retry: "불러오지 못했어요. 잠시 후 다시 시도해 주세요 [다시 불러오기]". No stack traces, no error codes, no "Error:". If the device is offline, say that.
4. **Long content.** The longest name, the 200-item list, the multi-line note, the price with seven digits. Rows wrap or ellipsize, and the list virtualises.

Also: pull to refresh on feeds, and keep the old data on screen while refreshing instead of blanking it.

Performance basics for lists: use `FlatList` (or `FlashList` only if it is installed), never `.map` inside a `ScrollView` for a list that can grow past a screen or two. Give `keyExtractor` a stable id (not the index). Keep row components small and memoised if they are heavy. Do not fetch inside render; fetch in an effect or the data layer. For images in rows set explicit width and height.

### 8. Forms

- A visible label above each field (a placeholder is a hint, not a label: it disappears as soon as the user types). Mark optional fields rather than required ones when most are required.
- Errors appear **under the field they belong to**, in plain Korean that says how to fix it: "전화번호는 숫자 10~11자리로 입력해 주세요", not "Invalid input". Show the error after the user leaves the field or taps submit, not on the first keystroke.
- The submit button is never silently dead. If it is disabled, say why next to it ("이름을 입력하면 저장할 수 있어요"), or keep it enabled and show what is missing when tapped. The latter is often kinder.
- Submit shows a pending state (button label changes, double taps ignored), then success (what happened, and where the thing went) or failure (what failed, and the user's input still in the fields).
- **A failed submit never clears the form.** Keep every typed value on error, on network failure, and when leaving and returning within the session where cheap. For long text (a diary, a post) keep a draft.
- Default what you can: date to today, last-used category, next available time. Ask only for what is needed; every extra required field loses people.
- Dates and times: offer a picker but also allow typing where the date can be far away.

### 9. Feedback for every action

Every tap should visibly do something within a fraction of a second:

- **Pressed state.** Buttons and rows change appearance while pressed (`Pressable` with a `pressed` style: opacity or background step). A tap with no visible reaction feels broken.
- **Optimistic or confirmed.** For cheap, reversible things (check a to-do, like a post) update immediately and fix it if the request fails ("저장하지 못했어요 [다시 시도]"). For things with real-world effect (place an order, send a message, charge) wait for confirmation and show pending; never show "done" before it is done.
- **Destructive actions confirm, with the real consequence.** Confirm only for serious or hard-to-reverse actions (delete, cancel an order, leave a group), not routine ones; confirming everything trains people to tap through. The confirmation names the thing and what will happen: "'아이스 라떼' 메뉴를 삭제할까요? 지우면 다시 볼 수 없어요", buttons labelled by outcome ("삭제", "취소"), the safe one is the default and the visually primary one, the destructive one uses `danger`. Do not use `Alert.alert` (it does nothing in the browser preview): use a modal or an inline confirm panel you write.
- **Undo covers exactly one action and says which.** If you offer undo, put a short message like "메뉴 1개를 삭제했어요 [되돌리기]" that stays long enough to be tapped (several seconds, and not at all while it has keyboard focus), and make sure undo really restores that one item, including its position and data. Do not offer undo for things you cannot reverse (a sent message, a charge, a notification already sent); use a confirm instead. Undo must not also undo earlier, unrelated edits.
- Success feedback names the result ("주문이 접수됐어요. 번호는 12번이에요") rather than a bare "완료".
- For a toast or banner, make sure it does not cover the thing the user just acted on.

### 10. Honest copy

The interface speaks for the creator, to their customers. Words that are false are worse than missing words.

- **Do not promise what the app cannot do.** No "알림이 갈 거예요" unless this app really sends notifications (it does not, unless the capability exists and is connected); no "실시간" for something that refreshes on open; no "환불돼요", "자동으로 취소돼요", "안전하게 보관돼요", "몇 분 안에" unless true. When unsure, describe what actually happens ("목록을 열 때마다 새로 불러와요"). Never show a placeholder as if it were real activity: sample data is labelled as a sample ("예시").
- **Numbers agree everywhere.** A count in a tab badge, a header and a list must come from the same source and the same definition. The cart total on the cart screen equals the amount on the confirm button equals the receipt. Totals are computed from the data, not typed in.
- **Use the app's own words.** A cafe app says 손님, 주문, 메뉴, 도장; a club app says 회원, 공지, 모임. Do not leak generic or another kind of app's words ("사용자", "데이터", "항목") and do not leave template words from examples.
- **Tone: 해요체** (polite, soft: "저장했어요", "다시 시도해 주세요"), consistently, not a mix of 합쇼체 ("합니다") and 반말. Short sentences. Buttons are verbs of the outcome ("저장", "주문하기"), not "확인" or "OK" when a better word exists. Fix particles by the final consonant of the word (은/는, 이/가, 을/를) with a small helper rather than writing "메뉴이". Avoid platform or developer jargon in user text ("DB", "서버 오류", "데이터베이스", "플랫폼", "토큰").
- Errors blame the situation, not the person, and say what to do next.

### 11. Accessibility basics

- Contrast: text 4.5:1 against its background (large text, 18 pt or 14 pt bold, 3:1; borders and icons that carry meaning 3:1). Light grey secondary text on white is the usual failure. Check the pairs from section 2.
- Every tappable thing that is only an icon has `accessibilityLabel` (Korean, what it does: "메뉴 삭제", not "삭제 아이콘"). Give interactive things `accessibilityRole` (`button`, `link`, `checkbox`, `switch`, `tab`) and state (`accessibilityState={{ checked, disabled, selected }}`). Inputs have a label that a screen reader reads, not only a placeholder.
- Decorative images are hidden from screen readers; meaningful images have a description.
- Reading order follows visual order; do not hide the only way to do something behind a gesture (swipe-to-delete needs a visible alternative).
- Respect reduced motion for any non-trivial animation; keep animation short and purposeful.

### 12. Images, logos, and empty media

The creator decides whether an image or logo exists; the sheet places the slot. An image slot never blocks the app:

- Every image has a fixed aspect ratio (`aspectRatio`) and a sized container, so layout does not jump when it loads, and a neutral placeholder (a `backgroundElement` block with a simple icon or the first letter of the item) when there is no image, while loading, and when it fails.
- Use `expo-image` with `contentFit="cover"` for photos; the logo uses `contain`. Photos are not stretched.
- If the creator has not supplied a logo, show the app name as text in the same slot; never ship a broken-image box or a stock placeholder pretending to be their brand.
- There are no image files you can invent. Do not reference image paths that do not exist; use icons from `@expo/vector-icons` and drawn shapes.
- Avatars: show initials when there is no photo.

### 13. When the sheet leaves something unspecified

You will meet gaps: no empty-state wording, no tab labels, no colour for "danger", no layout for a detail screen. Do not leave them blank and do not stop to ask; pick the conventional option from this briefing and **record it**. In your closing note, add a short list under the heading `Design defaults I chose`, one line each, in plain Korean the creator can read, without technical terms: what, and why it is the usual choice, e.g.

- 목록이 비었을 때: "아직 주문이 없어요" 문구와 '메뉴 보기' 버튼 (처음 쓰는 사람이 막히지 않게)
- 아래 탭 3개: 메뉴 · 장바구니 · 내 정보 (카페 앱에서 흔한 구성)
- 삭제 확인 창: 지우면 되돌릴 수 없다고 알림 (실수 방지)

Only list choices the creator might care about. Do not list every padding value. If you chose something that changes what the app does (not just how it looks), say so clearly.

### 14. Before you finish: read your own code against this list

Check by reading the code you wrote. Fix what fails; do not report passes.

1. No hex, `rgb()`, or named-colour literal anywhere outside the theme file; all colours come from the theme or `useTheme()`.
2. Every padding, margin and gap is from `Spacing` (or a clearly named constant), and radii from `Radius` or one named constant.
3. Both `light` and `dark` are defined for every colour used; no screen assumes a white page.
4. Every `Pressable`/touchable has at least 44x44 effective size (including icon buttons, checkboxes, close buttons) and a pressed style.
5. Every icon-only control has an `accessibilityLabel`; interactive elements have `accessibilityRole`.
6. Every list or data screen handles loading, empty (with a sentence and, where natural, an action), error (with retry) and long content.
7. Lists that can grow use `FlatList` with a stable `keyExtractor`, not `.map` in a `ScrollView`.
8. Every screen with a text input handles the keyboard (submit visible), uses the right `keyboardType`, and a failed submit keeps the typed values.
9. Every form field has a visible label and inline, Korean error text; a disabled submit explains itself.
10. Every destructive action has a confirmation that names the item and the consequence, with outcome-named buttons; no `Alert.alert`.
11. Any undo is scoped to exactly one action and only offered where the action can really be reversed.
12. No text is in a fixed-height box; single-line labels use `numberOfLines`; text beside an icon or price can shrink.
13. All user-visible strings are Korean, 해요체, in the app's own words, with no developer jargon, and no sentence promises something the app does not do.
14. Totals and counts are computed from data and shown identically wherever they appear; sample data is labelled as a sample.
15. Every image has an aspect ratio, a placeholder for missing and failed, and a missing logo falls back to the app name; the closing note lists the `Design defaults I chose`.

### 15. Worked examples (template style)

**Example 1. Hard-coded colours to tokens.**

Before:
```tsx
<View style={{ backgroundColor: '#FFFFFF', padding: 15, borderRadius: 10, borderColor: '#E3E3E8', borderWidth: 1 }}>
  <Text style={{ color: '#222', fontSize: 15 }}>{item.name}</Text>
  <Text style={{ color: '#999', fontSize: 12 }}>{item.note}</Text>
</View>
```
In dark mode this is a white card with near-invisible text, and `#999` on white is about 2.8:1 (computed from the standard formula, not measured in the app; it fails 4.5:1).

After:
```tsx
const theme = useTheme();
<ThemedView type="backgroundElement" style={styles.card}>
  <ThemedText type="default" numberOfLines={2}>{item.name}</ThemedText>
  <ThemedText type="small" themeColor="textSecondary">{item.note}</ThemedText>
</ThemedView>

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.md /* [PROPOSED] */, gap: Spacing.one },
});
```

**Example 2. A list without states to a list with states.**

Before:
```tsx
const [items, setItems] = useState<Order[]>([]);
useEffect(() => { listOrders().then(setItems); }, []);
return <ScrollView>{items.map((o) => <OrderRow key={o.id} order={o} />)}</ScrollView>;
```
Blank while loading, blank when empty, unhandled rejection when it fails, and `.map` renders everything at once.

After:
```tsx
const [items, setItems] = useState<Order[] | null>(null);   // null = loading
const [failed, setFailed] = useState(false);
const load = useCallback(() => {
  setFailed(false);
  listOrders().then(setItems).catch(() => setFailed(true));
}, []);
useEffect(load, [load]);

if (failed && items === null)
  return <Notice title="불러오지 못했어요" body="인터넷 연결을 확인하고 다시 시도해 주세요." action="다시 불러오기" onAction={load} />;
if (items === null) return <ActivityIndicator accessibilityLabel="주문을 불러오는 중" />;
return (
  <FlatList
    data={items}
    keyExtractor={(o) => o.id}
    renderItem={({ item }) => <OrderRow order={item} />}
    ListEmptyComponent={<Notice title="아직 주문이 없어요" body="손님이 주문하면 여기에 나타나요." />}
    refreshing={false}
    onRefresh={load}
  />
);
```
`Notice` is a small local component (title, body, optional button with a 44-point minimum height); write it once in `src/components/` and reuse it. **[부품 키트가 생기면]** this becomes the kit's empty and error parts.

**Example 3. A destructive action without confirm to one with a truthful confirm.**

Before:
```tsx
<Pressable onPress={() => deleteMenuItem(item.id)}><Text>삭제</Text></Pressable>
```
No confirm, tiny target, no label, and the owner finds out only when the item is gone.

After:
```tsx
const [confirming, setConfirming] = useState(false);
...
<Pressable
  onPress={() => setConfirming(true)}
  accessibilityRole="button"
  accessibilityLabel={`${item.name} 삭제`}
  style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}   // minHeight: 44
>
  <ThemedText type="small" themeColor="textSecondary">삭제</ThemedText>
</Pressable>

<Modal visible={confirming} transparent animationType="fade" onRequestClose={() => setConfirming(false)}>
  <View style={styles.scrim /* theme.overlay [PROPOSED] */}>
    <ThemedView style={styles.dialog}>
      <ThemedText type="subtitle">'{item.name}'을(를) 삭제할까요?</ThemedText>
      <ThemedText>메뉴에서 사라지고 다시 볼 수 없어요. 이미 받은 주문 기록은 그대로 남아요.</ThemedText>
      <Button label="취소" onPress={() => setConfirming(false)} />          {/* safe choice is the primary one */}
      <Button label="삭제" tone="danger" onPress={async () => { await deleteMenuItem(item.id); setConfirming(false); }} />
    </ThemedView>
  </View>
</Modal>
```
The consequence sentence must be true for this app (here: it assumes order history is kept; if it is not, say so or drop the sentence). Fix the particle with a helper rather than the "을(를)" shorthand in real code. `Button` is a local component, not a React Native built-in.

---

# Part C. 프롬프트로 안 되는 것: 정적 검사 제안 (제안일 뿐, 만들지 않음)

생성된 소스를 만든 뒤 기계가 읽어 확인하는 검사 후보입니다. "거의 확실히 틀린 것"만 막고 나머지는 경고로 모으는 쪽을 권합니다. 난이도는 추정이며 만들어 보지 않았습니다.

| 규칙 | 검사 방법 초안 | 한계 |
|---|---|---|
| 테마 밖의 색 코드 | `src/constants/theme.*`(또는 AI가 만든 테마 파일)을 제외한 `.ts/.tsx`에서 `#[0-9a-fA-F]{3,8}\b`, `rgba?\(`, `hsla?\(` 정규식 | 문자열 안의 SVG 색, `transparent`는 허용 목록으로 처리. 색 이름("red")은 별도 목록 |
| 아이콘만 있는 누를 것에 라벨 없음 | TypeScript AST로 `Pressable`/`TouchableOpacity`/`Button` 요소를 찾고 자식에 `Text`가 없는데 `accessibilityLabel`도 없으면 경고 | 래퍼 부품 안에서 라벨을 받으면 오탐 |
| 44 미만 터치 | 같은 AST에서 `style`의 `width/height < 44`와 `minHeight` 부재, `hitSlop` 없음 | 숫자 리터럴로 쓴 것만 잡힘. 계산된 크기·부모 크기는 못 봄. 실제 크기는 렌더 검사(웹 미리보기의 DOM 크기 측정)로 보완 가능. 이미 만들기 때 브라우저로 열어 보는 단계가 있어(`lib/build-validate.js`) 거기에 얹을 수 있음 **[추]** |
| 목록에 빈 상태 없음 | `FlatList`에 `ListEmptyComponent` 없음, 또는 `.map` 결과가 길이 0일 때의 분기가 없음 | 빈 상태를 다른 곳에서 처리하면 오탐 |
| 오류·로딩 처리 없음 | 데이터를 부르는 호출(`await`, `.then`)이 있는 화면 파일에 `catch`/`error` 상태와 로딩 상태 변수가 없음 | 휴리스틱. 데이터 층으로 분리되면 흐려짐 |
| 확인 없는 삭제 | `delete`·`remove`·`삭제` 이름의 핸들러가 `onPress`에 직접 연결되고 `Modal`/확인 상태를 거치지 않음 | 이름 관례에 의존 |
| `Alert.alert` 사용 | 단순 텍스트 검색 (이미 프롬프트에 있는 규칙이지만 검사가 더 확실함) | 거의 없음 |
| 글자 상자 고정 높이 | `Text`의 `style`에 `height:` 숫자 | 부모 쪽 고정 높이는 못 봄 |
| 대비 | 테마 파일의 색 쌍을 읽어 계산(`text/background`, `textSecondary/background`, `onPrimary/primary` …)해 4.5 미만이면 실패 | 쌍의 목록은 약속(토큰 이름)에 의존. 이미지 위 글자는 못 봄 |
| 라이트·다크 한쪽만 정의 | 테마 파일에서 `light`와 `dark`의 키 집합 비교 | 쉬움 |
| 탭 3~5개 | 탭 레이아웃 파일의 `Tabs.Screen` 개수 | 쉬움 |
| 번호·문구 | 한국어 문장의 합쇼체("합니다", "습니다") 탐지, 금지 낱말("DB", "서버 오류", "플랫폼") 탐지 | 단순 문자열이라 오탐이 있음. 약속 문구("실시간", "알림이 가요")는 기능 연결 여부와 대조해야 해서 어려움 |
| 화면 간 숫자 일치 | 정적으로는 거의 불가 | 렌더 검사로 같은 데이터에서 두 화면의 수를 비교하는 시나리오 테스트가 필요 |
| 목록 성능 | 길어질 수 있는 목록의 `ScrollView` 안 `.map` | 길이를 알 수 없어 휴리스틱 |

권장 순서: (1) 색 코드·`Alert.alert`·라이트/다크 키·탭 개수처럼 오탐이 거의 없는 것을 막는 검사로, (2) 라벨·빈 상태·삭제 확인·44 크기는 경고로 모아 빈도를 보고, (3) 대비 계산과 화면 간 숫자 일치는 미리보기 렌더 테스트로. 검사 결과를 AI에게 되돌려 한 번 고치게 하는 방식은 이미 있는 자동 수리 흐름(`lib/auto-repair.js`)에 붙일 수 있어 보이나 **[추]** 읽어서 확인하지는 않았습니다.
