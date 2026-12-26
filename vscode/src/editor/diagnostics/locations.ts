import { t } from "../../i18n.ts";
import { resolvePath } from "../configuration/paths.ts";

// Home Assistant config errors and YAML parser marks both count from one.
// Neither a traceback's source file nor a bare path is a configuration mark.
export type YamlLocation = { path: string; line: number; section?: string };

export function locationLabel({ path, line, section }: YamlLocation) {
  return section
    ? path + " · " + section + ":"
    : t("{0}, line {1}", path, line);
}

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

// The mark at one place in a line, up to and including its column.
export function yamlMarkAt(text: string, offset: number) {
  for (const match of text.matchAll(mark)) {
    const [whole, bare, , quoted, line] = match;
    const start = match.index + whole.length - whole.trimStart().length;
    const after = match.index + whole.length;
    const column = /^, column ([1-9]\d{0,6})/.exec(text.slice(after));
    const end = after + (column?.[0].length ?? 0);
    if (offset < start || offset > end) continue;

    const location = yamlLocation(bare ?? quoted, line);
    return (
      location && { location, column: Number(column?.[1] ?? 1), start, end }
    );
  }
}

// Check both the translation template and its rendered text. A device
// name, error message or URL supplied at runtime must not inject a target.
// Allow bare configuration.yaml, otherwise require an entire inline code
// span. If another YAML path appears anywhere, leave the choice to the user.
export function repairFile(template: string): YamlLocation | undefined {
  const mentions = template.match(/\.ya?ml\b/gi)?.length;
  if (!mentions || template.includes("```")) return;
  const reference =
    /(?:^|\s)(?:`([^`\r\n]{1,264}\.ya?ml)`|(configuration\.yaml))(?=$|\s|[.,:;!?)](?!\S))/g;
  let found: YamlLocation | undefined;
  let count = 0;
  for (const match of template.matchAll(reference)) {
    const target = yamlLocation(match[1] ?? match[2], "1");
    if (!target || (found && found.path !== target.path)) return;
    found = target;
    count++;
  }
  return count === mentions ? found : undefined;
}
