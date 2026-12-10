# Judge A/B: memo app (A) and 가계부 (B), son / gem / opu

> **기록 문서 (2026-12-11 표시)** — 2026-12-02 시험의 판정 기록이다.

Method: I read every file under `src/` and `supabase/schema.sql` in all six projects. I did not run anything. All six `package.json` dependency lists are identical to cmp-b-son's, and every bare import in all six apps (`@expo/vector-icons`, `@react-native-async-storage/async-storage`, `@supabase/supabase-js`, `expo-router`, `expo-status-bar`, `react`, `react-native`, `react-native-safe-area-context`, `react-native-url-polyfill/auto`) is in that list. **No app imports a missing package.**
Paths below are relative to `/Users/junhyeokle/Desktop/app-builder-generated-projects/<app>/`.

Verdicts: WORKS / PARTIAL / FAKE / MISSING.

---

## Request A: memo app (no login, on-device only, title + body, create/edit/delete, title search)

| Feature | son (cmp-a-son) | gem (cmp-a-gem) | opu (cmp-a-opu) |
|---|---|---|---|
| Local persistence (AsyncStorage) | WORKS: `src/lib/notes.ts:1,10-24` read/write the JSON array under key `local-notes-v1` | WORKS: `src/lib/storage.ts:6-29`. Errors are swallowed (see defects) | WORKS: `src/lib/notesStorage.ts:17-27`, committed via `src/context/NotesContext.tsx:30-34` (persists first, then sets state) |
| No login / no backend | WORKS: schema.sql is empty (0 lines), no supabase import | WORKS: same | WORKS: same |
| Separate title and body | WORKS: `src/app/editor.tsx:125-150` | WORKS: `src/app/note/[id].tsx:76-98` | WORKS: `src/app/note/[id].tsx:152-182` |
| Create | WORKS: FAB `index.tsx:123` → `editor.tsx:60-75` → `saveNote` `notes.ts:57-65` | WORKS: FAB `index.tsx:84` (`/note/new`) → `note/[id].tsx:31-46` | WORKS: FAB `index.tsx:33-35` → `note/[id].tsx:63-79` → `NotesContext.tsx:72-79` |
| Edit | WORKS: `index.tsx:85` passes id; `editor.tsx:30-53` loads it; `notes.ts:43-55` updates in place | WORKS: `note/[id].tsx:17-29` loads; `storage.ts:19-21` replaces | WORKS: `note/[id].tsx:43-49` initialises the form; `NotesContext.tsx:60-69` |
| Delete (with confirm) | WORKS: `editor.tsx:171-202` confirm → `onDelete` `:77-88` → `notes.ts:68-71` | WORKS: `note/[id].tsx:101-130` → `storage.ts:31-39` | WORKS: `note/[id].tsx:195-221` → `handleDelete` `:81-95` → `NotesContext.tsx:84-90` |
| Title search filters the list | WORKS: `index.tsx:47-51` (title only, case-insensitive, trimmed) | WORKS: `index.tsx:25-27` (title only) | WORKS: `index.tsx:27-31`, plus match highlighting `components/NoteCard.tsx:14-35` |
| List sorted by recent | WORKS: `notes.ts:28` | WORKS: `index.tsx:15` | WORKS: `notesStorage.ts:33-35`, `NotesContext.tsx:40,67` |
| Loading state | PARTIAL: the list renders nothing while loading (`index.tsx:99`); the editor has a loading view (`editor.tsx:92-99`) | MISSING: the "no notes yet" empty state flashes before the load finishes (`index.tsx:65-71`); the editor has no loading state | WORKS: `index.tsx:42-49`, `note/[id].tsx:108-116` |
| Empty state | WORKS: `index.tsx:98-114` (separate text for empty list and empty search) | WORKS: `index.tsx:65-71` | WORKS: `index.tsx:61-78` |
| Error state | WORKS: `index.tsx:35-39,75`; `editor.tsx:71-74,84-87` | MISSING: storage errors only go to `console.error` (`storage.ts:11,27,37`) and the UI always treats the operation as successful | WORKS: `index.tsx:50-60` with a retry button; `note/[id].tsx:75-78,89-94` |
| Note not found | WORKS: `editor.tsx:101-111` | MISSING: shows a blank editor (`note/[id].tsx:22-25`) | WORKS: `note/[id].tsx:118-130` |
| Runtime crash risk | none found | none. `SafeAreaView` from react-native (`index.tsx:2`) is deprecated in RN 0.86.3 (`node_modules/react-native/index.js:96-107`), so it logs a warning but does not crash | none found |
| Unrequested extras | none | none | character counter (`note/[id].tsx:184`), search-match highlighting, relative dates. All harmless |

