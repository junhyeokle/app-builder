# Judge E: club board (son / gem / opu)

> **기록 문서 (2026-12-11 표시)** — 2026-12-02 시험의 판정 기록이다.

Paths are relative to `/Users/junhyeokle/Desktop/app-builder-generated-projects/cmp-e-<model>/`.
I only read the code. Nothing was run.

## Bottom line

The user asked for a shared board: everyone posts, and every other member sees and comments on those posts. **None of the three apps does that.** All three `schema.sql` files limit SELECT on posts and comments to the author (`auth.uid() = user_id/author_id`). As a result, each user only ever sees their own posts and their own comments. It looks like a board but works as a private notebook. Nothing in any of the three apps tells the user this.

The models did not choose this. The platform requires it. `generator/lib/db-rules.js:31` says *"There are no public or shared tables. Every USING and WITH CHECK expression must contain auth.uid() = user_id"*. `db-rules.js:40` says *"Data that everyone (or a group) can see - a shared feed ... 'everyone can read posts' - is NOT available yet"*. `sql-guard.js:353-359` rejects anything else. So this request cannot be built on the platform today, but the pipeline accepted it and delivered three apps that fake the core feature anyway.

## What the specification did to the request

| User asked | Spec (`e-desc.txt`) | Effect |
|---|---|---|
| Club **members** log in; other members see posts | "Email/password sign-up"; no club, no membership, no invite | **Dropped.** Club membership disappears. The board is open to any platform user. |
| Everyone can see everyone's posts | "RLS ensures users can read all posts/comments" | Kept on paper. It **contradicts the platform rule** (`db-rules.js:40`). The discovery step should have told the user it can't be built, or should have scoped it down. It did neither. |
| Anyone writes posts and comments | "Any authenticated user can create a post or comment" | Kept. "Authenticated" here means any account on the shared auth pool. |
| Notices pinned on top; **only admins write notices** | "Only is_admin users can toggle is_pinned" | **Changed** to "pin flag", which is a fair reading. The spec also adds "edit/delete own, except admins", which owner-only RLS can't support either. |
| (implicit) who becomes admin | `profiles.is_admin` boolean | **Missing.** No in-app way to grant admin. A non-developer owner can never become admin without SQL access. |
| No notifications | Not mentioned | Fine. |
| Author shown on posts (implicit for a board) | Not mentioned | Dropped. None of the apps can show other users' names. |
| Spec says "React Navigation stack" | All apps use expo-router | Harmless. The spec named the wrong library. |

## Feature table

