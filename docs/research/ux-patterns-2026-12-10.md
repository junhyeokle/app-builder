# UX conventions by app genre: research for a kit and screen frames

> **현재 상태 (2026-12-11)** — 아래 조사 내용은 기록이라 고치지 않았다. 실제 UI 키트(`app-template/src/ui/`) 기준:
> - ✅ 반영: 부품 목록 (제안 30개보다 많은 55개), 목록의 불러오는 중·비었음·오류 상태 (규칙 1·2), 화면당 주 동작 하나와 44pt 누름 크기 (규칙 3·5), 지우기는 결과를 말하는 확인 창이나 되돌리기 (규칙 4)
> - ⬜ 남음: `OfflineBanner` 부품 없음
> - 바뀜: 규칙 9 (첫 화면 전에 로그인 없음) → 2026-12-11부터 로그인 방식은 만든 사람이 설계서에서 정함 ("로그인 없음" 포함)
> - 확인 안 됨: 규칙 8 (탭 3~5개), 나머지

Date read: 2026-12-10. Method note: the research tool returned search-result excerpts, not full pages. A page-fetch helper was run for ~10 guideline pages but its report never reached me, so full-page reads were NOT completed. Labels used below:
- [READ] = read in full by the fetch helper on 2026-12-10 (relayed via team lead).
- [SNIPPET] = stated in a search-result excerpt of the cited URL (page not opened in full; verify before quoting).
- [GK] = my general knowledge or inference; no source read this session. Treat as a hypothesis.
No commercial app is proposed as a template; genres only.

## 0. Cross-cutting facts (sourced)

| Fact | Status | Source |
|---|---|---|
| Material navigation bar: 3 to 5 destinations at one hierarchy level; becomes a rail on large screens | [SNIPPET] | https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-and-nav-patterns |
| Apple: controls at least 44x44 pt so a finger can tap accurately | [SNIPPET] | https://developer.apple.com/design/tips |
| Apple tab bar page lists icon sizes only; hit area for tab items not confirmed | [SNIPPET] | https://developer.apple.com/design/human-interface-guidelines/tab-bars |
| Material touch target 48x48 dp | [GK]; only an older iOS Material Components page was seen (48 pt) | https://chromium.googlesource.com/external/github.com/material-components/material-components-ios/+/v65.0.0/components/BottomNavigation/ |
| WCAG 2.2 SC 2.5.8 (AA): targets at least 24x24 CSS px, or a 24px circle on each undersized target touches no other target; exceptions inline/essential | [SNIPPET] | https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum |
| WCAG SC 2.5.5 (AAA): 44x44 px | [SNIPPET] | same |
| WCAG 1.4.3: normal text at least 4.5:1; large-scale text (18 pt, or 14 pt bold) at least 3:1; thresholds strict | [READ] | https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum |
| WCAG 1.4.11: UI components at least 3:1 against adjacent colours; inactive components exempt | [READ] | https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast |
| Empty states (Kaplan, 2021): communicate system status; provide learning cues; provide direct pathways to key tasks; do not default to totally empty states | [READ] | https://www.nngroup.com/articles/empty-state-interface-design/ |
| Skeleton screens suit full-page loads; progress bars suit processes; fast repeated flashing annoys | [SNIPPET] | https://www.nngroup.com/articles/skeleton-screens/ |
| Loading thresholds (indicator beyond ~1 s, spinner 2-10 s, percent-done beyond 10 s) | [SNIPPET] secondary, unverified | see NN/g progress-indicator pages |
| Confirmation dialogs (Nielsen, 2018, reviewed 2026-08-07): confirm only serious-consequence actions, not routine; state the consequence specifically; label options by outcome not Yes/No; no default Yes; for very dangerous actions require a nonstandard action such as typing a word; offer undo where possible | [READ] | https://www.nngroup.com/articles/confirmation-dialog/ |
| Button labels should be specific ("Pay 9,000") not generic "Confirm" | [SNIPPET] | https://www.smashingmagazine.com/2024/09/how-manage-dangerous-actions-user-interfaces |
| Guest checkout (Scott, 2023-01-17): 47% of sites that allow guest checkout do not make it prominent enough; 24% of US online shoppers abandoned a cart solely due to forced account creation (4,384 respondents, 2022, separate Baymard study the article cites) | [READ] |
| Other Baymard figures seen only in excerpts and conflicting with the above: ~19% forced-account abandonment, >60% of mobile shoppers had trouble finding guest option, 40% abandon over extra costs, 70.22% average abandonment. Do not quote the 19%; use 24% (2022) | [SNIPPET], unverified | https://baymard.com/learn/reduce-cart-abandonment , https://baymard.com/blog/make-guest-checkout-prominent |
| Baymard: a guest option at page bottom can be hidden by the mobile keyboard | [SNIPPET], not confirmed in the full read | https://baymard.com/blog/make-guest-checkout-prominent |
| Date input: let users type the date even when a picker is offered; calendar pickers suit dates within about a year | [SNIPPET] | https://www.nngroup.com/articles/date-input/ |
| Thumb reach: 49% one-handed, 36% cradled, ~10% two thumbs (2013 observation of ~1,300 people); easy zone is the lower part; later writing says grip changes by task | [SNIPPET] secondary | https://smashingmagazine.com/2016/09/the-thumb-zone-designing-for-mobile-users |
| Smart devices: status of every device visible on opening the app; offline/stale needs its own visual state | [SNIPPET] (NN/g) / secondary (second part) | https://www.nngroup.com/articles/smart-device-best-practices/ |
| Delaying registration: one cited study says +28% retention (unverified original); some products (social) need an account first | [SNIPPET] secondary | https://appcues.com/blog/gradual-engagement-mobile-app-first-screen |
| Streaks help but risk guilt on reset and crowding out intrinsic motivation; reminders can create dependency | [SNIPPET] mixed academic/blog | https://smashingmagazine.com/2026/02/designing-streak-system-ux-psychology/ |
| Dismiss a bottom sheet by swipe down, explicit close control, or back button | [SNIPPET] | https://material.io/components/sheets-bottom |

