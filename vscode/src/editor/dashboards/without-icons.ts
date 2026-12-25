// VS Code draws an icon for a $(name) in what it lists. In a name that comes from
// a dashboard it is text.
export function withoutIcons(text: string) {
  return text.replaceAll("$(", "\\$(");
}
