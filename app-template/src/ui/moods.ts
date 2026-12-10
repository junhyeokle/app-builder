// MOOD DATA: the only file in src/ui that contains colour literals. A mood is one object.
// Moods differ in more than colour: radius scale, surface style (flat / hairline / soft / lifted), button shape,
// heading weight and size, letter spacing, density, list style and a layout hint the screens follow.
// Colour sources: public design write-ups (awesome-design-md) used as raw material only - no brand names, logos or
// fonts, and every primary hue is shifted away from the original brand colour. Check: node scripts/ui-kit-check.mjs
export type Palette = {
  bg: string; surface: string; surfaceAlt: string;
  text: string; textMuted: string;
  primary: string; onPrimary: string;
  danger: string; onDanger: string;
  success: string; warning: string;
  /** Outline of controls (inputs, switches, tags). Reaches 3:1 on bg and surface. */
  border: string;
  /** Decorative separators and card edges. No contrast requirement. */
  hairline: string;
  focus: string;
  /** Scrim behind dialogs and sheets. */
  overlay: string;
  shadow: string;
  /** Emphasis surface (one per screen) and the text on it (4.5:1). */
  inverse: string; onInverse: string;
  /** Four soft tints for picture slots with no photo and for tinted tiles: bg pale, fg the drawing on it. */
  media: [MediaTint, MediaTint, MediaTint, MediaTint];
};
export type MediaTint = { bg: string; fg: string };

/** flat: no shadows, bold 2px outlines. hairline: no shadows, 1px hairline edges. soft: hairline edge + light shadow. lifted: no edge, floating shadow. */
export type SurfaceStyle = 'flat' | 'hairline' | 'soft' | 'lifted';

export type MoodLayout = {
  /** large: overline + big title; compact: small title bar; hero: tinted top block with big title. */
  header: 'large' | 'compact' | 'hero';
  /** How a collection of things is shown: list = rows; grid = 2-column picture cards; carousel = sideways-scrolling picture cards then rows. */
  collection: 'list' | 'grid' | 'carousel';
  /** The one emphasis element of a home screen: inverse = dark FeatureCard; tinted = pale tinted tile; photo = large picture card. */
  emphasis: 'inverse' | 'tinted' | 'photo';
};

export type Mood = {
  /** Korean name shown to people. */
  name: string;
  /** English name. */
  en: string;
  /** One line: what it looks like and what it suits. */
  character: string;
  light: Palette;
  dark: Palette;
  radius: { sm: number; md: number; lg: number; pill: number };
  /** Multiplier on the spacing scale (before density). */
  spaceScale: number;
  surface: SurfaceStyle;
  /** Shape of buttons. */
  button: 'pill' | 'rounded' | 'square';
  headingWeight: '400' | '600' | '700' | '800';
  /** Font size of the screen title (display); title steps follow. */
  displaySize: number;
  titleSize: number;
  /** Letter spacing of display text. */
  tracking: number;
  /** Default density; TokenProvider's density prop overrides it. */
  density: 'compact' | 'comfortable';
  /** rows = rows on the background with hairlines; cards = each item its own card; inset = rows grouped in one rounded block. */
  list: 'rows' | 'cards' | 'inset';
  layout: MoodLayout;
  /** Looks best in this scheme when the app does not choose one. */
  preferredScheme?: 'light' | 'dark';
};

