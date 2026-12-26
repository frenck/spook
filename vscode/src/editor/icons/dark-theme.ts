import { ColorThemeKind, window } from "vscode";

export function isDark() {
  const { kind } = window.activeColorTheme;
  return kind === ColorThemeKind.Dark || kind === ColorThemeKind.HighContrast;
}
