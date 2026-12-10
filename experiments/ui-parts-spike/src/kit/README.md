# UI kit (batch one, experiment)

> **기록 문서 (2026-12-11 표시)** — 실험용 키트다. 실제 키트는 `app-template/src/ui/`에 있다.

Parts for apps the AI generates. Plain React Native primitives, one token context, no new packages. Calendar and Sheet wrap libraries behind our own props.

- Read `catalog.json` (generated) for every part: purpose, props with types and defaults, variants, states, tokens read, do and don't, one example.
- Tokens: `tokens.ts` (API, documented at the top), `moods.ts` (the only file with colours; a mood is one object), `TokenProvider.tsx`.
- Rules for generated code: use kit parts, never raw `View`/`Text`/`Pressable`; no colour or size literals (read `useTokens()`); every list is a `<List>`.

Commands (run in `experiments/ui-parts-spike/`):

```
node --no-warnings scripts/kit-check.mjs     # no colour literals, Pressables have roles, contrast for every mood x scheme
node --no-warnings scripts/kit-catalog.mjs   # rebuilds src/kit/catalog.json from the source + src/kit/catalog.meta.mjs
npx tsc --noEmit
npx expo export -p web && node scripts/kit-shots.mjs   # screenshots (shots/kit-*.png), 44 pt and clipped-text measurement, real clicks
```

Web views: open the export with a hash, e.g. `dist/index.html#kit=gallery&mood=cozy&scheme=dark&density=compact`. `kit=` is `gallery`, `cafe`, `board` or `board-form`.

Native is not verified. Most likely to differ: shadows (iOS `shadow*` vs Android `elevation`), focus rings (web only), keyboard avoidance in `Screen`, the bottom sheet's gestures, fonts and Korean line breaking (no `word-break: keep-all` on native).
