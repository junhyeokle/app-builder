# C. 노을 (sunset) direction

> **현재 상태 (2026-12-11)** — 시안이다. 실제 플랫폼 화면에는 적용하지 않았다. 3안 중 하나를 고르는 것은 결정이 필요한 일이다 ([docs/STATUS.md](../../../STATUS.md)).

Static mock-up only. Open `landing.html`, `home.html`, `workspace.html` in a browser. The 노을/밤 switch in each top bar changes the sky, and the choice is remembered. Adding `?sky=night` to the address also works, and so does `?state=talk|sheet|build|built|dash` on the workspace.
The pages are built from `_src/`: edit those files, then run `node _src/build.mjs`, which inlines the shared CSS and scene into each page.

## The look, in words

Sources: press and fan analysis of the reference trailers and key art (Creative Bloq, Pixune, Gfinity, frame-by-frame write-ups). Nothing was copied or downloaded. What makes the look:

- **Magic-hour coastal light.** The sky goes from violet at the top through magenta and hot pink to coral, with a gold band at the horizon. The palette is pink, coral and teal, taken from Miami art-deco beachfront colour and then pushed through synthwave.
- **Bloom and haze.** The sun is a soft disc with a big glow around it. Horizontal haze lies on the water and long cloud streaks are lit from below.
- **Silhouettes.** Palms in the foreground, an art-deco skyline across the bay, the city reflected in the water, and neon signs that only really show at dusk.
- **Film-poster framing.** Full-bleed image, a huge heavy condensed title near the bottom, very little chrome, and small credit-style text set apart from the title.
- **Grain.** Photographic noise that keeps the gradients from looking like flat vectors.

## Tokens

```css
/* reading surfaces (same in both skies) */
--panel:#171229; --panel-2:#211a38; --panel-3:#2c2348; --line:#8576ad;
--ink:#f6f1ff /*16.4:1*/; --ink-2:#cfc4e4 /*11:1*/; --ink-3:#a99cc4 /*7.1:1*/;
--sun:#ffc65c (primary button, text #24102a 11.4:1); --pink:#ff6b9e (AI marks 6.8:1);
--teal:#48e3d2 (on / ok 11.4:1); --coral:#ff8a6b (failure 7.9:1); --focus:#fff1a8;
/* 노을 sky */ --sky0:#1a1440 --sky1:#4b1f6b --sky2:#c23a78 --sky3:#ff6168 --sky4:#ffb072
--sun-core:#fff6d8 --sun-edge:#ff8a55 --water0:#ff9a6e --water2:#160f33 --palm:#13081c
/* 밤 sky */  --sky0:#02051a --sky2:#161452 --sky4:#a4227c --neon-a:#ff2bd6 --neon-b:#22e6ff
--f-display:'Black Han Sans'  /* titles, tight -0.03em, poster weight */
--f-num:'Anton'               /* timer, counts, wordmark: condensed and tall */
--f-body:'IBM Plex Sans KR'   /* everything you read: 400/600, 15-17px, line-height 1.6 */
```

Contrast figures are measured against `--panel`. Body text is never set directly on the scenery. Text that does sit on the scenery is large display type with a scrim or shadow behind it, or sits on a ≥55% frosted chip.

## How the scenery is made (`_src/scene.js`)

One inline SVG, 1600×900, drawn with `slice` so it always fills the window. The layout is recomputed for the part that is actually visible, so on a phone the sun, palms and moon move into frame. Layers, from back to front:

1. Sky gradient.
2. Stars and moon (night only).
3. A screen-blended bloom, and the sun disc clipped at the horizon.
4. Blurred cloud streaks with lit undersides.
5. A far skyline in haze colour.
6. A near art-deco skyline, generated from a seed, with stepped tops, about 1,000 window rects and glowing neon signs.
7. A water gradient, the city mirrored and blurred into it, a shimmering sun path, and neon smears on the water.
8. Horizon haze.
9. Four procedural palms: a tapered curved trunk, and fronds whose leaflets hang under gravity.

On top sit an SVG-noise grain layer (`overlay`) and a vignette. All colours are CSS variables, so 노을 and 밤 only swap variables, and the change fades over 1.2 seconds.

Mouse parallax is under 40px, and on the landing page the scene also moves slightly as you scroll. All of this is off under `prefers-reduced-motion`.

**The build wait is the sunset.** `Scene.setProgress(p)` lowers the sun and turns on city windows one by one as the build moves forward. Over 5 minutes the screen goes from golden hour to lit city. A **목업: 빨리 감기** button lets you see the whole sunset in about 15 seconds.

## Where it helps, where it hurts

**Helps:**
- The landing has a real identity before login.
- The 4–6 minute build becomes something worth watching. It shows the stage, the elapsed time, what is being made right now, and that closing the tab is safe.
- The product stops looking like a developer tool once the app exists.
- Dark panels give high contrast, which fixes audit item 10.
- The phone layout uses a 대화/작업 tab pair.

**Hurts:**
- **Mood clash.** A dark, cinematic frame around a bright pastel app preview can fight the creator's own chosen mood.
- **Not neutral.** Dark mode only. Some creators will find it loud for a tool they use every day.
- **Long sessions.** Neon and bloom are tiring over hours.
- **Cost.** About 1,000 SVG nodes behind the work area, plus a large backdrop blur. This needs testing on low-end Android.
- **Genre fit.** The look suggests nightlife and games, which is not a natural fit for serious business apps.
- **Font size.** Black Han Sans is a large download for Korean, and it looks blocky below about 24px. It is used only for titles here.

## Dialling it down

1. **Calmer tool (recommended if the owner likes the mood):**
   - Keep the full scene on the landing page and the build screen.
   - The workspace already dims the scene behind the 설계서 and dashboard states. Make that dimming stronger, to about 70%, and stop the parallax there.
   - Show the scene on home only as the hero band.
2. **Quiet:** use the scene on the landing page and the build screen only. Everywhere else, use the solid `--panel` colours with a single thin sunset gradient line under the top bar as the brand cue.
3. **Calmest:** drop 밤 and make 노을 a static, pre-rendered gradient without grain. Keep the type and the dark panels.
