import { resolvePath } from "../configuration/paths.ts";

// Home Assistant config errors and YAML parser marks both count from one.
// Neither a traceback's source file nor a bare path is a configuration mark.
export type YamlLocation = { path: string; line: number };

const mark =
  /(?:^|\s)(?:at ([\w./-]{1,256})|(?:at|in) (["'])([\w./ -]{1,256})\2), line ([1-9]\d{0,6})(?=$|\s|[,;)]|[.:](?!\S))/g;

export function yamlLocation(
  file: string,
  number: string,
): YamlLocation | undefined {
  const path = file.replace(/^\/config\//, "");
  if (
    !/^[\w./ -]{1,256}\.ya?ml$/i.test(path) ||
    /(?:^|\/) |[. ]\//.test(path) ||
    resolvePath("", path) !== path ||
    !/^[1-9]\d{0,6}$/.test(number) ||
    Number(number) > 1_000_000
  )
    return;
  return { path, line: Number(number) };
}

export function yamlLocations(
  texts: readonly string[],
  primary?: YamlLocation,
): YamlLocation[] {
  const locations: YamlLocation[] = primary ? [primary] : [];
  for (const text of texts) {
    for (const match of text.matchAll(mark)) {
      const location = yamlLocation(match[1] ?? match[3], match[4]);
      if (
        !location ||
        locations.some(
          (item) => item.path === location.path && item.line === location.line,
        )
      )
        continue;
      locations.push(location);
      if (locations.length === 8) return locations;
    }
  }
  return locations;
}
