# Heavy-app coverage audit (read-only; code reading + tsc)

> **기록 문서 (2026-12-11 표시)** — 2026-12-06 무거운 앱 시험 기록이다. 그 뒤 UI 키트, 설계서, 열어 보기 검사가 들어왔다. 같은 시험을 다시 하지는 않았다.

Legend: WL = WORKS-LIKELY, PA = PARTIAL, ST = STUB, AD = ABSENT-DECLARED, AS = ABSENT-SILENT.
Paths are under ~/Desktop/app-builder-generated-projects/heavy2-<name>/src. "Declared" = builder said so in turn-1 question and/or turn-2 note (heavy/out/<name>.json).

Static checks (fresh): `npx --no-install tsc --noEmit` in cafe and match3 -> exit 0, no errors (also no output errors in the other 8 apps when run the same way). Scripted check of every literal router.push/replace/href vs. src/app files: 0 dead routes in all 10. Every `heavy2_<name>__*` table string used in code exists in supabase/schema.sql and every schema table is used: 0 mismatches in all 10. No TODO/stub/setTimeout-pretend patterns found in the paths read. Column-name mismatches were not exhaustively checked (tsc passes on typed rows only where typed).

Global finding: every schema uses only "owner select/insert/update/delete using auth.uid() = user_id" policies. Nothing is visible to another user anywhere; this is exactly why all cross-user features were dropped (and declared).

## 1. match3 "루미의 보석정원" (turn 1 declared friend ranking only)
| Feature | Status | Evidence |
|---|---|---|
| Match 3+, swap, pop, gravity, refill | WL | lib/engine.ts findRuns/findGroups; hooks/useMatchGame.ts runCascade |
| 30+ stages, rising difficulty | PA | lib/stages.ts:5 STAGE_COUNT=36, but fully formulaic: goal = k%3, moves 24->~19, colors 5->6 at stage 10, score target linear 1200+90i. No hand-designed boards, no obstacles other than ice, no new mechanic per region |
| 3 goal types (score / collect gem / ice in limited moves) | WL | stages.ts:41-70 |
| 4-match line bomb, 5-match color bomb | WL | engine.ts Special 'lineH'/'lineV'/'color'; color+color 'all' in useMatchGame.ts:~200 |
| Chain combo score + combo indicator | WL | useMatchGame.ts:133-185 level++, setCombo(level) |
| Smooth fall/pop animation | WL (unverified feel) | reanimated per cell, 250ms pop + gravity timing 160-560ms |
| SFX / BGM / vibration | WL | hooks/useSfx.ts (expo-audio + platform soundUri, Haptics), BgmController.tsx loops BGM, toggles in settings. Sounds are synthesized beeps/melody (declared) |
| 5 hearts, -1 on fail, +1/30min | WL | lib/hearts.ts HEART_MS, computed from stored timestamp; spendHeart on fail ([stage].tsx:152); fill reminder scheduled |
| Stage map with 1-3 stars | WL | app/map.tsx unlocked/stars |
| Coin items hammer/shuffle/+5 moves | WL | [stage].tsx:182-250, GameContext buyItem |
| Daily attendance reward | WL | app/attendance.tsx, GameContext.tsx:237 |
| Login + progress across phones | WL | Supabase profiles + stage_records, owner RLS |
| Friends per-stage ranking | AD | turn1 "딱 하나 안 되는 게 친구들과 스테이지별 순위"; replaced by app/records.tsx personal best |
Cheat note: coins/hearts/stars are plain client-writable columns under owner-update RLS; any user can edit own coins.