## 1. Per-genre findings

Everything in the per-genre tables below is [GK] unless it carries a number from section 0. The research tool did not surface genre-specific authoritative pages for most genres, so these are synthesised conventions, flagged for validation by usability testing.

### Ordering / small shop / cafe
1. Screens: Menu/Home (categories + items), Item detail (sheet or page), Cart/Order summary, Checkout/Confirm, Order status, Orders history. Nav: 3-4 bottom tabs (Menu, Cart or Orders, My) with stack drill-down. First screen: the menu itself, not a login.
2. Expected patterns: cart bar pinned at bottom with count and total; quantity stepper; option chips with price delta; search/category chips at top; order status timeline; reorder.
3. Flow: browse, add, review cart, choose pickup/delivery + time, pay/confirm, status. Loss points: forced sign-up (Baymard 24% figure, section 0), surprise costs at the end (Baymard), too many fields. Mitigations: guest or phone-only ordering, show total with fees in the cart bar from the start, one screen for review+confirm, button labelled with the amount.
4. Primary action at bottom (cart bar, full-width button). Targets: 44 pt iOS, 48 dp Android, never below 24 px WCAG AA.
5. Finished feel: empty cart (with link to menu), sold-out item state, loading skeleton for the menu, error with retry, offline notice that disables checkout, success screen with order number, sample menu on first run.
6. Korea: see section 2.

