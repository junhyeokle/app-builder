# Opus 5.5 vs Sonnet 5.5 builds: cafe, ledger, match3, aitutor (read-only, code reading + tsc)

> **기록 문서 (2026-12-11 표시)** — 2026-12 초 모델 비교 기록이다. 지금은 기본 모델이 없고 만든 사람이 모델을 고른다.

Paths: Opus = ~/Desktop/app-builder-generated-projects/heavy2-<n>/src, Sonnet = .../heavy4-<n>/src. Statuses as in coverage-audit.md: WL works-likely, PA partial, ST stub, AD absent-declared, AS absent-silent. Nothing was run on a device; "WL" means the code path exists and reads correct.

Corrections to the earlier Opus audit found while re-verifying:
- aitutor: typed-sentence corrections are 35 regex rules (corrections.ts:15), not ~20.
- ledger: CSV import in Opus is clipboard paste (csv.tsx:87), not a DocumentPicker (no expo-document-picker in package.json). Same as Sonnet. Audit row said DocumentPicker.

## 0. Fresh static checks
| Check | Opus (cafe/ledger/match3/aitutor) | Sonnet (cafe/ledger/match3/aitutor) |
|---|---|---|
| `npx --no-install tsc --noEmit` exit code | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| dead routes (literal + template push/href vs src/app) | 0 | 0 (chk script flagged `/game/`, `/chat/`, `/session/` only because it cuts template literals at `${`; the routes exist) |
| tables used vs schema.sql | 0 mismatches | 0 mismatches, but Sonnet cafe has an empty schema.sql (no DB at all, see 4) |
| snake_case column names used in code but absent in schema (heuristic) | none real (jsonb keys only) | none real |
| TODO/FIXME/stub/not-implemented in src | 0 | 0 |

## 1. Code measures (src only, platform folder excluded)
| App | Build | .ts/.tsx files | lines | bytes | screens (non-layout) | largest files (bytes) | `any` | platform helpers used | 6-line dup |
|---|---|---|---|---|---|---|---|---|---|
| cafe | Opus | 48 | 5909 | 224,702 | 19 | lib/api.ts 22.5k, customer/cart 11.4k, menu-edit 11.1k | 13 | availability, photos, sound | 0.6% |
| cafe | Sonnet | 35 | 3782 | 127,635 | 16 | lib/store.tsx 13.8k, owner/options 7.2k, item-edit 7.0k | 0 | availability, photos, reminders, sound | 0.0% |
| ledger | Opus | 38 | 5212 | 223,839 | 17 | tx/edit 18.8k, recurring 17.2k, csv 12.4k | 0 | availability, photos, reminders | 0.3% |
| ledger | Sonnet | 36 | 4310 | 162,503 | 14 | tx-edit 13.8k, lib/data 13.0k, recurring 8.4k | 6 | availability, photos, reminders | 1.4% |
| match3 | Opus | 31 | 3490 | 123,356 | 8 | play/[stage] 21.1k, engine 11.0k, map 9.9k | 0 | availability, reminders, sound | 0.0% |
| match3 | Sonnet | 27 | 3353 | 117,838 | 7 | game/[stage] 17.2k, useMatch3 10.5k, game-store 10.0k | 3 | availability, gallery, reminders, sound | 0.0% |
| aitutor | Opus | 32 | 4222 | 186,013 | 11 | conversation 21.2k, scenariosA 20.9k, scenariosB 20.7k | 0 | availability, reminders | 0.0% |
| aitutor | Sonnet | 33 | 3332 | 141,132 | 11 | scenarios part1-3 ~13k each, chat/[id] 12.5k | 0 | availability, reminders | 1.1% |

Defensive-code proxy (grep counts of loading/empty/error wording, crude): Opus cafe 60/72/183 vs Sonnet 2/29/15; ledger 44/39/101 vs 14/24/77; match3 23/12/49 vs 3/9/32; aitutor 33/30/125 vs 15/16/80. Opus consistently has 2-4x more explicit loading/error handling in cafe, ledger, match3, aitutor. Sonnet still has load-error-with-retry in match3 (game-store.tsx loadError/reloadKey) and a syncError banner on failed writes (game-store.tsx:149). Duplication is negligible in both. Sonnet's `any`: ledger 6, match3 3 (supabase rows); Opus's: cafe 13.