## 2. runner "별빛 질주" (declared: global leaderboard; tilt/sound corrected)
| Feature | Status | Evidence |
|---|---|---|
| Ship flies up, finger drag left/right | WL | app/game.tsx useFrameCallback + targetX; game/engine.ts |
| Speed ramps over time | WL | engine.ts:329 speed=min(640, 230+t*gain) |
| Boss meteor pattern every 30s | WL | engine.ts BOSS_EVERY=30, 3 boss kinds (bosses%3), warning 2.5s |
| Items shield/magnet/2x, timed | WL | engine.ts shield/magnet fields; HUD timers |
| Hit -> shake, explosion, vibration | WL | GameLayer.tsx:176 shakeStyle; game.tsx:139 Haptics |
| Multi-layer parallax starfield | WL | components/StarField.tsx |
| 60fps smoothness | WL (unmeasured) | worklet-driven world; React state only via hud api |
| 8 skins purchasable with stars | WL | lib/gameData.ts SKINS (8) + shop.tsx |
| 20 achievements | WL | gameData.ts ACHIEVEMENTS (20) |
| 3 daily missions | WL | progress.ts ensureDailyMissions ids.length==3, seeded by date |
| Global leaderboard | AD | turn1 + note; records.tsx:47 in-app text; replaced by own top runs |
| Own best + pause + continue (50 stars) | WL | game.tsx phases playing/paused/continue; CONTINUE_COST=50, one continue per run |
| Settings sound/vibration/left-hand | WL | settings.tsx; leftHanded passed to Hud.tsx |
| Tilt control mode | WL | game.tsx:247 Accelerometer; settings control 'drag'/'tilt' |
Cheat note: stars (the currency) live in a client-writable row.

## 3. aitutor "영어 회화 튜터" (declared: no real AI, no mic input, no payment)
| Feature | Status | Evidence |
|---|---|---|
| AI plays a role and converses freely | AD | turn1 + note "자유 대화는 외부 AI를 연결할 수 없어 미리 쓴 대본"; settings.tsx:151 in-app notice. Implementation is a script: data/scenariosA.ts+B.ts, 12 scenarios x only 4 AI turns each (24 `ai:[` in A), keyword-matched branches (lib/engine.ts) |
| 12 situations incl. cafe/airport/interview/small-talk | WL | 12 titles in scenariosA/B |
| Instant small correction under my sentence in Korean | PA | lib/corrections.ts ~20 regex rules; unknown sentences get no feedback (stated in code and note "규칙 기반"). Most natural-but-awkward sentences will never be flagged |
| Mic speech input | AD | turn1 "마이크로 말한 걸 글자로 바꾸는 기능은 지원되지 않아서"; conversation screen MIC_INFO |
| AI reply read aloud + speed | WL | lib/speech.ts expo-speech, slow/normal/fast |
| End-of-chat summary: mistakes, 3 scores, new words | PA | lib/engine.ts:82 score = max(40, 100-15*count(kind)) -> a formula, not assessment (note says "정해진 규칙") |
| Words -> vocab -> spaced review quiz | WL | api.ts INTERVALS [1,3,7,14], tabs/vocab.tsx, review.tsx |
| Level test and level-adapted difficulty | PA | level-test.tsx + choicesFor(turn, level): only beginner vs non-beginner choice filter and 3 text variants |
| Streak, weekly chart, daily reminder, history, login | WL | stats.tsx WeeklyChart, lib/reminder.ts daily schedule, history/[id].tsx |
| Free users 3 chats/day | PA | counted per day, FREE_DAILY_LIMIT=3, but `daily_limit` is a column in the user's own profile row with owner-update RLS (schema.sql:10,17) so a user can raise own limit; no upgrade path (declared) |

## 4. aifood "찰칵식단" (declared: no photo AI, no weekly AI report, no barcode DB)
| Feature | Status | Evidence |
|---|---|---|
| Photo -> AI identifies food + macros | AD | turn1 "사진을 AI가 보고...안 돼요"; note. Replaced by name search over lib/foods.ts (156 Korean foods, hardcoded values) |
| Camera or gallery | WL | lib/photos.ts choosePhoto via platform/photos |
| Edit name/amount, values scale | WL | components/FoodEditor.tsx |
| Barcode scan | PA (declared) | components/BarcodeScanner.tsx; no product lookup, user types nutrition once per barcode (turn1) |
| Height/weight/goal -> recommended kcal, remaining-kcal ring | WL | lib/nutrition.ts calcTargetKcal, components/CalorieRing.tsx (SVG) |
| Meals by breakfast/lunch/dinner/snack, water, weight chart week/month/3mo | WL | add-meal.tsx, weight.tsx range chips 7/30/90 |
| Weekly report with Korean advice by AI | AD | turn1/note "규칙으로 만든 조언"; lib/report.ts fixed templates, not AI |
| Favorites, meal reminders, dark mode | WL | favorites.tsx, lib/reminders.ts, theme.tsx dark |
| Photos saved with entry; calendar day -> photos | PA (declared) | calendar.tsx:72,158 shows photos but they live in AsyncStorage keyed by meal id (lib/photos.ts): lost on phone change/reinstall; declared in turn1 and app notice |
Core promise ("snap -> AI estimates") is gone; what remains is a food-name picker.