### Community board / club
1. Screens: Feed list, Post detail with comments, Write post, Notices, Members or profile. Nav: 3-5 bottom tabs (Home, Notices, Write, Members, My). First screen: latest posts.
2. Patterns: pull to refresh; infinite scroll or Load more; write button as FAB or center tab; comment input pinned above keyboard; like/save; report/hide; search in header; draft saved.
3. Flow: read, open, comment/post, see it appear. Loss points: login wall before reading, lost drafts, slow posting. Mitigation: read without account, optimistic posting with retry, auto-save draft.
4. Compose action in thumb zone (lower right or center tab). Text at least 16 px body.
5. Finished: empty feed with "write the first post", loading skeleton rows, post failed with retry, offline queue, deleted-post state, seed posts on first run.

### Booking / reservation / attendance
1. Screens: Service or slot list, Date/time picker, Details form, Confirmation, My bookings (list with cancel), optional attendance check-in. Nav: 2-4 tabs or single stack. First screen: choose what/when.
2. Patterns: calendar with unavailable days greyed; time chips instead of free text (NN/g: typed entry should still be possible, section 0); summary before confirm; cancel/reschedule with confirmation; reminders; check-in button large.
3. Flow: pick service, pick date, pick time, enter name/phone, review, confirm, receipt. Loss: date picker friction, account wall (Zocdoc-style deferral claim in section 0 is secondary), unclear cancellation policy. Mitigation: default to the next available slot, ask contact info last, show policy on review.
4. Confirm button pinned at bottom; time chips at least 44 pt.
5. Finished: no slots available state with alternative dates, past bookings, conflict error (slot taken) with nearest alternatives, success with add-to-calendar.

### Habit / record / diary tracker
1. Screens: Today (checklist or quick entry), History/calendar, Stats, Entry editor, Settings. Nav: 3 bottom tabs (Today, History, Stats). First screen: today with one-tap logging.
2. Patterns: one-tap check-in; streak or progress ring (use gently, see section 0); calendar heatmap; undo on check-off; local reminder opt-in after first success; draft autosave for diary text.
3. Flow: open, log in one tap, see progress. Loss: setup burden, guilt on missed days, notification fatigue. Mitigation: starter templates, forgiving streaks, ask for notifications after the first completed entry.
4. Log action large and low on screen.
5. Finished: first-run with 2-3 sample habits, empty history, no-data chart state.

### Household ledger / expenses
1. Screens: Month summary (total, by category), Transaction list by day, Add entry, Categories/budget, Stats. Nav: 3-4 tabs. First screen: this month's totals and recent entries.
2. Patterns: add button always reachable (FAB or center tab); numeric keypad first with amount focus; category chips; date defaults to today; swipe to delete with undo; month switcher; search/filter by category.
3. Flow: tap add, type amount, pick category, save (target at most 3 taps). Loss: too many required fields. Mitigation: only amount required, remember last category.
4. Amount field and Save within thumb reach; currency formatting with thousands separators.
5. Finished: empty month, zero-state chart, validation of amount inline, delete with undo.

### To-do / checklist
1. Screens: List(s), Task detail/edit, optional Done archive. Often single screen plus sheet. First screen: today's or main list.
2. Patterns: inline add at top or bottom; tap checkbox to complete with undo toast; swipe to delete; drag reorder; due date chips; empty state.
3. Flow: add, check off, see done. Loss: friction to add. Mitigation: keyboard opens on add, Enter adds next.
4. Checkbox hit area at least 44 pt even if the glyph is small (WCAG 2.5.8 spacing exception only helps where targets are spaced).
5. Finished: all-done state, empty list prompt.

### Simple catalogue / portfolio
1. Screens: Grid or list of items, Item detail with image carousel, Contact/inquiry, About. Nav: 2-4 tabs or stack. First screen: grid.
2. Patterns: category filter chips; image carousel with indicator; sticky contact button; share; lazy loaded images with placeholders.
3. Flow: browse, open, contact or save. Loss: slow images, no way to ask. Mitigation: contact button on every detail.
4. Contact CTA pinned at bottom.
5. Finished: image placeholder and failed-image state, no-results.

