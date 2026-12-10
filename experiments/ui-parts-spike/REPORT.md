# UI parts spike: report (2026-12-10)

> **현재 상태 (2026-12-11)** — 실험 기록이다. 실제 UI 키트는 이 실험을 바탕으로 `app-template/src/ui/`에 만들어졌다 (부품 55개, 분위기 14개, 커밋 `34444f3`, `866f816`). 이 폴더는 생성 과정에서 쓰지 않는다.

Written down by the lead session from the spike agent's replies. "Seen" = observed in the spike; "inferred" = not observed.

## Unfinished or failed

- **Native not verified (seen).** An iOS simulator and a cached Expo Go exist, but the "Open in Expo Go?" dialog could not be tapped by script (no accessibility permission). No native screenshot, no native parity claim. `expo export -p ios` compiles (3945 modules, 6.7 MB Hermes bundle).
- **`tsc --noEmit` crashes (seen)** with "Maximum call stack size exceeded" on TypeScript 6.0 after the preview and screen-JSON edits. Cause not found.
- **No taps tested.** Stepper and order button were not clicked; the bottom sheet was opened only by a URL-hash trigger.
- **Render timing is not representative** (localhost, headless Chrome, one machine).

## Findings

1. **One token set restyles every part (seen).** `src/tokens.tsx` feeds Paper, our own parts, the calendar, the sheet and the icons. Three moods (Cozy / Clean / Sharp), each light and dark; the six screenshots in `shots/` differ clearly in every part.
2. **Web renders the same code (seen)** at 390px. Differences: shadows needed `boxShadow` on web; calendar arrows are PNG assets; mood chips wrap in Cozy because of its padding.
3. **The iframe preview works (seen).** `preview.html` embeds `dist/index.html`; mood, scheme and a JSON screen arrive by `postMessage` or URL hash and re-render without reload. Static export 4.9 MB JS (841 KB gzip). Ready about 95–200 ms after the host page loaded. Hosting under a sub-path needs `experiments.baseUrl`.
4. **Native modules (inferred).** Paper and calendars are JS-only; the bottom sheet needs reanimated and gesture-handler, lucide needs svg; all three are already in the template. Expo Go compatibility unconfirmed without a native run.

## Effort per part (approximate; all code took about 15 minutes of agent time)

| Part | Source | Lines | Awkward |
|---|---|---|---|
| Button, input | react-native-paper 5.15.5 (MIT) | 36 | Own MD3 theme; radius multiplied per component, overridden directly. No density concept. |
| Menu card, stepper, cart bar | ours | 47 | None. Easiest. |
| Calendar | react-native-calendars 1.1314 | 24 | Theme keys cover colours only; radius needed a stylesheet override; theme change needs a remount. |
| Bottom sheet | @gorhom/bottom-sheet 5.2.14 | 20 | Styled through style props; web needs the Reanimated setup. |
| Icons | lucide-react-native 1.89 | ~0 | Colour and stroke per use. |

**Estimate for about 30 parts (inferred):** about 20 working days including web and native testing — 15 simple primitives at 0.3 day, 8 composed parts at 0.7 day, 7 library-adapted parts at 1.5 days. Assumes the token API is frozen first.

## Licences

Everything MIT, ISC, Apache-2.0 or BSD-3. Flag: `xdate` 0.8.3 is "MIT OR GPL-2.0" (dual; confirm MIT can be selected).

## Risks (inferred unless marked)

- Bundle size: 4.9 MB web, 6.7 MB Hermes for one screen (seen).
- Library theme systems fight the tokens; the bridge is most of the cost.
- For the generating model, one `useTokens()` plus our own wrappers is easier than each library's theme keys.
- Native not run.
- Hosting the preview needs a `baseUrl` and a versioned message format.

## Machine-readable part information

- Seen: llms.txt for Paper, lucide, gluestack (screen patterns) and Tamagui (full docs); typed props via `.d.ts` for Paper, calendars, the gorhom sheet and lucide; react-native-reusables has a shadcn-style registry, one MDX file per component and a CLI; a gluestack MCP server exists but serves screens (API key, limited free tier), not part definitions.
- Not found: llms.txt for gorhom or reusables; any component MCP server.
- Our own catalogue: one record per part (name, plain-words purpose, variants, props, sheet item kinds it draws, tokens it reads, do/don't). Props and examples can be derived automatically (roughly 40–50 %, inferred); the rest is written by us.

## Recommendation

- One token context as the backbone, as built.
- Our own wrappers bridging to libraries; simple parts written from scratch.
- Next step before committing to this: a native run in Expo Go, which needs one human tap on the open dialog.

## Follow-up: three ways to make simple parts (2026-12-10)

Button, input, card, list row made three ways; web only, no taps or native. Screenshots: `shots/compare-<mood>-<light|dark>.png`.

| | A: override a finished kit (Paper) | B: skeleton source (reusables + Uniwind/Tailwind 4) | C: own parts on RN primitives |
|---|---|---|---|
| Lines | 51 | 293 copied + ~25 glue | 78 |
| Dependencies | Paper | +6 packages | none |
| Web bundle | baseline 4.92 MB | +225 KB (+4.6 %) + 25 KB CSS | +0 |
| Fought the tokens | MD3 roundness multipliers; no density | everything is a class string; tokens pushed into CSS variables at runtime; primary colour, shadows, weights did not follow | nothing |
| 3 moods × light/dark | correct | partly (primary colour stays default blue; cause not found) | correct |
| Behaviour / accessibility | good (mature kit) | reasonable (web only) | written by us; needs native testing |
| For a generating model | kit-specific props | class strings | one import, a few plain props |

- `@rn-primitives` has no button/input/card/row, only complex parts (dialog, select, tabs). Tamagui was not built.
- `tsc --noEmit` overflow fixed (seen): `dist/` was being type-checked because Expo's base tsconfig sets `allowJs`; excluding `dist` and `node_modules` fixes it.
- Licences: MIT, except class-variance-authority (Apache-2.0); `lightningcss` is MPL-2.0 (build dependency; whether it ships in the app was not checked).
- Agent's recommendation: C for simple parts with reusables as a reference for roles and states; libraries inside our wrappers for complex parts (calendar, bottom sheet). B was tried with one stack only and one unexplained failure, so "B does not work" is not established — only that it cost more here.