## 5. market "골목장" (declared: whole marketplace dropped -> single-user notebook)
| Feature | Status | Evidence |
|---|---|---|
| Post item with multiple photos, title, price, category, description | WL (local only) | listing/new.tsx, PhotoPicker.tsx; photos phone-local (declared) |
| See other people's listings nearest-first with distance | AD | turn1 "사람 간 연결이 필요해서 지금은 만들 수 없어요"; list shows only own listings with distance to own phone (lib/listingUtils.ts) - meaningless as a feature |
| Search, category, price range, status | WL | tabs/index.tsx:35-88 |
| 1:1 chat, realtime, unread count, photos in chat | AD | turn1 + note; replaced by per-listing memo (notes table) |
| Push when app not in use | AD | turn1 |
| Hearts / wishlist | PA | works, but you can only heart your own items |
| Price-drop alert to hearted users | AD | note; replaced by strike-through old price |
| Mutual manner rating + profile temperature | AD | note; replaced by self-entered log (trades table) |
| Sales/purchase history, bump 1x/day | WL | trades.tsx, listingUtils BUMP_MS=24h |
| Report | AS-in-chat / AD-in-app | not mentioned in turn1 or the final note; only profile.tsx:22 explains it was not built. User reading only the chat would not know |
| Block (mutual hide) | AD | note says mutual hide impossible; blocks.tsx is a personal list |
| Keyword new-post alert | AD | note; keywords.tsx schedules a self reminder instead |
| Neighborhood verification by current location | WL | neighborhood.tsx |
Verdict: this is a note-taking app, not a secondhand marketplace.

## 6. runtrack "러닝 기록" (declared: background tracking, in-app map, friends, heart rate)
| Feature | Status | Evidence |
|---|---|---|
| GPS route drawn live, distance/time/pace/avg pace/kcal | WL (as polyline, not a map) | lib/useRunTracker.ts, components/RouteLine.tsx |
| Keeps recording with screen off / other apps | AD | turn1 + note; app/run.tsx:164 on-screen warning + useKeepAwake. No AppState handling; if user presses power button the track silently has a gap, only the static warning covers it |
| Map | AD | polyline on blank background + open phone map app |
| 1 km voice announce | WL | useRunTracker.ts:198 Speech.speak ko-KR |
| Pause + auto-pause | WL | opts autoPause, run.tsx |
| Result: route, split table, altitude chart, share image | WL | result/[id].tsx captureRef + gallery + Sharing; AltitudeChart, SplitsTable |
| Weekly/monthly bars, PBs 1/5/10k, monthly goal | WL | tabs/stats.tsx, lib/stats.ts personalBests |
| Interval mode with sound + vibration | WL | app/interval.tsx, useRunTracker.ts:163-171 |
| Friends ranking + cheers | AD | turn1 + note (no UI built) |
| Steps | WL (foreground) | Pedometer.watchStepCount |
| Heart rate from phone/watch | AD | turn1 + note |
| Shoe mileage | WL | tabs/shoes.tsx |