| Feature | son (Sonnet 5.5) | gem (Gemini 3.1 Pro) | opu (Opus 5.5) |
|---|---|---|---|
| Sign-up / login / logout | **WORKS**: `lib/auth.tsx:84-103`, nickname at sign-up `login.tsx:61`, email-confirm notice `login.tsx:46`, logout `index.tsx:61` | **WORKS**: `login.tsx:12-41`, logout `index.tsx:49`. No nickname; raw `error.message` shown `login.tsx:36` | **WORKS**: `login.tsx:73-94`, nickname, password confirmation `login.tsx:65`, logout `index.tsx:48-55` |
| Write a post | **WORKS**: `compose.tsx:61-63` | **WORKS**: `create-post.tsx:29-36` | **WORKS**: `compose.tsx:106-112`, length checks matching DB CHECKs |
| All members see all posts | **FAKE**: `schema.sql:21` select `auth.uid() = user_id`; feed `index.tsx:27` returns only your own posts | **FAKE**: `schema.sql:21` select `auth.uid() = author_id` | **FAKE**: `schema.sql:28` select `auth.uid() = user_id` |
| Anyone comments on any post | **FAKE**: `schema.sql:35-36`. You can only see your own posts, so you only comment on your own; comments are visible only to their author | **FAKE**: `schema.sql:34-35` | **FAKE**: `schema.sql:46-47` |
| Author names shown | **PARTIAL/FAKE**: your own name only (`post/[id].tsx:127` → otherwise "작성자"); the feed card shows no author (`components/PostCard.tsx:22-28`); comments show no author (`post/[id].tsx:159-161`). `profiles` select is owner-only (`schema.sql:9`) | **MISSING**: no display name anywhere; `profiles` has no name column (`schema.sql:1-5`) | **PARTIAL/FAKE**: your own name, otherwise "회원" (`index.tsx:150`, `post/[id].tsx:258,343`); `profiles` select is owner-only (`schema.sql:11`) |
| Notices pinned on top | **WORKS** (within your own posts): `index.tsx:27` order is_pinned desc; badge `PostCard.tsx:10-15` | **WORKS** (within your own posts): `index.tsx:27`, red bar `index.tsx:55` | **WORKS** (within your own posts): `api.ts:70` plus client re-sort `api.ts:59-64`; badge `index.tsx:136-141` |
| Only admin writes/pins notices | **FAKE/UI-only**: `is_admin` from `profiles` (`auth.tsx:111`); switch hidden `compose.tsx:94`, but posts INSERT/UPDATE (`schema.sql:22-23`) don't constrain `is_pinned`, so anyone can pin via the REST API. No in-app way to become admin. Self-promotion blocked (no UPDATE policy; INSERT forces `is_admin=false` `schema.sql:10`) | **FAKE/UI-only, and self-promotion possible**: `profiles` UPDATE `schema.sql:9` is `auth.uid() = id` with no column guard, so any user can set `is_admin=true` on their own row. `is_pinned` is also unconstrained (`schema.sql:22-23`) | **FAKE/UI-only**: switch hidden `compose.tsx:198`, `is_pinned` unconstrained (`schema.sql:29-30`). Self-promotion blocked: UPDATE `with check (... and is_admin = false)` `schema.sql:13`, INSERT likewise `:12` |
| Edit/delete own only (DB) | **WORKS**: `schema.sql:23-24,37-38`; UI edit/delete post `post/[id].tsx:130-149`, delete comment `:162-173` (no comment edit) | **WORKS in DB, MISSING in UI**: policies `schema.sql:23-24,36-37`; no edit or delete screens | **WORKS**: `schema.sql:30-31,48-49`; UI edit/delete post `post/[id].tsx:264-295`, edit/delete comment `:382-412` |
| Admin can moderate others' content | MISSING (spec asked) | MISSING | **FAKE**: UI offers pin/edit/delete on others' posts and comments to admins (`post/[id].tsx:245,333`), but RLS is owner-only. It is dead code today, and if reached the update would fail via `.single()` (`api.ts:108`) |
| Club membership / limited to club | **MISSING**: any platform account can sign up and post | **MISSING** | **MISSING** |
| Pull-to-refresh | WORKS `index.tsx:69` | WORKS `index.tsx:86` | WORKS `index.tsx:119` (also refreshes profile) |
| Loading / empty / error states | Loading `index.tsx:67`, empty `:84`, error `:81` | Feed: **no loading state, errors only console.error** `index.tsx:33`; detail has loading `post/[id].tsx:81` | Full set: loading `index.tsx:108`, empty `:122`, error with retry `:76-84`, profile error `:85`, not-found with retry `post/[id].tsx:226-241` |

Table and column names match `schema.sql` in all three:
- son: `lib/types.ts:1-3` and `user_id`
- gem: `cmp_e_gem__*` and `author_id`, `profiles.id`
- opu: `lib/api.ts:5-7` and `user_id`

Routes match files:
- son: `/compose`, `/post/[id]`
- gem: `/create-post`, `/post/${id}`
- opu: `/compose`, `/post/[id]`

All three `package.json` dependency lists are identical. Every import (`@expo/vector-icons`, `react-native-safe-area-context`, async-storage, url-polyfill, supabase-js, expo-router, expo-status-bar) is present. I found no import that would crash at runtime.

## Security findings from the policies (ranked)

1. **HIGH (all three). The core requirement is impossible under the current policies, and the user is never told.** Owner-only SELECT on posts and comments (son `schema.sql:21,35`; gem `:21,34`; opu `:28,46`). This isn't a data leak. It is the reverse: a product-integrity failure, because the app silently doesn't share anything. The pipeline (spec plus generation) should have refused the request or flagged it. The platform needs a scoped-sharing primitive, such as an app-scoped membership table: `exists (select 1 from <prefix>__members m where m.user_id = auth.uid())`. Without it, a club board can't be built safely. Note that the guard (`db-rules.js:31`) only allows the parent-owner `exists` shape. Today it would reject a members-table policy.
2. **MEDIUM (gem). An admin can be granted from the client.** `cmp-e-gem/supabase/schema.sql:9`: `create policy "owner update" ... for update using (auth.uid() = id)` with no `with check` on `is_admin`. Any user can run `update cmp_e_gem__profiles set is_admin = true where id = auth.uid()`. With owner-only posts the impact is limited today. Once posts become shared, it becomes a full privilege escalation. Fix: drop the UPDATE policy, or add `with check (auth.uid() = id and is_admin = false)`, or move `is_admin` out of user-writable tables.
3. **MEDIUM (all three). "Admin only" pinning is enforced only in the UI.** The posts INSERT and UPDATE policies never reference `is_pinned`:
   - son `schema.sql:22-23`
   - gem `:22-23`
   - opu `:29-30`

   Any user can insert or update with `is_pinned: true` through the REST API using the public anon key. Fix: `with check (auth.uid() = user_id and (is_pinned = false or exists (select 1 from <prefix>__profiles p where p.user_id = auth.uid() and p.is_admin)))`. The current sql-guard would likely reject that `exists`, which is another platform gap.