### A defects

**cmp-a-son**
- [LOW] `src/app/index.tsx:98-99`: while loading, the list renders `null`, so the user sees a blank screen with no spinner.
- [LOW] `src/app/editor.tsx`: leaving the screen with unsaved edits discards them without warning. There is no dirty-state guard.
- [LOW] `src/lib/notes.ts:17-19`: corrupt JSON is read as `[]`, and the next `writeAll` then overwrites all stored notes. Unlikely, but it is silent data loss. Fix: keep the raw backup or stop writing on a parse failure.

**cmp-a-gem**
- [MEDIUM] `src/lib/storage.ts:26-28,36-38`: `saveNote` and `deleteNote` catch and swallow errors. `note/[id].tsx:44-45,50-51` then calls `router.back()` as if the operation succeeded, so the user believes a note was saved when it was not. Fix: rethrow the error and show it in the editor.
- [MEDIUM] `src/lib/storage.ts:10-13` together with `:18,25`: a parse or read failure returns `[]`, and the next save then overwrites the whole store with one note. Silent data loss.
- [LOW] `src/app/index.tsx:65`: no loading flag, so "아직 작성된 노트가 없습니다" flashes on every focus before the data arrives.
- [LOW] `src/app/note/[id].tsx:22-25`: a missing note opens as a blank "edit" form; saving it then recreates the note under the old id.
- [LOW] `src/app/note/[id].tsx:48-52`: delete has no busy guard, so a double tap fires twice. Harmless but sloppy.
- [LOW] `src/app/index.tsx:2`: uses the deprecated RN `SafeAreaView`. It is a no-op on Android and logs a deprecation warning.
- [LOW] UI copy says "노트", but the user asked for a "메모" app (`_layout.tsx:16`).

**cmp-a-opu**
- [LOW] `src/context/NotesContext.tsx:36-48,57,78`: if the initial load fails (corrupt JSON), `notesRef` stays `[]` and the first save overwrites storage. The same class of issue exists in son and gem.
- [LOW] `src/app/note/[id].tsx:51-53`: `dirty` is computed but only used to mute the save button. Back navigation does not warn about unsaved edits.
- [LOW] UI copy says "노트", not "메모" (`_layout.tsx:23`).

---

## Request B: 가계부 (login, income/expense with category, monthly per-category and income/expense stats, monthly budget per category with usage, search by memo or amount, cross-device sync, over-budget warning on launch)

Table and column names checked against schema.sql:
- **son**: code uses `cmp_b_son__transactions` and `cmp_b_son__budgets` (`src/lib/data.tsx:28-29`). Columns `amount, type, category, memo, date, created_at, user_id, limit_amount, month_year` exist (`schema.sql:1-26`). The upsert `onConflict 'user_id,category,month_year'` (`data.tsx:94`) matches the unique constraint (`schema.sql:25`). **Match.**
- **gem**: `cmp_b_gem__transactions` and `cmp_b_gem__budgets` are used in `(tabs)/index.tsx:39,49`, `search.tsx:31`, `stats.tsx:26`, `add-transaction.tsx:31`, `manage-budgets.tsx:29,62,70,76`. Columns exist (`schema.sql:1-25`). **Match.**
- **opu**: `cmp_b_opu__transactions` and `cmp_b_opu__budgets` (`src/lib/api.ts:5-6`). Columns exist (`schema.sql:1-29`). The upsert onConflict (`api.ts:105`) matches the unique constraint (`schema.sql:28`). **Match.**

RLS: all three enable RLS on both tables and define owner-only select/insert/update/delete policies on `auth.uid() = user_id`:
- son: `schema.sql:11-15,27-31`
- gem: `schema.sql:11-15,26-30`. The update policies have no `with check`. Postgres then reuses USING as the check, so this is still owner-only.
- opu: `schema.sql:12-17,31-36`