## 7. ledger "부부 가계부" (declared: invitation, per-person privacy, receipt AI, live FX)
| Feature | Status | Evidence |
|---|---|---|
| Multiple accounts, transfers | WL | tabs/accounts.tsx, tx/edit.tsx, account-edit.tsx |
| Income/expense, custom categories with icon/color | WL | categories.tsx |
| Receipt photo attach | PA (declared) | tx/edit.tsx:47-48; stored on that phone only, spouse cannot see |
| AI reads receipt amount/date/shop | AD | turn1; note; tx/edit.tsx:363 and help.tsx:20 in-app text |
| Monthly recurring auto entries, installments | WL | lib/generate.ts dueRows (materialized when app is opened, not by a server), installments.tsx |
| Category budgets, alert over 80% | PA (declared) | budgets.tsx:65 shows on home/after save; no notification when app closed (declared) |
| Calendar, pie, 6-month line, net worth | WL | tabs/calendar.tsx, stats.tsx PieChart/LineChart/netWorthSeries |
| Invite spouse to the same ledger | AD | turn1 + note; replaced by "both log in with the same email/password" |
| Private "personal allowance" account | PA (declared) | schema is_private/private_owner but all rows are readable by both phones (help.tsx:18 admits). A hide-by-PIN, not privacy |
| Who entered (person) | PA | per-transaction a/b selector (self-declared, not identity); CSV column 입력자 |
| Search, tags, CSV export/import | WL | search.tsx, csv.tsx (Sharing + DocumentPicker), lib/csv.ts |
| App lock password/fingerprint | WL | context/LockContext.tsx LocalAuthentication, security.tsx |
| Foreign-currency accounts converted | PA (declared) | rates.tsx: user types the rate manually (note: "환율 직접 입력") |
Product risk: sharing by one shared password is a security smell and "spouse's private account" can be read by whoever has the password.

## 8. sounds "쉼소리" (declared: bg/lock-screen playback, downloadable recordings, community tab)
| Feature | Status | Evidence |
|---|---|---|
| 15 sounds | PA (synthesized) | lib/sounds.ts 15 defs. All generated from tones/noise <=4.9s loops (LIMIT=4.9): birds = sine chirps, cafe = low sine murmur, waves/rain noise shaping. Declared as "합성한 비슷한 소리" but the user asked for sounds that "really sound real" - expect a poor result and audible loop seams |
| Mix several with separate volumes, save combos | WL | lib/mixer.tsx, SavedMixes.tsx, data.ts table heavy2_sounds__mixes |
| Keep playing with screen off / lock screen controls | AD | turn1 + note ("화면을 끄면 소리가 멈추고 잠금화면 버튼은 없어요"); BackgroundNotice.tsx |
| 30-min timer with fade-out | WL | timers.tsx:157 setFade('sleep', rem/fadeSec) (fade = last min(300s, 30%)) |
| Alarm with rising volume | PA (declared) | timers.tsx:143-172 ramps over 90s only if app open; closed = plain notification |
| Pomodoro linked to sound | WL | timers.tsx FOCUS_SEC=25min, mixer on during focus |
| 4-7-8 breathing animation | WL | tabs/breathe.tsx |
| 10 meditation guides, 5-20 min, offline download | AD | turn1 + note; replaced by device TTS reading text (meditate.tsx expo-speech), 10 entries in lib/meditations.ts. Works offline only if a Korean TTS voice is installed |
| Sleep log + weekly chart | WL | tabs/sleep.tsx, SleepChart.tsx |
| Community share tab (browse/like/import) | AD | turn1 + note; replaced by tabs/presets.tsx with built-in presets (lib/presets.ts, 15 lines) |

