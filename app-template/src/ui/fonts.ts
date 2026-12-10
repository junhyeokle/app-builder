// The kit font: Pretendard (SIL Open Font License 1.1, see assets/ui/Pretendard-LICENSE.txt), one file per weight.
// Phones load the .otf files; the web build loads the smaller .woff2 files (fonts.web.ts).
export const FONT_FILES = {
  'Pretendard-Regular': require('../../assets/ui/Pretendard-Regular.otf'),
  'Pretendard-SemiBold': require('../../assets/ui/Pretendard-SemiBold.otf'),
  'Pretendard-Bold': require('../../assets/ui/Pretendard-Bold.otf'),
  'Pretendard-ExtraBold': require('../../assets/ui/Pretendard-ExtraBold.otf'),
};