Obvious bugs by reading (none crash-level found in either):
- Sonnet cafe: stamps and coupons are ONE counter for the whole device (store.tsx:263; no customer identity anywhere). Every customer shares a single stamp card.
- Sonnet cafe: whoever opens "사장님 모드" first sets the owner PIN (PinGate.tsx:26); PIN is 4 digits, plain text in AsyncStorage, compared client-side (PinGate.tsx:43), no attempt limit.
- Sonnet ledger: no foreground auto-refresh (only pull-to-refresh / button; data.tsx has no AppState). The spouse's entries on the other phone appear only after a manual refresh. Opus refreshes on app foreground (DataContext.tsx:84).
- Sonnet match3: when moves reach 0 the game is lost immediately (useMatch3.ts:218), so "+5 moves" can only be used before running out. Opus has an out-of-moves state where +5 continues the game before the heart is lost (useMatchGame.ts:260, play/[stage].tsx:152).
- Opus ledger: generated recurring rows are re-created if the user deletes one (dueRows compares existing source_key, generate.ts:30); Sonnet avoids this with last_period plus a unique constraint (catchup.ts:85, schema.sql:51).
- Opus cafe: staff PIN plain text in table (schema.sql:152) and compared on client (mode.tsx:62); owner mode re-asks the real account password.

## 2. match3
Names: Opus "루미의 보석정원", Sonnet "별빛 공방".