| Feature | son (cmp-b-son) | gem (cmp-b-gem) | opu (cmp-b-opu) |
|---|---|---|---|
| Sign-up | WORKS: `(auth)/signup.tsx:17-51` (min-length and confirm-password checks, email-confirmation notice, Korean errors) | PARTIAL: `(auth)/signup.tsx:13-29` works, but there is no password confirmation or length check, and the raw English `error.message` is shown to the user (`:24`) | WORKS: `(auth)/signup.tsx:22-63` (email regex, length, confirm, "already registered" detection via `identities.length === 0` at `:51`, mail-sent screen) |
| Login | WORKS: `(auth)/login.tsx:16-39` with Korean error mapping | WORKS: `(auth)/login.tsx:12-22`. Generic error only, and the call has no try/catch, so a network throw leaves `loading` stuck at true | WORKS: `(auth)/login.tsx:18-36`, `lib/authErrors.ts:1-11` |
| Auth gate and session persistence | WORKS: `_layout.tsx:8-22` (segment gate), AsyncStorage session `lib/supabase.ts:8` | WORKS: `_layout.tsx:11-21`. `AuthContext.tsx:19-23` has no `.catch`, so a rejected `getSession` would leave the spinner forever | WORKS: `(app)/_layout.tsx:9-10`, `(auth)/_layout.tsx:9`, `lib/auth.tsx:16-40` |
| Logout | WORKS: `(tabs)/settings.tsx:37-47` confirm → `lib/auth.tsx:34-36`; the gate redirects | WORKS: `(tabs)/settings.tsx:12-15` (no confirmation) | WORKS: `(tabs)/settings.tsx:20-33,83-99` confirm plus error handling |
| Add income/expense | WORKS: `add.tsx:33-53` → `data.tsx:68-74` (validates amount > 0 and date) | WORKS: `add-transaction.tsx:18-46`. Weak validation: negative amounts and malformed dates pass the client (`:23`), and the schema has no `amount > 0` check (`schema.sql:4`) | WORKS: `components/TransactionForm.tsx:60-98` → `api.ts:75-78` (strict validation that matches the schema CHECKs) |
| Category **selection** (식비, 교통, 쇼핑 …) | WORKS: chips from fixed lists `lib/format.ts:1-2`, `add.tsx:88-92` | **PARTIAL: free-text input, no selection** (`add-transaction.tsx:77-83`). Typos such as "식비 " split totals and break budget matching | WORKS: chips `lib/categories.ts:7-21`, `TransactionForm.tsx:143-157` |
| Edit transaction | WORKS: rows open `/add?id=` (`(tabs)/transactions.tsx:66`, `(tabs)/index.tsx:117`) → `add.tsx:46` → `data.tsx:76-81` | **MISSING**: no update call exists anywhere, and list rows are not pressable (`(tabs)/index.tsx:131`, `search.tsx:51`) | WORKS: `transaction/[id].tsx:18-63` → `api.ts:80-83` |
| Delete transaction | WORKS: `add.tsx:55-65,105-119` (confirm) → `data.tsx:83-88` | **MISSING**: no delete call exists for transactions | WORKS: `TransactionForm.tsx:100-111,198-227` → `api.ts:85-88` |
| Transaction list | WORKS: `(tabs)/transactions.tsx` (all rows, income/expense filter) | PARTIAL: only the current month's latest 5 on the dashboard (`(tabs)/index.tsx:130`). There is no full list; search returns everything only after the user runs a query | WORKS: `(tabs)/transactions.tsx` grouped by date, limited to the latest 1000 (`api.ts:64`) |
| Monthly per-category totals | WORKS: `(tabs)/stats.tsx:14-24` computed from real rows, with a month switcher `:37` | PARTIAL: current month only, expense only, no month navigation (`(tabs)/stats.tsx:18,28-30`). **Fails with an error in 30-day months and February** (see defects) | WORKS: `(tabs)/stats.tsx:47-62` from `fetchMonthTransactions` (`api.ts:34-45`, correct half-open range `format.ts:46-48`), with a month selector |
| Monthly income/expense statistics | WORKS: current-month income, expense and balance on the dashboard (`(tabs)/index.tsx:15-27,46-59`); any month's income or expense totals on stats via toggle (`stats.tsx:38-46`) | PARTIAL: current-month income, expense and balance only (`(tabs)/index.tsx:68-70`). Same date-range bug | WORKS: dashboard `(tabs)/index.tsx:55-63`; stats total per mode for any month (`stats.tsx:102-113`) |
| Budget per category per month (stored) | WORKS: `budgets.tsx:36-51` → upsert/delete `data.tsx:90-103`; table keyed by month (`schema.sql:18-26`); "copy last month" `budgets.tsx:26-34` | PARTIAL: `manage-budgets.tsx:48-93` saves (select→update/insert), but only for the **current** month, the category is free text, and a budget cannot be deleted | WORKS: `(tabs)/budgets.tsx:97-133` → `api.ts:100-108`; delete `:156-170`; copy previous month `api.ts:115-130`; any month |
| Budget usage shown ("얼마나 썼는지") | WORKS: progress bars spent/limit on the dashboard (`(tabs)/index.tsx:78-104`); per-category budget note on stats (`stats.tsx:68-72`) | **PARTIAL**: usage appears only for categories already over budget (`(tabs)/index.tsx:79-82,111-122`). The budget screen lists limits with no spending (`manage-budgets.tsx:95-100`) | WORKS: `components/BudgetBar.tsx` on the dashboard (`(tabs)/index.tsx:153-159`) and the budgets tab (`budgets.tsx:258-261`), plus a totals card (`:189-206`) and stats notes (`stats.tsx:146-152`) |
| Over-budget warning on launch | WORKS: red banners on the home tab, which is the first screen after login (`(tabs)/index.tsx:30,61-68`), plus 80% warnings `:31,69-76`. Shown inline, not as a modal | PARTIAL: banner on the dashboard (`(tabs)/index.tsx:79-82,111-122`), but it errors out in 30-day months and February, so the warning never appears then | WORKS: `(tabs)/index.tsx:75-78,112-140` (exceeded plus near-limit), reloaded on focus `:44-48` |
| Search by memo | WORKS: client-side substring match `(tabs)/transactions.tsx:17-28` | WORKS: server-side `ilike` (`search.tsx:33-35`) | WORKS: `(tabs)/transactions.tsx:44-54` |
| Search by amount | WORKS: exact match after stripping `,`/`원` (`transactions.tsx:19-20,25`) | WORKS, with gaps: a separate field does `eq('amount', Number(...))` (`search.tsx:36-38`), and the two fields are ANDed. Non-numeric input gives `NaN` and an error | WORKS: `parseAmountInput` plus tolerance match (`transactions.tsx:46,51`) |
| Cross-device sync | WORKS: all data comes from Supabase with RLS, nothing is local-only (`data.tsx:39-62`) | WORKS: Supabase on every screen focus | WORKS: Supabase reload on focus on every tab |
| Loading / empty / error states | PARTIAL: error banners exist (`data.tsx:51-60`, `ErrorText`) and the empty texts are there. There is no first-load spinner (`loading` starts false, `data.tsx:36`), so the empty text flashes | PARTIAL: spinners and errors are present per screen, but signup and add have no try/catch around network throws (`signup.tsx:21`, `login.tsx:19`) | WORKS: `LoadingView`, `Message`, `EmptyState` on every screen; pull-to-refresh everywhere |
| Runtime crash risk | none found. Routes `/add`, `/budgets`, `/transactions`, `/login`, `/signup` all exist | none from imports or routes. Functional failure from the date bug | none found. Routes `/transaction/new`, `/transaction/[id]`, `/budgets`, `/transactions`, `/login`, `/signup` all exist |
| Unrequested extras | 80% near-limit warnings, "copy last month" budgets, income/expense filter (all reasonable) | none | near-limit warnings, copy-previous-month, budget summary card, account info card, app branding "머니노트" (`login.tsx:46`), version row. All reasonable; the branding name was not requested |

