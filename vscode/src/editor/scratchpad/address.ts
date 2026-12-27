// Where a scratch is, as far as VS Code can tell. The id says which one it is.
// The path is only what the tab shows, so a scratch can get another name.
export const scratchScheme = "spook-scratch";
export const scratchFolder = "/Template Scratchpad/";

export function isScratch({ scheme }: { scheme: string }) {
  return scheme === scratchScheme;
}

export function scratchPath(label: string) {
  // A slash would make a folder of the first half of the name.
  return scratchFolder + label.replaceAll("/", "∕") + ".jinja";
}