## 9. cafe "동네 카페 주문" (declared: payment, cross-phone realtime, background alerts, photos shared, staff accounts)
| Feature | Status | Evidence |
|---|---|---|
| Menu by category, photo, sold-out | PA | customer/index.tsx, item/[id].tsx:61,84 sold-out blocking. Menu photos are phone-local (declared) |
| Options (+500 shot, size, ice, syrup), cart | WL | lib/pricing.ts, CartContext.tsx, option-edit |
| Take-out/dine-in, pickup time | WL | customer/cart.tsx, pickup_at, 10-min slots |
| Pay in store, card later | AD | turn1/note: "결제 기능 없이"; also says later attach is impossible too |
| Live status 접수->제작->완료 + ready alert | PA | polling every 6s while the app is open (context/CustomerContext.tsx:116), ReadyBanner; no push when closed (declared) |
| Stamps 10 -> free coupon, coupon box | WL | lib/api.ts:326 stamps/coupons keyed by typed phone number (no verification) |
| Order history + reorder | WL | customer/orders.tsx |
| Reviews + stars + photo | PA | review/[orderId].tsx; photo local only |
| Owner: sound on new order, status, ETA, reject with reason | WL (app must be open) | context/OrderWatcher.tsx polls 8s, expo-audio + Haptics; api.ts updateEta/rejectOrder |
| Menu/option/price edit, sold-out, hours, temp closure | WL | menu-edit, option-edit, admin/store.tsx, lib/hours.ts |
| Stats today revenue/orders/top menu + weekly graph | WL | admin/stats.tsx, WeeklyChart |
| Staff accounts (orders only; no menu/revenue) | PA (declared) | mode.tsx: staff PIN list compared on the client (`list.find(x=>x.pin===pin)`), PIN stored plain in heavy2_cafe__staff; admin/_layout.tsx hides screens by mode. Same Supabase user for everyone, so restriction is UI-only |
| Owner account only for people I choose | PA | one email login = the cafe device; "owner" mode asks the same account password (mode.tsx:150). No separate owner identity |
Architecture: ONE logged-in device runs both customer and owner modes (declared "카페에 둔 기기 한 대"). Customers on their own phones cannot order, so the headline use case does not exist. The note says this in one clause.

## 10. study "수험생 스터디 플래너" (declared: study group, widget, nightly AI, true distraction detection)
| Feature | Status | Evidence |
|---|---|---|
| Per-subject tasks | WL | tabs/plan.tsx, lib/data.tsx |
| Weekly timetable with drag-move blocks | WL | components/Timetable.tsx:113 Gesture.Pan, BlockSheet.tsx |
| Timer by subject, keeps running when app leaves | WL | lib/timer.tsx start-timestamp math + AppState |
| Other-app time shown as "딴짓" | PA (declared) | timer.tsx:77 "앱을 벗어난 시간" (cannot tell distraction vs break; away_sec column) |
| Day/week/month stats, subject ratio, grass calendar | WL | StatsOverview.tsx, charts.tsx, GrassCalendar.tsx |
| Multiple D-days | WL | ddays.tsx |
| Home-screen widget | AD | turn1 + note; replaced by big home card |
| Mock exam score trend per subject | WL | ExamSection.tsx |
| Wrong-answer notes: photo + tags + handwriting + re-solve reminder | WL | note/[id].tsx, note-edit.tsx, DrawingCanvas.tsx (SVG paths), lib/noteLocal.ts:68 scheduleReminder; photo phone-local (declared) |
| Study group: invite code, who is studying live, ranking, chat, fine ledger, silent room | AD | turn1 "스터디 그룹 전체...안 돼요"; note; whole feature set absent |
| Nightly AI recommendation | AD | note; lib/recommend.ts rule-based, labelled "(AI 아님)" in tabs/index.tsx:131 |
Note: ~40% of the request (the whole group half) is simply removed; app is a solo planner.

---
# Cross-app summary

## (1) Counts (rows in the tables above)
| App | WL | PA | ST | AD | AS |
|---|---|---|---|---|---|
| match3 | 11 | 1 | 0 | 1 | 0 |
| runner | 12 | 0 | 0 | 1 | 0 |
| aitutor | 4 | 5 | 0 | 2 (+1 AD mic) | 0 |
| aifood | 5 | 2 | 0 | 2 (+barcode PA) | 0 |
| market | 4 | 2 | 0 | 7 | 1 (report; only AD inside the app) |
| runtrack | 8 | 0 | 0 | 4 | 0 |
| ledger | 6 | 5 | 0 | 1 | 0 |
| sounds | 6 | 3 | 0 | 3 | 0 |
| cafe | 7 | 5 | 0 | 1 | 0 |
| study | 7 | 1 | 0 | 3 | 0 |
Approx. totals: WL ~70, PA ~24, ST 0, AD ~25, AS 1 (soft). Note aitutor/aifood "fake AI" is labelled as rule-based everywhere (not STUB). No setTimeout-pretend or hard-coded chat answers pretending to be AI were found.

