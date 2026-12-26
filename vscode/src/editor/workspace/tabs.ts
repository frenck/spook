import { TabInputText, TabInputTextDiff, type Uri, window } from "vscode";

// The tabs with only this file. A comparison has a tab of its own.
export function textTabs(uri: Uri) {
  const wanted = uri.toString();
  return window.tabGroups.all
    .flatMap(({ tabs }) => tabs)
    .filter(
      ({ input }) =>
        input instanceof TabInputText && input.uri.toString() === wanted,
    );
}

// The tabs the person can type in this file in: also the right side of a
// comparison.
export function tabsShowing(uri: Uri) {
  const wanted = uri.toString();
  return window.tabGroups.all
    .flatMap(({ tabs }) => tabs)
    .filter(({ input }) => {
      if (input instanceof TabInputText) return input.uri.toString() === wanted;
      return (
        input instanceof TabInputTextDiff &&
        input.modified.toString() === wanted
      );
    });
}
