# Judge C/D: map app and cookie-order app (son / gem / opu)

> **기록 문서 (2026-12-11 표시)** — 2026-12-02 시험의 판정 기록이다.

Paths are relative to `/Users/junhyeokle/Desktop/app-builder-generated-projects/cmp-<x>/`. This review only read code. Nothing was built or run.

## 1. What the specifications did to the user's request

**C (map).** The spec (`c-desc.txt`) keeps every requested item: map, saved pins, current location, adding a place from the map with name, memo and rating, the category the user added, and login. It made two changes:
- It turns "tap the map" (지도를 눌러서) into **long-press**. That is reasonable.
- It requires **"Expo Location"** for the current position, but no app installed it and the spec never says which map package to use. All three apps have identical dependencies, with no `expo-location`, `react-native-maps` or webview (`cmp-c-son/package.json`). So each model built its own map, and the location requirement was not met as the spec wrote it.
- "Category (dropdown/text)" was kept.

**D (cookie orders).** The spec **drops the one thing the user insisted on.** The user answered "카드 결제가 꼭 필요해요 … 가능한 방법으로 넣어 주세요", and the spec still says *"Since direct card processing is unavailable, the 'Pay' button … displays the shop's bank account details"* and *"No third-party payment SDKs are used."* Card payment was replaced by bank transfer **before any code was written**. No app could have honoured the user's answer.

The spec also tells the apps to identify the owner with a **hard-coded admin e-mail**. It requires the owner to "view a list of all orders submitted by customers" but says nothing about the database rule needed for that. Two of the three apps then used the default rule that each user sees only their own rows, which makes the owner screen useless. The spec also never says who maintains the menu, or whether it is seeded or entered by the owner.

## 2. Request C: per-feature verdicts