### IoT / status monitor
1. Screens: Overview of all devices with status, Device detail with controls and history, Alerts. Nav: 2-3 tabs. First screen: all statuses at a glance (NN/g, section 0).
2. Patterns: status chip with colour plus text/icon (not colour alone); last-updated time; offline/stale as distinct state; toggle with pending state until confirmed; notifications for thresholds.
3. Flow: open, check, act, see confirmation. Loss: uncertainty whether command worked. Mitigation: show pending then confirmed or failed.
4. Large toggle controls, 44 pt minimum.
5. Finished: no devices connected, connection lost, stale data timestamp, error with retry.

### Quiz / simple casual game shell
1. Screens: Home/menu (Play, Scores, Settings), Question/play screen, Result with score and replay, High scores, Settings (sound, vibration). Stack, no tabs. First screen: menu with one big Play.
2. Patterns: one primary Play button; progress indicator; immediate answer feedback; Pause/exit confirmation (data loss); replay button; sound toggle.
3. Flow: play, answer, result, replay. Loss: unclear rules, no quick restart. Mitigation: rules in one line, replay as primary on result.
4. Answer options large, spaced; primary at bottom.
5. Finished: first-run with sample questions, empty high scores, offline-capable.

## 2. Korean market conventions

Sourced:
- Korean phone-based identity verification (carrier SMS code, PASS app) and private certificates from Naver/Kakao/Toss are common; foreigners without a Korean number are often blocked; name mismatches are the main failure cause. [SNIPPET] https://seoulstart.com/guides/korean-identity-verification-guide , https://asiasociety.org/korea/mobile-phone-verification-can-i-get-your-number (third-party, not official; no KISA source found).
- Toss mini-app guidance: reconsider whether login or notification consent is needed before the first screen delivers value; tab bar not mandatory; do not force a single path with no way to decline. [SNIPPET] https://toss.im/apps-in-toss/blog/mini-app-login-notification-timing , https://developers-apps-in-toss.toss.im/landing-page/landing-page-en/design/consumer-ux-guide
- Toss UX writing uses the polite 해요체 consistently. [SNIPPET] https://toss.im/tossfeed/article/UXwriter-interview (via https://ditoday.com summary)

Not found in any source (general knowledge only, treat as hypotheses): Kakao/Naver/Apple social sign-in dominance and their order; heavy use of bottom sheets for options and confirmations; large rounded cards and generous whitespace; common tab labels (홈, 검색, 주문/예약, 내 정보 / 마이); won amounts with thousands separators and 원 suffix; phone-number as identifier for small-shop ordering and booking; name/phone/pickup-time forms rather than address-heavy ones; 해요체 as default tone for generated copy.

## 3A. Proposed minimal kit

Parts (30). Library = take from a mature library rather than build.

| # | Part | Purpose | Genres |
|---|---|---|---|
| 1 | Text (heading/body/caption) | Type scale, min 16 px body | all |
| 2 | Button (primary/secondary/text) | Actions, 44/48 min target | all |
| 3 | IconButton | Compact actions, 44/48 target | all |
| 4 | FAB / BottomCTA | One pinned primary action | order, board, ledger, todo, habit |
| 5 | TextField (inline validation) | Text/number/phone input | all |
| 6 | NumberField / Stepper | Quantity, amount | order, ledger |
| 7 | Checkbox / Switch | Boolean | todo, habit, IoT, settings |
| 8 | Chip / FilterChip row | Category, filter, time slot | order, booking, ledger, catalogue |
| 9 | SearchBar | Search entry | board, order, catalogue |
| 10 | ListRow | Standard row: leading, title, subtitle, trailing | all |
| 11 | Card | Grouped content | all |
| 12 | Image (with placeholder and error) | Photos | catalogue, order, board |
| 13 | Avatar | Person identity | board, club |
| 14 | Badge / StatusPill | Counts and state (icon + text) | order, IoT, booking |
| 15 | Divider / SectionHeader | Structure | all |
| 16 | TabBar (bottom, 3-5) | Top-level nav | most |
| 17 | AppBar (title, back, actions) | Stack nav | all |
| 18 | BottomSheet (library) | Options, confirm, pickers | order, booking, ledger |
| 19 | Dialog | Destructive confirm | all |
| 20 | Toast / Snackbar with Undo | Feedback + undo | todo, ledger, habit, board |
| 21 | Skeleton | Loading | all |
| 22 | EmptyState (one action) | Empty lists | all |
| 23 | ErrorState (retry) | Failures | all |
| 24 | OfflineBanner | Connectivity | all |
| 25 | Calendar / DatePicker (library) | Date choose | booking, habit, ledger |
| 26 | TimePicker or SlotChips | Time choose | booking |
| 27 | Chart (library: bar, line, ring) | Summaries | ledger, habit, IoT |
| 28 | StatTile / ProgressRing | Dashboard numbers | ledger, habit, IoT, game |
| 29 | Carousel / Pager (library) | Image swipe | catalogue |
| 30 | CartBar / SummaryBar | Count + total + CTA | order, booking |

