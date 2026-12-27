import { canonicalIcon, type IconChoice, iconId } from "./icon-catalog.ts";

// Stay one word away so a broad family like "home" doesn't fill the hover.
export function relatedIcons(
  catalog: readonly IconChoice[],
  current: string,
  limit = 5,
): IconChoice[] {
  if (!iconId(current) || limit <= 0) return [];
  const id = canonicalIcon(current);
  const split = id.lastIndexOf("-");
  const parent = split > id.indexOf(":") ? id.slice(0, split) : "";
  const prefix = id + "-";
  const variants: IconChoice[] = [];
  for (const icon of catalog) {
    if (icon.id === parent) variants.unshift(icon);
    else if (
      variants.length < limit &&
      icon.id.startsWith(prefix) &&
      icon.id.length > prefix.length &&
      !icon.id.includes("-", prefix.length)
    ) {
      variants.push(icon);
    }
  }

  const choices = variants.slice(0, limit);
  if (current === id) return choices;
  const alias = current.slice(0, current.indexOf(":"));
  return choices.map((icon) => ({
    ...icon,
    id: alias + icon.id.slice(icon.id.indexOf(":")),
  }));
}