### B defects

**cmp-b-son**
- [MEDIUM] `src/app/add.tsx:15-21,71-73,46`: the form state is initialised once from `existing`. If the id is not found (for example, data not loaded yet or the row was deleted), it shows "내역을 찾을 수 없어요" but still renders the form, and Save **inserts a new row** because `existing` is undefined, so `addTransaction` runs. Fix: hide the form and button when `id && !existing`.
- [LOW] `src/lib/data.tsx:36`: `loading` starts as `false`, so before the first fetch the screens show "아직 기록이 없어요" rather than a spinner.
- [LOW] `src/lib/data.tsx:48`: loads all rows (limit 5000) into memory and does every monthly aggregation client-side. Users with more than 5000 rows silently get wrong older-month stats and search results.
- [LOW] `src/app/add.tsx:96`, date entry: free-text `YYYY-MM-DD` with only today/yesterday chips. Validation exists (`format.ts:37-42`) but it is weak UX for non-developers.
- [LOW] `src/app/budgets.tsx:16-24`: inputs are reset from `budgets` on every refresh, so a background refresh while the user is typing would wipe their input.
- [LOW] Budgets are per `month_year`, so a new month has no budgets (and no launch warning) until the user saves or copies them (`budgets.tsx:26-34`). This is the same design in all three apps; son and opu mitigate it with "copy last month".

