// react-native-paper, typed through its per-component type files. Paper's root typings also pull in
// @react-navigation/native's types, whose global Theme declaration clashes with expo-router's ThemeProvider in an
// app's _layout.tsx ("NativeTheme is not assignable to Theme"). Kit parts import Paper only from here.
type Paper = {
  PaperProvider: typeof import('react-native-paper/lib/typescript/core/PaperProvider').default;
  Portal: typeof import('react-native-paper/lib/typescript/components/Portal/Portal').default;
  FAB: typeof import('react-native-paper/lib/typescript/components/FAB').default;
  Searchbar: typeof import('react-native-paper/lib/typescript/components/Searchbar').default;
  Menu: typeof import('react-native-paper/lib/typescript/components/Menu/Menu').default;
  Dialog: typeof import('react-native-paper/lib/typescript/components/Dialog/Dialog').default;
  Chip: typeof import('react-native-paper/lib/typescript/components/Chip/Chip').default;
  ProgressBar: typeof import('react-native-paper/lib/typescript/components/ProgressBar').default;
  DataTable: typeof import('react-native-paper/lib/typescript/components/DataTable/DataTable').default;
  MD3LightTheme: typeof import('react-native-paper/lib/typescript/styles/themes/v3/LightTheme').MD3LightTheme;
  MD3DarkTheme: typeof import('react-native-paper/lib/typescript/styles/themes/v3/DarkTheme').MD3DarkTheme;
};
const paper: Paper = require('react-native-paper');
export const { PaperProvider, Portal, FAB, Searchbar, Menu, Dialog, Chip, ProgressBar, DataTable, MD3LightTheme, MD3DarkTheme } = paper;