4. **LOW (son, opu). No path to an admin at all.** `is_admin` can only be set with the service role. A non-developer owner can never use the notice feature. son `schema.sql:10` and opu `:12-13` are secure by default but leave the feature unreachable.
5. **LOW (gem). Raw Postgres/Auth error messages shown to users.**
   - `login.tsx:36`
   - `create-post.tsx:41`
   - `post/[id].tsx:75`

   This leaks internals such as policy names and constraint names.
6. **INFO (all three). No membership boundary.** Any account on the shared pool can sign up and post. Moot today because nobody sees anyone else's posts, but it becomes the main issue as soon as reads are opened.

## Defects per app

**son**
- `lib/auth.tsx:72-77`: the profile insert result's error is ignored. If it fails, `profile` stays null with no message, and `isAdmin` silently stays false.
- `post/[id].tsx:41-46,66`: one `error` state holds load errors, validation errors and action errors. A comment-validation message replaces a load error, and vice versa.
- `index.tsx:28`: the comment-count query error is ignored (it also fetches every comment row to count them, which is O(all comments)).
- `post/[id].tsx:127`: the author label for non-owners is the literal "작성자". No other names can be shown.
- `compose.tsx:62`: editing a post doesn't confirm the user is the owner client-side. RLS catches it, but the error text is generic.
- No comment editing (comment deletion exists).

**gem**
- `index.tsx:22-35`: no loading state (an empty list flashes "아직 게시물이 없습니다" before data arrives) and no visible error.
- No edit or delete for posts or comments anywhere, although the policies exist.
- `schema.sql:9`: the self-promotion policy (above).
- No display name at sign-up. No author shown anywhere.
- `post/[id].tsx:51-53`: `useEffect` instead of focus refresh, and no pull-to-refresh on the detail screen.
- `lib/AuthContext.tsx:43-70`: `fetchProfile` runs on every auth event (including TOKEN_REFRESHED). Non-PGRST116 errors leave `profile` null silently.
- `login.tsx:20,33`: the email isn't trimmed. No client password-length check.
- Generic styling (`#007AFF`), and the logout row sits outside the header.

**opu**
- `post/[id].tsx:245,333` plus `api.ts:103-108`: admin moderation UI on others' content can never work under owner-only RLS (dead code). If it were reached, `.single()` on 0 updated rows throws a generic error.
- `index.tsx:150`, `post/[id].tsx:258,343`: non-owners appear as "회원". This is honest given RLS, but it isn't a board.
- `api.ts:77`: fetches all comment rows to count them (same pattern as son).
- `schema.sql:33`: the index leads with `user_id`, which suits owner-only reads. It would need to change if reads are opened.
- Otherwise solid:
  - Centralized API layer (`lib/api.ts`)
  - Korean error mapping (`api.ts:9-28`)
  - DB CHECK constraints mirrored client-side (`compose.tsx:84-91`)
  - Confirm-before-delete
  - Focus-refresh
  - Safe-area insets

## Ratings (1-5)

| | son | gem | opu |
|---|---|---|---|
| Code quality | 4 | 2 | 4.5 |
| UI completeness | 4 | 2 | 5 |
| Fidelity to the user's request | 1.5 (looks right, shares nothing) | 1 | 1.5 (same, plus dead admin moderation) |

## Which to ship

**None, as a "club board".** All three fail the defining requirement (members see each other's posts) because of the platform's owner-only RLS rule. Shipping any of them would give the user a board where nobody sees anyone else's posts. The correct outcome was for the pipeline to tell the user this before generating anything.

If the platform adds a scoped-sharing primitive and regenerates, **opu** is the best base: the most complete UI and states, a correct profile guard (`schema.sql:13`), and a clean API layer. son is a close second. gem is behind on both security (`schema.sql:9`) and completeness.
