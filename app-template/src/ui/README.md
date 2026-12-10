# UI kit (platform-owned)

Every generated app is composed from these parts: `import { Screen, List, Button, ... } from '@/ui'`.
The platform copies this folder and `assets/ui/` into each project (generator/lib/scaffold.js `syncPlatformSetup`)
and drops any model write into it (`filterPlatformFiles`). The generation prompt describes it from `catalog.json`
(generator/lib/ui-kit.js).

- `moods.ts`: 14 moods x light/dark; the only file with colour literals. A mood sets colours, radius scale, surface
  style (flat / hairline / soft / lifted), button shape, heading weight and size, density, list style and a layout hint.
- `tokens.ts`, `context.ts`, `TokenProvider.tsx`: tokens, the font (Pretendard, OFL, `assets/ui/Pretendard-LICENSE.txt`;
  system font if loading fails), the react-native-paper theme bridge (`paper.ts`), toasts.
- Parts: `Layout`, `Text`, `Buttons`, `Forms`, `Display`, `Extras`, `Overlays`, `Nav`, `Calendar`.
- `examples.tsx`: example screens and the preview app (`KitPreview`); `photos.ts`: sample photos (`assets/ui/CREDITS.md`).
- `catalog.json` / `moods.catalog.json`: generated, do not edit.

Commands (in generator/):

```
node --no-warnings scripts/ui-kit-check.mjs      # colour literals, roles, contrast and chart palette for every mood x scheme
node --no-warnings scripts/ui-kit-catalog.mjs    # rebuild catalog.json + moods.catalog.json (--check: fail when stale)
node scripts/ui-kit-preview.js export            # web preview -> platform/public/kit-preview/#screen=home&mood=travel&scheme=dark
node scripts/ui-kit-preview.js start 8099        # Expo Go / simulator
```
