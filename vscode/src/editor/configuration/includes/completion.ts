import { resolvePath } from "../paths.ts";
import type { Project } from "../project.ts";
import { scalarText, type Include } from "../tags.ts";

type Choice = {
  label: string;
  directory: boolean;
  start: number;
  end: number;
  insert: string;
  trailing: string;
  filter: string;
};

// For an unfinished quote readTags returns the raw text up to the cursor.
// Decode only the escapes we can reproduce when completing a path.
function pathValue(raw: string, value: string, quote: string) {
  if (!quote || scalarText(value, quote) === raw) return value;
  const decoded = raw.slice(1).replace(quote === "'" ? /''/g : /\\"/g, quote);
  if (scalarText(decoded, quote) === raw + quote) return decoded;
}

export async function includeChoices(
  project: Pick<Project, "suggestions">,
  source: string,
  text: string,
  cursor: number,
  ref: Include,
): Promise<Choice[]> {
  const raw = text.slice(ref.start, ref.end);
  const quote = /^['"]/.exec(raw)?.[0] ?? "";
  if (cursor < ref.start + quote.length || cursor > ref.end) return [];
  const value = pathValue(raw, ref.path, quote);
  if (value === undefined || resolvePath(source, value) === undefined)
    return [];

  // Never attach an existing comment to a newly inserted path. For a
  // missing closing quote the parser stopped at the cursor. Leave any
  // unparsed text on that line alone rather than splicing it into YAML.
  const unfinished = quote && scalarText(value, quote) !== raw;
  if (unfinished && !/^[ \t]*(?:#|[\r\n]|$)/.test(text.slice(ref.end)))
    return [];
  const comment =
    (!raw || unfinished || raw.endsWith(" ")) && text[ref.end] === "#"
      ? " "
      : "";
  const space = !raw && !/\s/.test(text[ref.start - 1]) ? " " : "";

  // Use only the directories before the cursor for the listing. Editing a
  // parent directory keeps the rest of the path, including the filename.
  const index = raw.slice(0, cursor - ref.start).split("/").length - 1;
  const parts = value.split("/");
  const prefix = index ? parts.slice(0, index).join("/") + "/" : "";
  const parent = index < parts.length - 1;
  const suffix = parts.slice(index + 1).join("/");
  const items = await project.suggestions(source, {
    ...ref,
    directory: ref.directory || parent,
    path: prefix,
  });
  const result: Choice[] = [];
  for (const { path, directory } of items) {
    const next = path + suffix;
    const target = resolvePath(source, next);
    if (target === undefined || target === source || /\{[{%#]/.test(next))
      continue;
    const label = path.slice(prefix.length);
    // Keep VS Code's fuzzy matching local to this path segment. When a
    // previously plain scalar needs quotes, replace the whole value instead.
    const rendered = scalarText(next, quote);
    const wrap = /^['"]/.exec(rendered)?.[0];
    const head = wrap ? scalarText(prefix, wrap).slice(0, -1) : prefix;
    const tail = wrap ? scalarText(suffix, wrap).slice(1) : suffix;
    const segment = rendered.slice(head.length, rendered.length - tail.length);
    const local =
      raw.startsWith(head) &&
      raw.endsWith(tail) &&
      cursor <= ref.end - tail.length;
    result.push({
      label,
      directory,
      start: ref.start + (local ? head.length : 0),
      end: ref.end - (local ? tail.length : 0),
      insert: space + (local ? segment : directory ? head + segment : rendered),
      trailing: (directory && !local ? tail : "") + comment,
      filter: local ? segment : quote + path,
    });
  }
  return result;
}