export const MOODS = {
  clean: {
    name: "깔끔한 기본", en: "Clean",
    character: "차가운 회색 바탕에 파란 포인트 하나. 무난하고 단정한 일상 앱",
    light: {
      bg: "#F6F7F9", surface: "#FFFFFF", surfaceAlt: "#EBEEF3",
      text: "#0F172A", textMuted: "#5B5F68",
      primary: "#2D5BE3", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1B8138", warning: "#B26A00",
      border: "#868A95", hairline: "#E0E1E3", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#090E19",
      inverse: "#131F40", onInverse: "#F6F7F9",
      media: [{ bg: "#DAE0F1", fg: "#3B539B" }, { bg: "#E4DAF1", fg: "#633B9B" }, { bg: "#F1DCDA", fg: "#9B433B" }, { bg: "#E7F1DA", fg: "#688C35" }],
    },
    dark: {
      bg: "#0C111B", surface: "#141B28", surfaceAlt: "#1E2736",
      text: "#F1F5F9", textMuted: "#969AA1",
      primary: "#7AA2FF", onPrimary: "#161D2E",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#73787F", hairline: "#373E49", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#324262", onInverse: "#F1F5F9",
      media: [{ bg: "#262E40", fg: "#90A8DF" }, { bg: "#302640", fg: "#AD90DF" }, { bg: "#402726", fg: "#DF9390" }, { bg: "#364026", fg: "#C2DF90" }],
    },
    radius: { sm: 6, md: 10, lg: 14, pill: 999 }, spaceScale: 1,
    surface: "soft", button: "rounded", headingWeight: "700", displaySize: 30, titleSize: 20, tracking: -0.4,
    density: "comfortable", list: "rows", layout: { header: "large", collection: "list", emphasis: "inverse" },
  },
  cozy: {
    name: "포근한 카페풍", en: "Cozy cafe",
    character: "따뜻한 베이지와 테라코타. 동네 카페, 베이커리, 레시피",
    light: {
      bg: "#FAF6F0", surface: "#FFFFFF", surfaceAlt: "#F1EAE0",
      text: "#2B2118", textMuted: "#67615B",
      primary: "#B4532A", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1A7D37", warning: "#B26A00",
      border: "#918981", hairline: "#E3E2E1", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#1A140E",
      inverse: "#2B1B12", onInverse: "#FBEFE0",
      media: [{ bg: "#F1E1DA", fg: "#9B583B" }, { bg: "#F1F0DA", fg: "#858233" }, { bg: "#DAF1E8", fg: "#358C6D" }, { bg: "#DADBF1", fg: "#3B3E9B" }],
    },
    dark: {
      bg: "#17120E", surface: "#211A15", surfaceAlt: "#2C241D",
      text: "#F5EADD", textMuted: "#A69E97",
      primary: "#E8895A", onPrimary: "#2A1910",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#7B736B", hairline: "#433B35", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#3A2A20", onInverse: "#FBEFE0",
      media: [{ bg: "#402F26", fg: "#DFAA90" }, { bg: "#404026", fg: "#DFDF90" }, { bg: "#264037", fg: "#90DFC5" }, { bg: "#262640", fg: "#9091DF" }],
    },
    radius: { sm: 8, md: 14, lg: 20, pill: 999 }, spaceScale: 1,
    surface: "soft", button: "rounded", headingWeight: "700", displaySize: 30, titleSize: 20, tracking: -0.4,
    density: "comfortable", list: "rows", layout: { header: "large", collection: "list", emphasis: "inverse" },
  },
  sharp: {
    name: "또렷한 흑백", en: "Ink and paper",
    character: "모서리 없는 굵은 선과 검정 글자, 초록 포인트. 기록, 체크리스트, 도구",
    light: {
      bg: "#F4F4EF", surface: "#FFFFFF", surfaceAlt: "#E7E7DF",
      text: "#0A0A0A", textMuted: "#646462",
      primary: "#137A38", onPrimary: "#FFFFFF",
      danger: "#C22727", onDanger: "#FFFFFF", success: "#1A7D37", warning: "#B26A00",
      border: "#888885", hairline: "#0A0A0A", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#060606",
      inverse: "#0A0A0A", onInverse: "#F4F4EF",
      media: [{ bg: "#DAF1E2", fg: "#379057" }, { bg: "#DAF0F1", fg: "#358A8C" }, { bg: "#EADAF1", fg: "#7E3B9B" }, { bg: "#F1DBDA", fg: "#9B3D3B" }],
    },
    dark: {
      bg: "#0A0A0A", surface: "#111111", surfaceAlt: "#1D1D1D",
      text: "#F4F4F5", textMuted: "#A9A9A9",
      primary: "#4ADE80", onPrimary: "#0D2817",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#737374", hairline: "#F4F4F5", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#F4F4F5", onInverse: "#0A0A0A",
      media: [{ bg: "#264030", fg: "#90DFAD" }, { bg: "#263F40", fg: "#90DCDF" }, { bg: "#382640", fg: "#C790DF" }, { bg: "#402726", fg: "#DF9390" }],
    },
    radius: { sm: 0, md: 0, lg: 0, pill: 0 }, spaceScale: 1,
    surface: "flat", button: "square", headingWeight: "800", displaySize: 30, titleSize: 20, tracking: -0.4,
    density: "comfortable", list: "rows", layout: { header: "large", collection: "list", emphasis: "inverse" },
  },
  travel: {
    name: "따뜻한 여행풍", en: "Warm travel",
    character: "흰 바탕에 큰 사진 카드, 산호색 포인트, 부드러운 그림자. 숙소, 여행, 체험 예약",
    light: {
      bg: "#FFFFFF", surface: "#FFFFFF", surfaceAlt: "#F4F2F0",
      text: "#222222", textMuted: "#606060",
      primary: "#D63A20", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1C863A", warning: "#B26A00",
      border: "#8F8F8F", hairline: "#E8E6E3", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#141414",
      inverse: "#382522", onInverse: "#FFFFFF",
      media: [{ bg: "#F1DDDA", fg: "#9B493B" }, { bg: "#F1EDDA", fg: "#907F37" }, { bg: "#DAF1E5", fg: "#379061" }, { bg: "#DADEF1", fg: "#3B4D9B" }],
    },
    dark: {
      bg: "#121110", surface: "#1C1A19", surfaceAlt: "#272422",
      text: "#F5F2EF", textMuted: "#9D9C99",
      primary: "#FF7A5C", onPrimary: "#2E1611",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#787674", hairline: "#3F3D3B", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#57372F", onInverse: "#F5F2EF",
      media: [{ bg: "#402B26", fg: "#DF9F90" }, { bg: "#403C26", fg: "#DFD390" }, { bg: "#264033", fg: "#90DFB9" }, { bg: "#262A40", fg: "#909CDF" }],
    },
    radius: { sm: 8, md: 12, lg: 18, pill: 999 }, spaceScale: 1.05,
    surface: "lifted", button: "rounded", headingWeight: "700", displaySize: 26, titleSize: 19, tracking: -0.3,
    density: "comfortable", list: "cards", layout: { header: "compact", collection: "carousel", emphasis: "photo" },
  },
  finance: {
    name: "단정한 금융풍", en: "Precise finance",
    character: "남색 글자, 얇은 제목, 가는 선, 숫자 정렬. 가계부, 자산, 정산",
    light: {
      bg: "#F5F8FB", surface: "#FFFFFF", surfaceAlt: "#E9EEF4",
      text: "#0F2742", textMuted: "#55616E",
      primary: "#3550E0", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1B8138", warning: "#B26A00",
      border: "#808D9D", hairline: "#E1E7EE", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#091728",
      inverse: "#142C55", onInverse: "#F5F8FB",
      media: [{ bg: "#DADEF1", fg: "#3B4A9B" }, { bg: "#E6DAF1", fg: "#6C3B9B" }, { bg: "#F1DEDA", fg: "#9B4C3B" }, { bg: "#E5F1DA", fg: "#608C35" }],
    },
    dark: {
      bg: "#0A1424", surface: "#111E33", surfaceAlt: "#1A2A44",
      text: "#EEF3FA", textMuted: "#9198A2",
      primary: "#8EA2FF", onPrimary: "#1A1D2E",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#717884", hairline: "#344053", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#34446D", onInverse: "#EEF3FA",
      media: [{ bg: "#262B40", fg: "#909EDF" }, { bg: "#332640", fg: "#B790DF" }, { bg: "#402A26", fg: "#DF9D90" }, { bg: "#334026", fg: "#B8DF90" }],
    },
    radius: { sm: 4, md: 8, lg: 12, pill: 999 }, spaceScale: 1,
    surface: "hairline", button: "rounded", headingWeight: "600", displaySize: 32, titleSize: 20, tracking: -0.8,
    density: "compact", list: "inset", layout: { header: "large", collection: "list", emphasis: "tinted" },
  },
  tool: {
    name: "차분한 작업 도구풍", en: "Quiet tool",
    character: "어두운 패널과 보라 포인트, 촘촘한 행. 할 일, 프로젝트, 개발 도구 (어두운 화면 추천)",
    light: {
      bg: "#F7F7F8", surface: "#FFFFFF", surfaceAlt: "#EEEEF1",
      text: "#141518", textMuted: "#5C5D5F",
      primary: "#6A55D4", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1B8138", warning: "#B26A00",
      border: "#89898B", hairline: "#E4E4E8", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#0C0D0E",
      inverse: "#1E1D2F", onInverse: "#F7F7F8",
      media: [{ bg: "#DEDAF1", fg: "#4B3B9B" }, { bg: "#EDDAF1", fg: "#8B3B9B" }, { bg: "#F1E5DA", fg: "#9B6B3B" }, { bg: "#DEF1DA", fg: "#469037" }],
    },
    dark: {
      bg: "#08090A", surface: "#111214", surfaceAlt: "#1A1B1E",
      text: "#F2F3F4", textMuted: "#939495",
      primary: "#A799FF", onPrimary: "#1E1C2E",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#717273", hairline: "#25272B", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#393750", onInverse: "#F2F3F4",
      media: [{ bg: "#2A2640", fg: "#9B90DF" }, { bg: "#3B2640", fg: "#CF90DF" }, { bg: "#403226", fg: "#DFB590" }, { bg: "#2B4026", fg: "#A0DF90" }],
    },
    radius: { sm: 4, md: 6, lg: 10, pill: 999 }, spaceScale: 0.95,
    surface: "hairline", button: "rounded", headingWeight: "600", displaySize: 26, titleSize: 18, tracking: -0.5,
    density: "compact", list: "inset", layout: { header: "compact", collection: "list", emphasis: "tinted" }, preferredScheme: "dark",
  },
  editorial: {
    name: "잡지풍", en: "Editorial",
    character: "종이색 바탕, 아주 큰 검정 제목, 가는 구분선, 붉은 잉크 포인트. 글, 뉴스, 리뷰, 블로그",
    light: {
      bg: "#FBFAF7", surface: "#FFFFFF", surfaceAlt: "#F0EEE9",
      text: "#111111", textMuted: "#616160",
      primary: "#B42318", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1B8138", warning: "#B26A00",
      border: "#8D8C8B", hairline: "#DEDBD4", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#0A0A0A",
      inverse: "#111111", onInverse: "#FBFAF7",
      media: [{ bg: "#F1DCDA", fg: "#9B423B" }, { bg: "#F1EBDA", fg: "#947C38" }, { bg: "#DAF1E3", fg: "#37905B" }, { bg: "#DAE0F1", fg: "#3B549B" }],
    },
    dark: {
      bg: "#121211", surface: "#1A1A19", surfaceAlt: "#252523",
      text: "#F3F1EC", textMuted: "#9C9B98",
      primary: "#FF8A7A", onPrimary: "#2E1916",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#777674", hairline: "#3D3C3B", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#F3F1EC", onInverse: "#121211",
      media: [{ bg: "#402926", fg: "#DF9A90" }, { bg: "#403A26", fg: "#DFCE90" }, { bg: "#264032", fg: "#90DFB4" }, { bg: "#262C40", fg: "#90A1DF" }],
    },
    radius: { sm: 0, md: 2, lg: 4, pill: 999 }, spaceScale: 1.1,
    surface: "hairline", button: "square", headingWeight: "800", displaySize: 36, titleSize: 22, tracking: -1,
    density: "comfortable", list: "rows", layout: { header: "large", collection: "list", emphasis: "photo" },
  },
  playful: {
    name: "발랄한 놀이풍", en: "Playful",
    character: "쨍한 보라와 파스텔 타일, 아주 굵은 제목, 통통한 알약 버튼. 퀴즈, 습관, 게임, 학습",
    light: {
      bg: "#F7F5FF", surface: "#FFFFFF", surfaceAlt: "#ECE8FF",
      text: "#24213A", textMuted: "#5B5867",
      primary: "#6B4EFF", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1A7D37", warning: "#B26A00",
      border: "#8A889A", hairline: "#E3E2E5", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#161423",
      inverse: "#2D2652", onInverse: "#F7F5FF",
      media: [{ bg: "#D9D4F7", fg: "#3920B6" }, { bg: "#F1D4F7", fg: "#9D20B6" }, { bg: "#F7E5D4", fg: "#B66B20" }, { bg: "#DAF7D4", fg: "#2F931A" }],
    },
    dark: {
      bg: "#15122A", surface: "#1E1A38", surfaceAlt: "#2A2550",
      text: "#F3F0FF", textMuted: "#9693A6",
      primary: "#B3A3FF", onPrimary: "#201D2E",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#79768A", hairline: "#403C58", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#484177", onInverse: "#F3F0FF",
      media: [{ bg: "#282244", fg: "#9786EA" }, { bg: "#3E2244", fg: "#DA86EA" }, { bg: "#443322", fg: "#EAB886" }, { bg: "#284422", fg: "#96EA86" }],
    },
    radius: { sm: 12, md: 18, lg: 26, pill: 999 }, spaceScale: 1.05,
    surface: "soft", button: "pill", headingWeight: "800", displaySize: 32, titleSize: 22, tracking: -0.6,
    density: "comfortable", list: "cards", layout: { header: "hero", collection: "grid", emphasis: "tinted" },
  },
  fresh: {
    name: "싱그러운 건강풍", en: "Fresh",
    character: "연두빛 바탕에 잎사귀 초록, 묵직한 제목, 둥근 흰 카드. 운동, 식단, 건강 기록",
    light: {
      bg: "#EFF3EC", surface: "#FFFFFF", surfaceAlt: "#E1E8DC",
      text: "#132111", textMuted: "#5E665C",
      primary: "#2D7931", onPrimary: "#FFFFFF",
      danger: "#C22727", onDanger: "#FFFFFF", success: "#1A7D37", warning: "#B26A00",
      border: "#7F897C", hairline: "#DCE4D6", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#0B140A",
      inverse: "#163300", onInverse: "#D7F5C2",
      media: [{ bg: "#DAF1DB", fg: "#37903B" }, { bg: "#DAF1EA", fg: "#358C74" }, { bg: "#E3DAF1", fg: "#603B9B" }, { bg: "#F1DAE1", fg: "#9B3B56" }],
    },
    dark: {
      bg: "#0D140C", surface: "#152013", surfaceAlt: "#1F2C1C",
      text: "#ECF5E6", textMuted: "#A5ADA2",
      primary: "#9FE07A", onPrimary: "#1D2816",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#71796E", hairline: "#374235", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#2A4A1A", onInverse: "#E6FFD6",
      media: [{ bg: "#304026", fg: "#ADDF90" }, { bg: "#26402E", fg: "#90DFA8" }, { bg: "#262740", fg: "#9093DF" }, { bg: "#402638", fg: "#DF90C7" }],
    },
    radius: { sm: 10, md: 16, lg: 24, pill: 999 }, spaceScale: 1.05,
    surface: "soft", button: "pill", headingWeight: "800", displaySize: 32, titleSize: 21, tracking: -0.7,
    density: "comfortable", list: "cards", layout: { header: "hero", collection: "grid", emphasis: "inverse" },
  },
  luxe: {
    name: "고급 부티크풍", en: "Boutique",
    character: "색 없는 흑백, 각진 검정 버튼, 넉넉한 여백, 가벼운 제목. 패션, 소품, 갤러리",
    light: {
      bg: "#FFFFFF", surface: "#FFFFFF", surfaceAlt: "#F3F1EE",
      text: "#000000", textMuted: "#636363",
      primary: "#000000", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1C863A", warning: "#B26A00",
      border: "#8C8C8C", hairline: "#E2E0DC", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#000000",
      inverse: "#000000", onInverse: "#FFFFFF",
      media: [{ bg: "#E8E3E3", fg: "#746363" }, { bg: "#E8E6E3", fg: "#746E63" }, { bg: "#E3E8E5", fg: "#637468" }, { bg: "#E3E5E8", fg: "#636874" }],
    },
    dark: {
      bg: "#000000", surface: "#0B0B0B", surfaceAlt: "#1A1918",
      text: "#FFFFFF", textMuted: "#9E9E9E",
      primary: "#FFFFFF", onPrimary: "#000000",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#737373", hairline: "#2A2928", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#FFFFFF", onInverse: "#000000",
      media: [{ bg: "#353131", fg: "#C4ABAB" }, { bg: "#353431", fg: "#C4BCAB" }, { bg: "#313532", fg: "#ABC4B3" }, { bg: "#313235", fg: "#ABB3C4" }],
    },
    radius: { sm: 0, md: 0, lg: 0, pill: 0 }, spaceScale: 1.2,
    surface: "hairline", button: "square", headingWeight: "600", displaySize: 28, titleSize: 18, tracking: 0,
    density: "comfortable", list: "rows", layout: { header: "compact", collection: "grid", emphasis: "photo" },
  },
  pastel: {
    name: "몽글몽글 파스텔", en: "Soft pastel",
    character: "라벤더와 복숭아빛 타일, 아주 둥근 모양, 부드러운 그림자. 일기, 육아, 취미",
    light: {
      bg: "#FBF8FF", surface: "#FFFFFF", surfaceAlt: "#F1EAFB",
      text: "#2A2340", textMuted: "#5F5A6A",
      primary: "#804EF5", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1B8138", warning: "#B26A00",
      border: "#908A9D", hairline: "#E3E2E6", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#191526",
      inverse: "#342856", onInverse: "#FBF8FF",
      media: [{ bg: "#E5D4F7", fg: "#6B20B6" }, { bg: "#F7E0D4", fg: "#B65220" }, { bg: "#D4F7E6", fg: "#1A9357" }, { bg: "#D4EBF7", fg: "#2084B6" }],
    },
    dark: {
      bg: "#17131F", surface: "#201A2B", surfaceAlt: "#2B2339",
      text: "#F5F0FF", textMuted: "#9893A1",
      primary: "#C9B2FF", onPrimary: "#24202E",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#7B7684", hairline: "#423C4D", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#4E4265", onInverse: "#F5F0FF",
      media: [{ bg: "#332442", fg: "#B889E6" }, { bg: "#422E24", fg: "#E6A889" }, { bg: "#244233", fg: "#89E6B8" }, { bg: "#243842", fg: "#89C7E6" }],
    },
    radius: { sm: 14, md: 20, lg: 28, pill: 999 }, spaceScale: 1.05,
    surface: "soft", button: "pill", headingWeight: "700", displaySize: 30, titleSize: 20, tracking: -0.4,
    density: "comfortable", list: "cards", layout: { header: "hero", collection: "grid", emphasis: "tinted" },
  },
  night: {
    name: "네온 밤", en: "Neon night",
    character: "검은 무대에 청록 네온, 떠 있는 카드, 가로로 넘기는 목록. 음악, 게임, 이벤트 (어두운 화면 추천)",
    light: {
      bg: "#F3F6F7", surface: "#FFFFFF", surfaceAlt: "#E6ECEE",
      text: "#0B1416", textMuted: "#606668",
      primary: "#007A85", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1A7D37", warning: "#B26A00",
      border: "#868B8D", hairline: "#DFE0E1", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#070C0D",
      inverse: "#0A2023", onInverse: "#F3F6F7",
      media: [{ bg: "#DAEFF1", fg: "#378890" }, { bg: "#DAE0F1", fg: "#3B539B" }, { bg: "#F1DAE7", fg: "#9B3B73" }, { bg: "#F1EBDA", fg: "#947D38" }],
    },
    dark: {
      bg: "#090B0D", surface: "#121518", surfaceAlt: "#1C2126",
      text: "#F2F7F8", textMuted: "#AAADAE",
      primary: "#2BD9E8", onPrimary: "#08272A",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#727577", hairline: "#36393C", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#1F4951", onInverse: "#F2F7F8",
      media: [{ bg: "#1F4347", fg: "#7EE7F1" }, { bg: "#471F47", fg: "#F17EF1" }, { bg: "#473D1F", fg: "#F1D47E" }, { bg: "#1F2647", fg: "#7E92F1" }],
    },
    radius: { sm: 8, md: 12, lg: 16, pill: 999 }, spaceScale: 1,
    surface: "lifted", button: "pill", headingWeight: "800", displaySize: 30, titleSize: 20, tracking: -0.5,
    density: "compact", list: "cards", layout: { header: "compact", collection: "carousel", emphasis: "inverse" }, preferredScheme: "dark",
  },
  market: {
    name: "활기찬 시장풍", en: "Lively market",
    character: "흰 바탕, 토마토색 포인트, 촘촘한 사진 격자. 쇼핑, 중고 거래, 주문",
    light: {
      bg: "#FFFFFF", surface: "#FFFFFF", surfaceAlt: "#F3F3EF",
      text: "#1E1A17", textMuted: "#63615F",
      primary: "#CA4917", onPrimary: "#FFFFFF",
      danger: "#C62828", onDanger: "#FFFFFF", success: "#1C863A", warning: "#B26A00",
      border: "#92908F", hairline: "#E6E5DF", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#12100E",
      inverse: "#332017", onInverse: "#FFFFFF",
      media: [{ bg: "#F1E0DA", fg: "#9B563B" }, { bg: "#F1F0DA", fg: "#898434" }, { bg: "#DAF1E8", fg: "#358C6B" }, { bg: "#DADBF1", fg: "#3B409B" }],
    },
    dark: {
      bg: "#141210", surface: "#1E1B18", surfaceAlt: "#2A2622",
      text: "#F7F3EE", textMuted: "#9F9D99",
      primary: "#FF8E5E", onPrimary: "#2E1A11",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#7A7774", hairline: "#413E3A", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#593D2F", onInverse: "#F7F3EE",
      media: [{ bg: "#402E26", fg: "#DFA890" }, { bg: "#403F26", fg: "#DFDC90" }, { bg: "#264036", fg: "#90DFC2" }, { bg: "#262740", fg: "#9093DF" }],
    },
    radius: { sm: 8, md: 14, lg: 20, pill: 999 }, spaceScale: 0.95,
    surface: "lifted", button: "pill", headingWeight: "800", displaySize: 26, titleSize: 19, tracking: -0.4,
    density: "compact", list: "rows", layout: { header: "compact", collection: "grid", emphasis: "tinted" },
  },
  calm: {
    name: "고요한 명상풍", en: "Calm",
    character: "크림색 종이, 숲 초록, 가볍고 큰 제목, 아주 넓은 여백. 명상, 수면, 일기, 웰니스",
    light: {
      bg: "#F7F1E8", surface: "#FFFFFF", surfaceAlt: "#ECE5D9",
      text: "#1C1B1A", textMuted: "#666360",
      primary: "#3F6B4A", onPrimary: "#FFFFFF",
      danger: "#C22727", onDanger: "#FFFFFF", success: "#1A7D37", warning: "#B26A00",
      border: "#8A8780", hairline: "#E1DCD3", focus: "#2563EB",
      overlay: "rgba(12,12,20,0.5)", shadow: "#111010",
      inverse: "#224228", onInverse: "#F7F1E8",
      media: [{ bg: "#E4EDDE", fg: "#648849" }, { bg: "#EDE7DE", fg: "#8B704B" }, { bg: "#EDE3DE", fg: "#8B604B" }, { bg: "#DEE8ED", fg: "#4B768B" }],
    },
    dark: {
      bg: "#141311", surface: "#1D1B18", surfaceAlt: "#282521",
      text: "#F3EEE6", textMuted: "#A9A6A2",
      primary: "#A9C9A4", onPrimary: "#1E241E",
      danger: "#FF8A80", onDanger: "#261513", success: "#5BD68A", warning: "#FFC24D",
      border: "#787671", hairline: "#3F3D39", focus: "#93C5FD",
      overlay: "rgba(0,0,0,0.62)", shadow: "#000000",
      inverse: "#2E3F30", onInverse: "#F3EEE6",
      media: [{ bg: "#323B2B", fg: "#B3D49B" }, { bg: "#3B342B", fg: "#D4BC9B" }, { bg: "#3B302B", fg: "#D4AE9B" }, { bg: "#2B363B", fg: "#9BC1D4" }],
    },
    radius: { sm: 8, md: 12, lg: 22, pill: 999 }, spaceScale: 1.2,
    surface: "soft", button: "pill", headingWeight: "600", displaySize: 34, titleSize: 22, tracking: -0.6,
    density: "comfortable", list: "inset", layout: { header: "hero", collection: "list", emphasis: "photo" },
  },
} satisfies Record<string, Mood>;

export type MoodKey = keyof typeof MOODS;
export const MOOD_KEYS = Object.keys(MOODS) as MoodKey[];
export const isMoodKey = (k: string): k is MoodKey => k in MOODS;