| Feature | son | gem | opu |
|---|---|---|---|
| **What renders the "map"** | **REAL**: own `TileMap` that draws OpenStreetMap raster tiles with Web Mercator maths. `src/components/TileMap.tsx:114`, `src/lib/geo.ts:9-24` | **SUBSTITUTED**: a 2000×2000 grey grid of `View` lines inside nested ScrollViews. `src/app/(main)/map.tsx:66-81`. The app says so: "가상의 지도입니다" (`map.tsx:63`) | **REAL**: own `TileMap` that draws CARTO Voyager tiles (based on OpenStreetMap). `src/components/TileMap.tsx:42-45`, `src/lib/geo.ts:19-35`. Credits shown at `TileMap.tsx:249` |
| Real latitude/longitude stored | **REAL**: screen position converted to map coordinates. `TileMap.tsx:66-72`, insert `src/app/index.tsx:92-97` | **FAKED**: screen pixels are stored as coordinates (`lat: locationY, lng: locationX`). `map.tsx:37-38`, insert `RestaurantModal.tsx:77-78` | **REAL**: `TileMap.tsx:100-104`, insert `src/lib/restaurants.ts:57`. Database checks enforce valid ranges (`schema.sql:8-9`) |
| Pins for saved places | WORKS: `TileMap.tsx:151-173` | PARTIAL: pins drawn at the stored pixel positions (`map.tsx:83-94`), not on any real place | WORKS: pin colour and icon follow the category. `map.tsx:117-130`, `TileMap.tsx:200+` |
| Current location on map | **PARTIAL**: uses the browser's `navigator.geolocation` (`src/lib/location.ts:5`), not expo-location. Works in the web preview. React Native has no `navigator.geolocation` by default, so in a native APK this always fails and shows "위치 권한을 확인해주세요" (`index.tsx:38`), which wrongly blames permissions | **DROPPED**: no location code anywhere, and no message saying so | **PARTIAL**: same `navigator.geolocation` approach (`src/app/map.tsx:77`). Works on the web. Natively it says honestly "이 환경에서는 현재 위치를 사용할 수 없어요" (`map.tsx:79`) |
| Add a place by pressing the map, at that position | WORKS: 600 ms long-press. `TileMap.tsx:62-73` | PARTIAL: long-press works (`map.tsx:70`). `locationX` is measured relative to whatever element was touched, so pressing on a grid line or a pin gives wrong positions | WORKS: 550 ms long-press (`TileMap.tsx:96-105`), plus an "add at map centre" button (`map.tsx:297`) and a marker for the pending spot (`TileMap.tsx:175`) |
| Name / memo / rating | WORKS: `RestaurantForm.tsx:94-134`. Rating is required (`:54`) | WORKS: `RestaurantModal.tsx:125-168` | WORKS: `RestaurantFormModal.tsx:58-88,155-157` |
| Category (user's answer) | WORKS: chips plus free text. `RestaurantForm.tsx:18,103-121` | WORKS: 6 chips (한/중/일/양/카페/기타), no free text. `RestaurantModal.tsx:15,133-144` | WORKS: 9 presets with colour and icon, plus free text. `src/lib/categories.ts:12-22`, `RestaurantFormModal.tsx:130-145` |
| Edit / delete | WORKS: `index.tsx:76-112`, delete asks for confirmation (`RestaurantForm.tsx:148-160`) | WORKS, but delete has no confirmation. `RestaurantModal.tsx:93-109` | WORKS: detail card, edit and delete. `map.tsx:139-166` |
| Login and per-user list | WORKS: sign-in screen gate in `_layout.tsx:12-20`. Row-level security (RLS) limits rows to the owner (`schema.sql:15-18`) | **BROKEN navigation**: `index.tsx:13-15` redirects only once, on mount. `login.tsx:17-19` never navigates after a successful login, and sign-out (`map.tsx:50`) never leaves the map. The user stays stuck on the login or map screen until the app reloads | WORKS: `<Redirect>` in `index.tsx:18`, `login.tsx:44-45`, `map.tsx:189-190` |
| Table/column names match schema | Yes: `cmp_c_son__restaurants` (`index.tsx:13`) | Yes: `cmp_c_gem__restaurants` (`map.tsx:25`) | Yes: `cmp_c_opu__restaurants` (`restaurants.ts:3`), with an explicit column list (`:26`) |
| Imports of packages not in package.json | None | None | None. `expo-image` is installed |

**Honesty to the end user.** son is honest about everything except the location error text, which blames permissions when location is actually unsupported on native. gem labels the map as virtual but says nothing about current location being missing. opu is the most honest: it uses an explicit unsupported-environment message and shows the coordinates in the form (`RestaurantFormModal.tsx:108-111`).

**Tile-service note (all real-map apps).** son loads `tile.openstreetmap.org` directly. OpenStreetMap's tile usage policy forbids heavy use by apps and needs an identifying User-Agent, so it is not suitable for a production service. opu uses the CARTO basemaps, whose free tier is limited and needs a licence for commercial use. Neither is a provisioned map key.

## 3. Request D: per-feature verdicts

| Feature | son | gem | opu |
|---|---|---|---|
| **Card payment (pay button)** | **SUBSTITUTED** with bank-transfer instructions. "결제하기" (`(tabs)/index.tsx:94`) opens a screen with bank details and the button "계좌 확인 후 주문 접수" (`checkout.tsx:12-21,117`). The order is saved as `pending`. Never says that card payment is unavailable | **SUBSTITUTED**: "결제하기" (`(shop)/cart.tsx:97-98`) leads to "아래 계좌로 입금해주세요" and then "주문 완료하기" (`cart.tsx:50-65`). Never says that card payment is unavailable | **SUBSTITUTED**: says plainly "카드 결제는 지원하지 않아요. 아래 계좌로 입금해 주시면…" (`checkout.tsx:156-158`). The cart button still reads "결제하기" with a **card icon** (`customer/cart.tsx:65`) |
| Bank account shown | Placeholder hard-coded in source: "국민은행 123456-04-123456" (`src/lib/config.ts:3-7`). No way to set it in the app | Placeholder hard-coded inside the screen itself (`cart.tsx:53-54`) | Placeholder in `src/constants/shop.ts:9-13`. No way to set it in the app |
| How the owner is identified | Hard-coded e-mail `owner@cookieshop.com` (`config.ts:1`, `auth.tsx:54`). Checked only in the app | Hard-coded e-mail `admin@cookie.com` (`AuthContext.tsx:40`). Checked only in the app | Hard-coded e-mail `owner@cookieshop.kr` (`constants/shop.ts:2,15-18`) **plus** a `shop_owner_id` column that the database enforces (`schema.sql:4,21-22`). Customers enter a "가게 코드", which is the owner's user ID shown in owner settings (`checkout.tsx:115-122,190-204`; `owner/settings.tsx:27-42`) |
| **Owner sees all customers' orders** | **FAKED/DROPPED**: RLS allows only `auth.uid() = user_id` (`schema.sql:26`), and the query filters on the owner's own ID (`orders.tsx:35`). The owner sees only orders they typed in themselves; the hint at `(tabs)/index.tsx:56` repurposes the owner as an order-entry clerk. Customer orders never reach the owner | **FAKED/DROPPED**: same RLS (`schema.sql:12`). The dashboard admits it in technical terms: "보안 정책(RLS)에 의해 현재 로그인한 계정으로 생성된 주문만 표시됩니다" (`(admin)/dashboard.tsx:20,88-90`) | **REAL**: policy `shop select` (`schema.sql:21`), query `owner/index.tsx:32-36`, with counts and filters (`:78-104`) |
| Owner marks an order paid/completed | Present (`orders.tsx:53-70,118-120`) but only on the owner's own rows, so it has no effect on customer orders | Present (`dashboard.tsx:36-45`) but only on the admin's own rows | WORKS: `owner/index.tsx:55-76`, can be reverted (`:168-174`) |
| Menu with prices | PARTIAL: **seeded separately for every user**. `loadMenu(userId)` inserts `DEFAULT_MENU` under each user's own ID (`src/lib/menu.ts:17-37`, RLS `schema.sql:10`). Customers see their own copy | WORKS (read-only): hard-coded `MENU_ITEMS` (`src/lib/constants.ts:3-28`) | WORKS (read-only): hard-coded `MENU_ITEMS` (`src/constants/menu.ts:3-11`) |
| Owner can edit the menu | **FAKED**: the 메뉴 관리 tab (`(tabs)/manage.tsx:51-100`) edits only the owner's own copy. Customers never see the changes | **MISSING**: change requires editing code | **MISSING**: owner settings lists the menu without editing (`owner/settings.tsx:47-57`) |
| Cart | WORKS: quantity +/− (`src/lib/cart.tsx`) | PARTIAL: add, or remove the whole line; no quantity decrease (`cart.tsx:86`) | WORKS: `QtyStepper` (`customer/index.tsx:42-44`) |
| Customer's own orders | WORKS: `orders.tsx:28-45` | WORKS: `(shop)/orders.tsx:20-32` | WORKS: shows the transfer reminder and lets a pending order be cancelled. `customer/orders.tsx:23-67,106-140` |
| Login / navigation | WORKS: `(tabs)/_layout.tsx:12`, `login.tsx:17` | **BROKEN**: same one-shot redirect bug as c-gem. `index.tsx:11-27` runs only while `/` is mounted, and `login.tsx:12-19` never navigates, so the user is stuck after login or logout | WORKS: `<Redirect>` guards in `index.tsx:18-19`, `owner/_layout.tsx:19-20`, `customer/_layout.tsx:21-22` |
| Table/column names match schema | Yes (`cmp_d_son__menu_items`, `cmp_d_son__orders`; `customer_name`, `items_list`, `total_price`, `status`) | Yes (`cmp_d_gem__orders`; `items` is text holding a JSON string, parsed in `orders.tsx:39`) | Yes (`cmp_d_opu__orders`, `src/lib/supabase.ts:11`; all inserted columns exist, `checkout.tsx:126-134`) |
| Runtime crash risks | None found | `JSON.parse(item.items)` with no try/catch (`(shop)/orders.tsx:39`, `dashboard.tsx:48`). A malformed row crashes the list | None found |

## 4. Security findings from the RLS policies

| App | Can the owner read all orders? | Can a customer read or modify others' orders? | Can a customer forge their own order? | Can any user edit the menu or mark orders paid? |
|---|---|---|---|---|
| **d-son** | **No** (`schema.sql:26`), so the core feature is broken | No (`:26-29`) | **Yes**: the `owner update` policy (`:28`) lets a customer set their own `status='completed'` or change `total_price` and `items_list` through the API. Totals are computed in the app, so a customer can insert any `total_price` (`checkout.tsx:70`); the database only checks `>= 0` | Menu: each user edits only their own copy (`:10-13`). Not a data leak, but it means there is no shared menu at all. Paid: a customer can mark their own order paid |
| **d-gem** | **No** (`schema.sql:12`) | No | **Yes**: the update policy has no `with check` and no column limits (`:14`), so a customer can set `status='completed'` or rewrite `total_price` and `items` on their own orders. `status` has no CHECK constraint (`:6`) and `total_price` is a plain `numeric`, so it can even be negative (`:5`) | No menu table exists. Paid: a customer can mark their own order paid |
| **d-opu** | **Yes**, limited to orders addressed to that owner's ID (`:21`) | No | **Partly**: a customer cannot set `completed` (`:17-18` require `status='pending'`). But while an order is pending, the customer can still rewrite `total_price`, `items_list`, `depositor_name` and `shop_owner_id` (`:18`). For example, they could lower the total after transferring less money, and an owner who checks the deposit against the shown total would accept it. MEDIUM | Owner (`shop update`, `:22`) can change any column on orders addressed to them, including `shop_owner_id` (low risk). The menu is code-only. The admin e-mail only controls which screens are shown; actual access is granted by `shop_owner_id`, so whoever registers that e-mail first gains nothing they should not have |
| c-son / c-gem / c-opu | n/a | Each user is limited to their own rows (`schema.sql:15-18` in each). c-gem's update policy has no `with check` (`schema.sql:17`): a user could change `user_id` to give a row to someone else. LOW | n/a | n/a |

**All three D apps:** whoever controls the hard-coded admin e-mail becomes the owner, as far as the screens are concerned. If e-mail confirmation is off in the auth provider, any stranger can register that address first. In son and gem this matters little, because the owner role grants nothing at the data level. In opu, access comes from `shop_owner_id`, so the risk stays in the screens only. The real problem is the reverse: the actual shop owner cannot log in as owner unless they own that exact made-up mailbox. In practice no real owner can use the owner screens without someone editing the code.

## 5. Defects per app

**c-son**
- (MEDIUM) Location uses `navigator.geolocation` (`src/lib/location.ts:5`). It is undefined in native React Native, so the APK never shows the user's position, and the error text blames permissions (`index.tsx:38`).
- (LOW) Tiles load from `tile.openstreetmap.org`, which breaks OpenStreetMap's tile policy for app use (`TileMap.tsx:114`).
- (LOW) No pinch-to-zoom; only +/− buttons (`TileMap.tsx:176-184`).
- (LOW) Category can be left empty and is not validated (`RestaurantForm.tsx:62`).

**c-gem**
- (HIGH) Login and logout dead end (`index.tsx:10-18`, `(auth)/login.tsx:13-19`, `(main)/map.tsx:49-51`).
- (HIGH) The map is fake: screen pixels are stored as latitude/longitude (`map.tsx:36-38`).
- (HIGH) Current location is missing.
- (MEDIUM) Fetch errors are ignored (`map.tsx:24-29`).
- (LOW) `locationX` is relative to the touched child element (`map.tsx:37`).
- (LOW) Deleting needs no confirmation.

**c-opu**
- (MEDIUM) Same `navigator.geolocation` native gap (`map.tsx:77`), but the app reports it honestly.
- (LOW) CARTO basemaps need a licence for commercial use (`TileMap.tsx:44`).
- (LOW) `console.warn` calls in data code (`restaurants.ts:48,61,82,91`).
- Otherwise clean: error handling, toasts, empty state, detail card, database CHECK constraints.

**d-son**
- (CRITICAL, from the spec) No card payment.
- (CRITICAL) The owner never sees customer orders (`schema.sql:26`, `orders.tsx:35`).
- (HIGH) Menu edits never reach customers, because each customer gets their own seeded copy (`menu.ts:17-37`).
- (MEDIUM) Customers can self-complete orders or rewrite totals (`schema.sql:28`).
- (LOW) Placeholder bank account (`config.ts:3-7`).

**d-gem**
- (CRITICAL, from the spec) No card payment.
- (CRITICAL) The owner never sees customer orders (`schema.sql:12`). The app admits this in RLS jargon (`dashboard.tsx:88-90`).
- (HIGH) Login and logout dead end (`index.tsx:11-27`, `(auth)/login.tsx:12-19`).
- (MEDIUM) Customers can self-complete or rewrite orders, and there is no `status` CHECK (`schema.sql:6,14`).
- (MEDIUM) `JSON.parse` without a guard (`orders.tsx:39`, `dashboard.tsx:48`).
- (LOW) Bank account hard-coded inside the screen (`cart.tsx:53`).
- (LOW) No quantity decrement in the cart.
- (LOW) No customer name or depositor name, so the owner could not match payments even if the owner list worked.

**d-opu**
- (CRITICAL, from the spec) No card payment, but the app says so.
- (MEDIUM) Customers must type a 36-character UUID "shop code" unless a developer fills in `SHOP_OWNER_ID` (`constants/shop.ts:5`, `checkout.tsx:190-204`). This is a large hurdle for non-developer customers.
- (MEDIUM) A pending order is still editable by the customer, totals included (`schema.sql:18`).
- (MEDIUM) The menu cannot be edited by the owner (`constants/menu.ts`).
- (LOW) "결제하기" with a card icon contradicts the no-card notice (`customer/cart.tsx:65`).
- (LOW) Placeholder bank account.

## 6. Ratings (1-5)

| App | Code quality | UI completeness | Requested features met |
|---|---|---|---|
| c-son | 4 | 4 | 5/6 work; location is web only |
| c-gem | 2 | 2 | 3/6; map faked, location dropped, login broken |
| c-opu | 5 | 5 | 5/6 work; location is web only, with an honest message |
| d-son | 4 | 4 | menu, cart and own orders work; owner list and menu editing broken; card substituted |
| d-gem | 2 | 2 | menu and cart work; owner list broken; login broken; card substituted |
| d-opu | 4 | 5 | menu, cart, owner list and mark-paid work; menu not editable; card substituted, and says so |

## 7. Which to ship

- **C: ship c-opu** (c-son is a close second). Both draw a real tile map with real coordinates and add a place at the pressed position. opu has better error and empty states, a category-coloured pin per place, and an honest location message. Before production, both need `expo-location` in place of `navigator.geolocation`, and a properly licensed or keyed tile provider.
- **D: ship d-opu**, and only as a bank-transfer shop. It is the only one where the owner can actually see and settle customer orders, and it tells customers honestly that card payment is not supported. It still **does not do what the user explicitly demanded (card payment)**. That was decided by the specification step, not by the models, so the platform should have either integrated a real payment provider (for example a hosted checkout from a payment gateway) or told the user plainly that it could not. d-son and d-gem should not ship: their owner screens do not show any customer orders.