Hard to build, take from a library: calendar, charts, bottom sheet, date/time picker, image carousel, drag-reorder list, gesture swipe actions.

Screen frames (8): 1 List (with search/filter, empty/loading/error); 2 Grid (photo); 3 Dashboard/summary (stat tiles + chart + recent list); 4 Form (single-column, inline validation, sticky save); 5 Detail (hero image, info, sticky CTA); 6 Calendar/Schedule (month + day list, slot picker); 7 Status board (devices/habits grid with state); 8 Menu/Result shell (game: Play, score, settings). Needs: order = 1,5,4,3(status); board = 1,5,4; booking = 6,4,1; habit = 3,6,1,4; ledger = 3,1,4; todo = 1,4; catalogue = 2,5; IoT = 7,5; game = 8.

## 3B. Ten rules a generator should always enforce

1. Every list and grid has an empty state with one action (checkable: component prop required). Source basis: NN/g empty states.
2. Every data screen has loading (skeleton), error (retry) and offline handling (checkable: state slots non-null). NN/g skeleton guidance.
3. One primary-styled button per screen (checkable: count of primary variants at most 1).
4. Destructive actions need Undo or a named confirmation dialog, never a generic "Confirm" (checkable: delete handlers wrapped). NN/g.
5. Touch targets at least 44x44 pt iOS / 48x48 dp Android, never below 24 px; spacing between adjacent targets (checkable from layout). Apple, WCAG 2.5.8.
6. Body text at least 16 and contrast at least 4.5:1 (3:1 large text and UI parts), verified per mood palette (checkable by computing ratios). WCAG 1.4.3/1.4.11 [GK].
7. Status never by colour alone: pair colour with icon or text (checkable: StatusPill requires label). WCAG 1.4.1 [GK].
8. Bottom tab bar has 3 to 5 destinations; more goes to a menu (checkable from nav config). Android layout/nav patterns.
9. No sign-in before the first useful screen; ask for account, notifications and permissions at the moment of need (checkable: first route not auth unless app declares accounts). Baymard, Toss guidance, secondary studies.
10. Forms: correct keyboard type per field, inline validation, label always visible, submit shows pending then success or error (checkable: field type to keyboard mapping). NN/g date-input guidance supports typed entry fallback.
Extra checkable items: first run seeded with sample content; amounts show the currency and separators; success states confirm what happened.

## Gaps to close next
Fetch attempts that FAILED, so these stay unverified (excerpt or general knowledge only): m3.material.io accessibility basics (404); Apple HIG tab bars and accessibility pages; M3 navigation bar and FAB guidelines (title only, no content). Unverified as a result: Material 3-5 destinations, 48 dp target, Apple 44x44 pt (Apple 44 pt and Android 3-5 are only from search excerpts of apple.com/design/tips and developer.android.com). No authoritative Korean-market usability source was found beyond Toss developer docs; consider Korean-language practitioner write-ups or a small local user test.
