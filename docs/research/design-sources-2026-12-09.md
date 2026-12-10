# Open sources for app design example styles (read 2026-12-09; not legal advice)

> **기록 문서 (2026-12-11 표시)** — 2026-12-09 조사다. 지금 UI 키트는 Pretendard 글꼴을 쓴다 (`app-template/src/ui/README.md`).
"Read" = seen on the page/API/file. "Inferred" = my conclusion.

## 1. Component kits
| Kit | Licence | Last npm release | Notes |
|---|---|---|---|
| React Native Paper | MIT (LICENSE.md, read) | 5.15.5, 2026-11-16 | Material 3; active (pushed 2026-12-06) |
| gluestack-ui | npm 5.0.3 says MIT; repo root has no LICENSE (404; GitHub API detects none) | 5.0.3, 2026-06-25 | licence file unclear; old @gluestack-ui/themed is ISC, last 2025-04 |
| Tamagui | MIT (LICENSE, read) | 3.3.3, 2026-11-13 | web + native |
| NativeWind | MIT (npm) | 4.2.7, 2026-09-14 | styling layer |
| react-native-reusables | MIT (LICENSE, read) | not checked | NativeWind-based, copy-in |
| NativeWindUI | free parts MIT; paid parts/templates: no redistribution, no competing product (LICENSE, read) | repo last push 2025-10-09 | avoid paid parts |
| RN Elements | MIT (read) | 5.0.0, 2026-01-19 | slow cadence |
| UI Kitten | MIT (read) | 6.2.1, 2026-10-06 | Eva design system |
| Shopify Restyle | MIT (GitHub API) | 2.4.5, 2025-03-19 | theming lib |
| @expo/ui | MIT (npm) | 58.1.1, 2026-12-08 | wraps native controls |
| react-native-web | MIT (npm) | 0.21.4, 2026-10-08 | browser layer |

MIT allows commercial use and modification; condition is to keep the copyright and licence notice.
Unverified: each kit's documented Expo compatibility and web support (docs not read). Inferred: Paper, Tamagui, gluestack, NativeWind, RNEUI are commonly run on web; confirm per kit.

## 2. Design references, icons, fonts
| Item | Finding | Status |
|---|---|---|
| Material Symbols / MD Icons | Apache 2.0 (README) | read |
| Lucide | ISC; lucide-react-native 1.89.0, 2026-12-08 | read |
| Phosphor | MIT; phosphor-react-native 3.0.6, 2026-04-23 | read |
| Tabler | MIT; @tabler/icons-react-native 3.56.0, 2026-12-07 | read |
| Ionicons | MIT; @expo/vector-icons 15.1.1, 2026-02-23 | read |
| Radix Colors | MIT | read |
| Open Color | MIT | read |
| Tailwind palette | not checked | unverified |
| Pretendard | LICENSE file is an aggregate of notices (Pretendard, Source, Inter, M PLUS); licence body not read | partly read |
| SUIT | SIL OFL 1.1, reserved name "SUIT" | read |
| Noto CJK Sans | SIL OFL 1.1 (noto-cjk Sans/LICENSE) | read |
| Spoqa Han Sans Neo | header lists reserved font names (OFL pattern); licence name not read | inferred |
| Gmarket Sans | corp.gmarket.com/fonts says anyone may use it without constraints (Korean, paraphrased); no licence text read | read |

OFL fonts may be embedded in distributed apps; they cannot be sold on their own; modified copies cannot reuse the reserved name (my knowledge of the OFL, not a fresh read).
Apple Design Resources licence (2023-06-21 PDF): permits mock-ups only for software running on Apple platforms (search snippet; PDF text did not extract). For an Expo/Android-capable product, treat Apple kits and SF Symbols as unusable. SF Symbols' own terms not confirmed.

## 3. Figma Community files
- Free files: CC BY 4.0; may be shared and adapted for any purpose incl. commercial; credit required; creators may add extra licences, so check each file. (help.figma.com/hc/en-us/articles/360042296374, read)
- Paid files: Community Paid Resource License; no resale or redistribution (same page).
- Inferred: re-implementing token values and layouts from a CC BY file is workable with credit. Not safe: shipping the file's artwork/illustrations, or files whose creator added extra terms.

## 4. Legal cautions
- Envato Regular licence bars redistributing an item "in a tool or template" (themeforest.net/licenses/regular, via search summary only). Elements is stricter (help.elements.envato.com/hc/en-us/articles/360000628966). A builder presenting purchased templates to its users is the redistribution case. Full text not read.
- Not safe (inferred from general copyright/trademark principles, no authoritative source read): copying a specific commercial app's look, logo or illustrations; Dribbble/Behance shots (no reuse licence unless the author states one); paid marketplace templates.
- Colour values and spacing numbers are weak copyright targets, but a close copy of one app's whole look can still be a risk. Lawyer review before launch.

## 5. Recommendation
| Need | Safest starting points | Avoid |
|---|---|---|
| (a) Component base | React Native Paper (MIT, active, M3); Tamagui or react-native-reusables as alternatives | NativeWindUI paid parts; gluestack until licence file confirmed |
| (b) Icons | Lucide default; Phosphor or Tabler for variety | SF Symbols |
| (c) Korean fonts | Pretendard, SUIT, Noto Sans KR (OFL family); check Pretendard licence body before bundling | fonts with unread licence text |
| (d) Style variety | Own token sets from Radix Colors / Open Color; CC BY Figma files only with credit | Dribbble/Behance, paid kits, Apple resources |

Use "inspired by" generic design languages (Material-like, iOS-like, editorial), not named-app clones.

## Unverified list
1. Pretendard and Spoqa licence bodies.
2. Material 3 guidelines licence (material.io needs JavaScript; search hints at Creative Commons).
3. Official M3 Figma kit licence.
4. SF Symbols terms; whether HIG-style imitation is allowed off Apple platforms.
5. Each kit's Expo and web docs.
6. Tailwind palette licence.
7. Full Envato licence text.
8. Apple PDF text (only the search snippet seen).