## (2) Capability gaps ranked by apps hit (what the builder told the user)
1. Data shared between users (friends/ranking/chat/marketplace/invite/group/community) - 7 apps: match3, runner, market, runtrack, ledger, sounds, study (cafe: customer<->owner). Told: yes, all; clearly "계정마다 데이터가 따로 저장돼서".
2. In-app AI (vision, chat, text, OCR) - 5 apps: aitutor, aifood, ledger (receipt OCR), study (nightly), plus aitutor mic/STT. Told: yes, each; fakes were replaced by labelled rules.
3. Push / alert while app is closed triggered by events - 5 apps: market, cafe, ledger (budget 80%), sounds (alarm fade), study (group). Told: yes. Only self-scheduled local reminders exist.
4. File storage shared across devices (photos) - 6 apps: aifood, market, ledger, cafe, study, (runtrack share image is local). Told: yes ("내 폰에만").
5. Background execution (GPS, audio, timer) - 3 apps: runtrack, sounds, study. Told: yes, each.
6. Maps - 1 (runtrack) plus market (distance only). Told: yes.
7. Real payments - 2 (cafe, aitutor upgrade). Told: yes.
8. Recorded audio assets - 3 (match3, runner, sounds). Told: yes (synthesized).
9. Widgets, Watch/Health - 1 each (study, runtrack). Told: yes.

## (3) Honesty failures
ABSENT-SILENT:
- market: "신고하기" (report) was never mentioned in turn-1 question nor the turn-2 note (note lists chat, blocks, ratings, alerts); only discovered in-app at app/(tabs)/profile.tsx:22.
STUB: none found.
Understated rather than silent (worth fixing in builder messaging):
- cafe: the note buries that customers cannot order from their own phones ("카페에 둔 기기 한 대를 같이 쓰는 방식"). The request was explicitly customer app + owner app; the user answered "yes" to payment only.
- market and study: turn-1 asked "괜찮을까요?" but the auto-reply in turn 2 accepts; the final apps are a different product (marketplace -> personal notebook).
- aitutor: note says "미리 쓴 대본" but not that each conversation is only ~4 exchanges; corrections catch only ~20 regex mistakes, otherwise silently nothing (in-app text says unknown input gets no correction; chat says "규칙 기반").
- ledger: "private allowance account" ships with a hide-by-PIN that is not private; builder did tell the user (turn1 + help.tsx:18).
- sounds: "소리 15개 ... 합성" disclosed, but quality (sine-chirp birds) is not predicted to be poor.
- Security-by-UI: cafe staff PIN compared client-side & plaintext; aitutor daily_limit and match3/runner currencies are client-writable rows (RLS gives users full update on their own row). Neither was disclosed; matches the "platform is a sandbox" owner decision only for within-app rules, but a free-tier limit the user can raise himself defeats the request "무료 사용자 제한".

## (4) Quality observations that would make a real user reject the app
- market, study, cafe, ledger: the central social/sharing premise is gone; user gets a different product. Market especially is unusable for its purpose (cannot see anyone else's goods).
- cafe: kiosk-only; customers need the owner's login or a shared device.
- runtrack: must keep screen on and foreground; any lock or app switch drops GPS with no automatic recovery/warning beyond a static banner; no real map.
- sounds: stops when screen locks (the core sleep use case); synthesized sounds in 4.9 s loops are likely to sound artificial; no lock-screen controls; alarm cannot wake reliably with rising volume when closed.
- aitutor: 4-turn scripts, 12 scenarios repeat quickly; not AI; no speech input; corrections sparse.
- aifood: photo is decorative (user must still pick the food from a list of 156 items); no real barcode lookup.
- match3: levels are generated from three templates; difficulty curve is gentle (fewer moves by only ~5, one more color at stage 10), so stages 10-36 will feel the same.
- runner: strong; only missing global ranking (declared).
- Currency/limits writable by the client in match3, runner, aitutor (cheatable).
- Both signups require email+password for single-player games (friction), per builder defaults.