**cmp-b-gem**
- [HIGH, high confidence] `src/app/(tabs)/index.tsx:41-42` and `src/app/(tabs)/stats.tsx:29-30`: `.lte('date', \`${currentMonth}-31\`)` against a Postgres `date` column. In April, June, September, November and February, `'YYYY-MM-31'` is not a valid date literal, so PostgREST returns a "date/time field value out of range" error. **The dashboard, stats and the launch over-budget warning all show "불러오는데 실패했습니다" in 5 of 12 months.** Fix: `.lt('date', firstDayOfNextMonth)`.
- [HIGH] Edit and delete of transactions are missing entirely: there is no `.update` or `.delete` on transactions anywhere in `src/`, and rows are not pressable (`(tabs)/index.tsx:131`, `search.tsx:51`). The user cannot fix a mistaken entry.
- [HIGH] `src/app/add-transaction.tsx:77-83` and `manage-budgets.tsx:109-114`: the category is a free-text field, but the user asked to choose from categories. Budget matching is an exact string compare (`(tabs)/index.tsx:75,80`), so "식비" and "식비 " never match.
- [MEDIUM] `src/app/(tabs)/index.tsx:31`, `stats.tsx:18`, `manage-budgets.tsx:22`, `add-transaction.tsx:14`: `new Date().toISOString()` is UTC. In Korea (UTC+9) between 00:00 and 08:59, the default date is **yesterday**, and on the 1st of a month the "current month" is the previous month.
- [MEDIUM] `src/app/(tabs)/stats.tsx`: expense only, current month only, no month navigation, and no income breakdown. The request asked for monthly statistics, which implies browsable months.
- [MEDIUM] `src/app/manage-budgets.tsx`: current month only, cannot delete a budget, no spending shown. The `.single()` at `:66` errors when no row exists; that error is ignored, and the code falls through to insert, which works by accident.
- [MEDIUM] `src/app/add-transaction.tsx:23`: accepts negative and zero amounts and any date string. The schema has no `amount > 0` or memo-length check (`schema.sql:4,7`).
- [LOW] `src/app/(auth)/signup.tsx:24`: shows the raw English Supabase error. There is no password confirmation field.
- [LOW] `src/app/(auth)/login.tsx:19`, `signup.tsx:21`: no try/catch, so a network exception leaves the button stuck on "처리 중...".
- [LOW] `src/context/AuthContext.tsx:19-23`: no `.catch` on `getSession`.
- [LOW] `src/app/(tabs)/search.tsx:37`: `Number('abc')` gives NaN, which produces a query error.

**cmp-b-opu**
- [LOW] `src/lib/api.ts:64`: the transaction list and search cover only the latest 1000 rows, and the UI does not say so.
- [LOW] `src/app/(app)/(tabs)/stats.tsx:22-40` and `budgets.tsx:38-56`: fast month switching has no request cancellation, so a slow earlier response can overwrite the later month's data.
- [LOW] `src/components/TransactionForm.tsx:165-173`: the date is a text field with ±1-day buttons rather than a picker. It is validated (`format.ts:15-28`).
- [LOW] `src/app/(auth)/login.tsx:46`: invents the brand name "머니노트", which the user did not ask for.

---

## Ratings (1–5)

| App | Code quality | UI completeness | One-line reason |
|---|---|---|---|
| cmp-a-son | 4 | 4 | Clean, small, correct; error and not-found handling present; list lacks a loading indicator |
| cmp-a-gem | 3 | 3 | Feature-complete on the happy path, but storage errors are swallowed (a failed save looks successful) and there is no loading, error or not-found UI |
| cmp-a-opu | 5 | 5 | Context and storage separated, every state handled (loading, error+retry, empty, search-empty, not-found, busy), accessibility labels |
| cmp-b-son | 4 | 4 | Every requested feature works end to end with a compact shared data layer; minor edge bugs (ghost insert on a missing id, everything aggregated client-side) |
| cmp-b-gem | 2 | 2 | No edit or delete, free-text categories, current month only, and a date-range bug that breaks the dashboard, stats and launch warning in 5 months a year |
| cmp-b-opu | 5 | 5 | Every feature works with server-side month ranges, strict validation that matches the schema CHECKs, budgets for any month with copy/delete, all states handled |

## Ship recommendation

- **Request A: ship cmp-a-opu.** All requested features work, and it is the only one with complete loading, error-with-retry and not-found states. cmp-a-son is a close and acceptable second (functionally equivalent, thinner UI states). Do not ship cmp-a-gem: it reports a failed save as a success.
- **Request B: ship cmp-b-opu.** It is the only one with every requested feature at WORKS, plus correct month boundaries and schema-level validation. cmp-b-son is also shippable after fixing the `add.tsx` ghost-insert bug. cmp-b-gem is not shippable: edit and delete are missing, categories are not selectable, and its month query fails in 30-day months and February.