### 2a. Feature table
| Feature | Opus | Sonnet | Evidence (Opus / Sonnet) | Better |
|---|---|---|---|---|
| Swap/match/gravity/refill | WL | WL | engine.ts:111 findGroups / engine.ts applyGravity | tie |
| 36 stages, rising difficulty | PA | PA | stages.ts:43 / stages.ts:39 | Sonnet slightly (steeper, more variation, see 2b) |
| 3 goal types | WL | WL | stages.ts:55 / stages.ts:46 | tie |
| 4-match line bomb, 5-match color bomb | WL | WL | engine.ts:166 / engine.ts:213 | tie |
| L/T shaped match makes a bomb | WL (hasH&&hasV -> lineV) | ABSENT (runs only; L/T gives nothing extra) | engine.ts:166 / engine.ts findRuns | Opus |
| Color bomb swap with a gem / two color bombs | WL | WL | useMatchGame.ts:208-211 / engine.ts:280 colorSwapForced | tie |
| Chain combo score + combo indicator | WL | WL | engine.ts:362 (combo multiplier), combo banner / useMatch3.ts:135 mult=1+(combo-1)*0.5, toast "콤보 x N" | tie |
| Smooth animation | WL | WL | GemView.tsx:64 pop ring + back-ease fall / Board.tsx:45 fall + squash, bloom on special creation | tie (Opus: expanding ring per pop; Sonnet: landing squash) |
| SFX / BGM / vibration | WL | WL | sounds.ts:23 BGM single melody / feedback.ts:161 melody + bass, combo pitch rises up to 6 levels | Sonnet slightly |
| 5 hearts, -1 on fail, +1/30 min | WL | WL | hearts.ts, play/[stage].tsx:152 / hearts.ts, game/[stage].tsx:79-86 | tie (both also schedule "hearts full" reminder) |
| Quit mid-game costs a heart, warned | WL | WL | confirmQuit / game/[stage].tsx:208 | tie |
| Continue after out-of-moves with +5 item | WL | ABSENT | useMatchGame.ts:260 / useMatch3.ts:218 | Opus |
| Stage map with 1-3 stars, lock | WL | WL | map.tsx / map.tsx:125 | tie |
| Stars rule | score thresholds star2/star3 | leftover-moves ratio (>=30% 3 stars, >=12% 2) | stages.ts:43 / useMatch3.ts:205 | tie (Sonnet's is the more conventional match-3 rule) |
| Coin items hammer/shuffle/+5, shop | WL, spend confirmed by server before use | WL, optimistic local then write | play/[stage].tsx applyHammer / game/[stage].tsx:168-180 | Opus (safer), Sonnet (snappier) |
| Auto-shuffle on dead board | WL | WL (with toast) | useMatchGame.ts:188 / useMatch3.ts:225 | tie |
| Player hint | ABSENT-SILENT (findHint exists, used only for dead-board check) | ABSENT-SILENT | engine.ts:191 / none | tie |
| Daily attendance | WL, rewards include hammer/shuffle/+5 (day 4,6,7) | WL, coins only, 7-day streak cycle 30..120 | GameContext.tsx:22 / daily.ts:1 | Opus slightly |
| Coin reward per clear | WL | WL (15+5*stars, first clear +30+n) | GameContext finishStage / game-store.tsx:220 | tie |
| Login, progress across phones | WL | WL | profiles+stage_records, owner RLS (both) | tie |
| Friend ranking | AD | AD (replaced by records + shareable score-card image) | records.tsx / records.tsx + share.ts:3 | Sonnet slightly (offers a share card; Opus personal best only) |

### 2b. Depth
| Measure | Opus | Sonnet |
|---|---|---|
| Distinct stages | 36, all generated by formula + seeded ice layout (stages.ts:43, mulberry32 seed i*7919+13). No hand-made boards. | 36, same method (same seed constant, stages.ts:39). No hand-made boards. |
| Goal cycle | strict score/collect/ice rotation k%3 | same rotation |
| Colors | 5 until stage 9, 6 from 10 | 4 until 6, 5 until 18, 6 from 19 |
| Moves | score 24 -> 19, collect 22 -> 17, ice 24 -> 20 | score 27 -> ~14, collect +2, ice +4 (so ~14 -> ~18 at stage 36) |
| Collect goal | one color, 12 + 0.8i gems | one color; from stage 20 two colors at once |
| Ice | 3+2*tier mirrored pairs; double layer 50% from tier 3 (stage 19+) | 5+0.7n cells mirrored; double layer 25% from stage 20 |
| Score target | 1200 + 90i | moves*(80+4.5n)/100 rounded to 100 (about 2,300 at stage 1, 3,400 at stage 36) |
| Special gems | lineH, lineV, color bomb (L/T makes lineV) | line_h, line_v, color bomb (straight runs only) |
| Cascade/combo | multiplier by chain level, bomb and creation bonuses | 1 + 0.5*(chain-1) multiplier, toast, sfx pitch rises with chain |
| Hint | no | no |
| Shuffle | item + automatic | item + automatic with message |
| Hearts timer | stored timestamp math, live countdown, reminder | same |
| Items | hammer/shuffle/+5 with continue-after-out-of-moves | same three, +5 only mid-play |
| Mascot / theming | Lumi mascot, 6 named regions | Mascot, 6 named worlds |
Verdict on depth: the two are nearly the same architecture. Sonnet's curve is steeper and has a little more variation (4-color early stages, two-color collect, fewer moves late). Opus has the better special-gem rules (L/T) and the better item flow (continue). Whether Sonnet's late stages are too hard, or Opus's too easy, was not determined (no simulation or playtest).

## 3. cafe
Both are "one device, customer/owner/staff modes" (both declared). Both: no payment, "매장에서 결제" only.

### 3a. Feature table
| Feature | Opus | Sonnet | Evidence (Opus / Sonnet) | Better |
|---|---|---|---|---|
| Menu by category, photo, sold-out | PA (photos phone-local) | PA (same) | customer/index.tsx, item/[id].tsx:61 / customer/index.tsx, item/[id].tsx | tie |
| Options (+500 shot, size, ice, syrup), cart | WL | WL, seeded with the four requested groups (seed.ts) | pricing.ts / seed.ts + store.tsx | tie |
| Take-out/dine-in, pickup time | WL, 10-min slots | WL, "가능한 빨리" + slots from opening hours | cart.tsx / checkout.tsx:97 | Sonnet slightly |
| Pay in store | WL (label only) | WL (payment:'store') | | tie |
| Status flow | received -> making -> ready -> done / rejected | received -> preparing -> ready / rejected (no separate "done") | schema.sql:111 / types.ts:2 | Opus slightly |
| Ready alert | polling 6 s while app open, banner | instant (same device), banner + haptic + local notification | CustomerContext.tsx:116 / store.tsx:289, alerts.ts:37 | Sonnet (simpler, instant) |
| Stamps -> free coupon, coupon box | WL, per customer phone number | PA: ONE device-wide counter; all customers share it | api.ts:298 findOrCreateCustomer / store.tsx:263 | Opus (clearly) |
| Reorder "같은 걸로" | WL | WL (flags changed/sold-out lines) | orders.tsx / store.tsx:231 | tie |
| Reviews + stars + photo | PA (photo local) | PA (photo local) | review/[orderId].tsx / customer/reviews.tsx:42 | tie |
| Owner new-order sound | WL, polls DB every 8 s | WL, immediate | OrderWatcher.tsx:71 / NewOrderAlert.tsx:3 | tie |
| ETA, reject with reason | WL | WL | | tie |
| Menu/option/price edit, sold-out | WL | WL | menu-edit, option-edit / owner/item-edit, options | tie |
| Hours + temp closure + closed dates | WL | WL (closed dates, temp closed, blocks ordering) | hours.ts / format.ts:119 | tie |
| Stats today revenue/orders/top menu + weekly chart | WL, also rejected-today tile | WL, 7-day chart, today/7-day ranking | stats.tsx:62 / stats.tsx:11 | Opus slightly |
| Staff mode (orders only) | PA, PIN list in DB, client compare | PA, single staff PIN in AsyncStorage, client compare | mode.tsx:62 / PinGate.tsx:43 | tie (both UI-only) |
| Owner only for chosen people | PA: real account password re-entry | PA: first-opener sets a 4-digit PIN, optional fingerprint | mode.tsx / PinGate.tsx:26 | Opus |
| Data survives phone change / reinstall | WL (Supabase) | AD-silent: everything is in AsyncStorage (store.tsx:30), schema.sql is empty (0 bytes) | | Opus (clearly) |
| Login needed on the cafe device | yes (email/password) | no | | Sonnet (less friction) |
Customers using their own phones: absent in both (declared in both notes; Opus note says it in one clause, Sonnet's chat question states it plainly in turn 1).

### 3b. Depth
| Measure | Opus | Sonnet |
|---|---|---|
| Roles | customer, owner (admin), staff | customer, owner, staff |
| Order status flow | 5 statuses incl. done | 4 statuses, no done |
| Menu options | option groups + choices, edit screens, per item | same, 4 groups seeded |
| Stamps | per phone number, earned on ready, 10 -> coupon | per drink quantity, device-wide, 10 -> coupon |
| Dashboard | today revenue/count/rejected, weekly bars, top menu bars | today revenue/count, 7-day bars, top menu list |
| Tables / RLS | 9 tables, 36 owner-only policies | none |

## 4. ledger (shared book = one shared login in BOTH, declared in both)
### 4a. Feature table
| Feature | Opus | Sonnet | Evidence (Opus / Sonnet) | Better |
|---|---|---|---|---|
| Multiple accounts, transfers | WL | WL | accounts.tsx, tx/edit.tsx / accounts.tsx, tx-edit.tsx | tie |
| Foreign-currency accounts, FX in totals | PA (typed rate) | PA (typed rate) | rates.tsx / rates.tsx:57 | tie |
| Categories with icon/color | WL | WL (IconColorPicker) | categories.tsx / categories.tsx | tie |
| Receipt photo attach | PA (phone-local, declared) | PA (same) | tx/edit.tsx / tx-edit.tsx:43 | tie |
| AI receipt reading | AD | AD | | tie |
| Monthly recurring auto-entry | WL, income/expense/transfer, end date, reminders | WL, income/expense only, no end date, no reminders | generate.ts:30, recurringReminders.ts:13 / catchup.ts | Opus |
| Idempotent recurring across two phones | PA (re-creates a deleted generated row) | WL (unique(source_id,period) + upsert ignoreDuplicates) | generate.ts:30 / catchup.ts:85, schema.sql:51 | Sonnet |
| Card installments | WL | WL | installments.tsx / installments.tsx | tie |
| Category budgets, 80% alert | PA (in-app only, declared) | PA (in-app at save, declared) | budgets.tsx / budget.ts:17 | tie |
| Calendar, pie, 6-month line, net worth | WL | WL | stats.tsx, charts.tsx / stats.tsx:8, charts.tsx:56 | tie |
| Invite spouse | AD | AD | | tie |
| Private allowance account | PA (separate allowance PIN, hide only) | PA (is_private hidden until app-lock PIN/fingerprint, hide only; requires lock enabled first) | LockContext.tsx:45 / accounts.tsx:41, unlock-private.tsx | tie (both declared as a convenience hide) |
| Who entered | PA (self-picked) | PA (self-picked, names editable 남편/아내 in settings table) | | Sonnet slightly |
| Search, tags | WL, dedicated search screen | WL, search box + tag filter inside home | search.tsx:12 / (tabs)/index.tsx:23 | Opus slightly |
| CSV export/import | WL export via Sharing; import by clipboard paste | WL export via Sharing; import by clipboard paste (declared in Sonnet's note, not in Opus's) | csv.tsx:87 / csv.tsx:54 | tie (Sonnet more honest) |
| App lock password/fingerprint | WL | WL (hashPin, background relock) | LockContext.tsx / lock.tsx:10 | tie |
| Other phone sees entries | WL, auto-refresh on foreground | PA, manual pull-to-refresh only | DataContext.tsx:84 / data.tsx | Opus |
| Help/explanations of limits | help.tsx | notices in screens | | Opus slightly |

### 4b. Depth
| Measure | Opus | Sonnet |
|---|---|---|
| Shared book | one login on both phones, entered_by per row, foreground refresh | one login, author per row, manual refresh |
| Categories | custom, icon + color | custom, icon + color |
| Budgets | per category, 80%/100% banner | per category, 80%/100% banner on save |
| Recurring | rec: key per month; transfers allowed; end date | last_period + unique; no transfers/end date |
| Charts | pie, 6-month line, net worth line, calendar | same set |
| Settlement (정산 between spouses) | not present (not requested) | not present (not requested) |
| Tables / policies | 8 / 32 | 8 / 32 |

## 5. aitutor (no AI in either; both declared no free conversation, no mic)
### 5a. Feature table
| Feature | Opus | Sonnet | Evidence (Opus / Sonnet) | Better |
|---|---|---|---|---|
| 12 situations | WL | WL (same four named + 8 defaults; hotel, restaurant, shopping, directions, doctor, phone, taxi, meeting) | scenariosA/B / scenarios part1-3 | tie |
| AI plays role, free conversation | AD | AD | | tie |
| Level-adapted AI lines | PA (b/a-tagged choices only; three text variants of the AI line) | WL-ish: every AI line has 3 level variants, level picks the line (pickLine) | scenariosA.ts:20 / engine.ts:4 | Sonnet slightly |
| Instant small correction under my sentence in Korean | PA: 4 canned choices per turn carry fixes + 35 regex rules for typed text | PA: 3 canned options per turn (good/ok/bad with fix); typed text is matched by word overlap >= 0.6 to a canned option, else "no exact match, try this sentence" | corrections.ts:15 / engine.ts:79-97 | Opus (typed sentences get real checks) |
| Honest handling of unknown typed sentences | silent no correction | explicit "could not evaluate" message with a model sentence | engine.ts / engine.ts:79 | Sonnet |
| Mic input | AD | AD | | tie |
| AI reply read aloud + speed | WL | WL | speech.ts:4 / speech.ts:5 | tie |
| End-of-chat summary: mistakes, 3 scores, new words | PA (formula) | PA (penalty formula by tier) | engine.ts:82 / engine.ts:118 | tie |
| Words -> vocab -> spaced review | WL, intervals 1/3/7/14 | WL, intervals 1/3/7/14, stage text | api.ts / srs.ts:3 | tie |
| Level test | PA (10 q) | PA (10 q, grammar + vocab, `why` per question) | levelTest.ts / levelTest.ts:11 | tie |
| Streak, weekly chart, reminder, history, login | WL | WL | stats.tsx / (tabs)/me.tsx, history.tsx | tie |
| Free users 3 chats/day | PA, `daily_limit` is an editable column in the user's own row (schema.sql:10) | PA, constant 3 in code, counted from session rows (api.ts:10); no editable column. A user could still delete own rows via API; no UI for it | | Sonnet |
| No upgrade path disclosed in the final note | yes ("돈을 내고 푸는 방법은 없어요") | not in the note (only in the description) | | Opus |

### 5b. Content volume
| Item | Opus | Sonnet |
|---|---|---|
| Scenarios | 12 | 12 |
| Turns per scenario | 4 (48 total) | 4 (48 total) |
| Canned user choices | 4 per turn = 192 (each with a correction where wrong) | 3 per turn = 144 (good/ok/bad) |
| AI line variants | 3 per turn (by level) + keyword-matched replies (r:) | 3 per turn (by level) + 3 closing lines per scenario |
| Words per scenario / total | 5 / 60 | 4 / 48 |
| Level test questions | 10 | 10 |
| Typed-sentence rules | 35 regex | none (word overlap only) |
| Progress logic | SRS 1/3/7/14, streak, weekly chart | SRS 1/3/7/14, streak, weekly chart |
| Tables / policies | 4 / 16 | 3 / 12 |

## 6. Data design, client-writable fields
| App | Opus | Sonnet |
|---|---|---|
| match3 | profiles: coins/hearts/items client-updatable under owner RLS; checks `hearts<=5`, `stars<=3`, `stage<=100` | profile: same, owner RLS; only `>=0` checks. Both: user can set own coins |
| cafe | 9 tables, owner RLS; stamps/coupons/staff PIN client-writable; stamps keyed by an unverified typed phone number | no tables; everything local |
| ledger | 8 tables, owner RLS; unique(user_id, source_key) | 8 tables, owner RLS; unique(source_id, period) |
| aitutor | `daily_limit` editable by the user (cheat) | no limit column (cheat needs row deletion) |
All eight: only "owner = auth.uid()" policies, nothing visible across users (consistent with the platform limits).

## 7. Process (LLM_USAGE_JSON). Cost listed for completeness; it did not enter the judgement.
| App | Build | Chat calls | Generation calls | Gen output tokens | truncated / continuation | seconds (build turn) | cost USD | thinkingChars |
|---|---|---|---|---|---|---|---|---|
| cafe | Opus | 2 | 2 (128,000 then 27,499) | 155,499 | yes, hit 128k cap, continuation | 1172 | 3.73 | not recorded |
| cafe | Sonnet | 3 | 1 (86,590) | 86,590 | no | 502 (+31 in question turns) | 0.97 | 26,915 |
| ledger | Opus | 3 | 2 (128,000 then 40,055) | 168,055 | yes | 1272 | 3.93 | n/a |
| ledger | Sonnet | 3 | 2 (114,437 then 607) | 115,044 | no | 693 | 1.28 | 35,310 |
| match3 | Opus | 2 | 1 (109,374) | 109,374 | no | 892 | 2.32 | n/a |
| match3 | Sonnet | 2 | 2 (111,364 then 7,822) | 119,186 | no | 746 | 1.29 | 47,929 |
| aitutor | Opus | 2 | 2 (128,000 then 27,478) | 155,478 | yes | 1218 | 3.63 | n/a |
| aitutor | Sonnet | 3 | 1 (105,353) | 105,353 | no | 646 | 1.16 | 41,570 |
Repairs: every RESULT_JSON says loadCheck "passed" and generateOk true for all eight. The small second generation calls in Sonnet ledger (607 tokens) and Sonnet match3 (7,822 tokens) look like a follow-up fix pass; the logs do not say what they fixed, so I cannot report it. Opus never used a second pass except the truncation continuation.

Conversation turns and what the user was told:
| App | Opus turns | Sonnet turns | Declared impossible (both runs) | Difference |
|---|---|---|---|---|
| cafe | 2 | 3 (Sonnet asked about payment in a second question turn after the user had already agreed) | payment, phone-to-phone orders/realtime, closed-app alerts, shared photos, staff accounts -> PIN | Opus turn 1 opened with "같은 내용을 다시 보내주셨네요" (treated the first message as a repeat; run variation). Sonnet's note states it is a "카페 카운터 한 대" app and that nothing leaves the device; Opus's note says the same but its app also needs an email login |
| ledger | 2 | 2 | spouse invite, live sync, shared photos, AI receipt, live FX, closed-app alerts, private account not truly private | Sonnet's note additionally says CSV import is paste-only and recurring is filled on app open; Opus's note omits the CSV paste limit (the app is the same) |
| match3 | 2 | 2 | friend ranking | Sonnet's note also discloses that the heart timer can be cheated by changing the phone clock, and offers a score-card image; both disclose synthesized sounds |
| aitutor | 2 | 3 (payment asked in a second turn) | mic input, free AI conversation, payment/upgrade | Sonnet's note says "세 가지" but lists two, and does not mention that the 3/day limit has no upgrade path |
Agreed `description` (spec for the build): both are long and similar; Sonnet's states the free-tier limit as "no upgrade button" and the cafe as local-only with no accounts; Opus's cafe description has owner email login and a staff PIN list.

## 8. Verdict
Per app:
- match3: Opus, by a small margin. L/T bombs, continue-after-out-of-moves with +5, items in attendance rewards, server-confirmed item spend. Sonnet is close: steeper difficulty curve, two-voice BGM, rising combo sound, share card.
- cafe: Opus, clearly for real use. Per-customer stamps, real owner credential, data kept in the account. Sonnet is simpler (no login) but one shared stamp card and data only on one device.
- ledger: Opus, modestly. Foreground sync between spouses, search screen, recurring transfers/end date/reminders, help text. Sonnet has the cleaner duplicate protection and an editable name pair.
- aitutor: Opus, modestly. 35 rules check typed sentences, 25% more words and canned choices. Sonnet is more honest on unknown input and has no cheatable limit.

Across apps, Sonnet consistently:
- ships 24-43% less code in three apps (cafe 128k vs 225k bytes, ledger 163k vs 224k, aitutor 141k vs 186k; match3 near parity 118k vs 123k), fewer screens (16 vs 19, 14 vs 17, 7 vs 8) and fewer secondary features (no recurring transfers/end date, no dedicated search or help screen, no continue-after-out-of-moves, no L/T bombs, no typed-sentence rule set, fewer attendance rewards);
- has about one quarter to one half of Opus's loading/error/empty handling by grep (not by screen walk-through);
- skips cross-record details Opus handles (per-customer stamps, foreground refresh);
- is better at: disclosing limits in the chat (clock cheat, paste-only CSV, "convenience hide"), not leaving the free-tier limit client-editable, idempotent recurring inserts, steeper stage curve, richer BGM/combo sound, share image, no truncation, 16-57% less build time (502-746 s vs 892-1272 s).
Both compile (tsc 0) with no dead routes or schema mismatches.

Would a non-developer notice? Probably only in: cafe (all customers share one stamp card; data gone on a new device; no real owner login), ledger (the spouse's entries do not show until they pull to refresh), match3 (a lost level cannot be rescued with +5 moves; later stages may feel harder), aitutor (typing a free sentence in Sonnet mostly gets "no exact match" instead of a check). The look and the main flows are very similar; a casual tester could not tell the two apart in the first five minutes.

What would make a real user reject:
- Sonnet cafe: the shared stamp card (a loyalty programme that gives every customer the same card), plus no backup of orders and sales if the device is lost or reset.
- Opus cafe: the cafe device needs an email login; a customer can type another customer's phone number to read or add stamps.
- Both ledger: spouse sharing only via one shared password; "private" account is only hidden.
- Both aitutor: not an AI; 4-turn scripts repeat; no mic.
- Both match3: no friend ranking (declared); synthesized sounds.

Not determinable without running the apps: real animation smoothness and frame rate, audio quality, whether late stages are winnable or too easy (no solver run), network failure behaviour, push/reminder delivery, actual Supabase RLS behaviour (policies read, not executed), and what Sonnet's 607-token and 7,822-token follow-up calls changed.
