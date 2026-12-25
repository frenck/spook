import { countText, t } from "../../../i18n.ts";
import { identifier, tags } from "../tags.ts";
import type { Rendered } from "../answer.ts";
import { bracketed, macroDefinitions, type Macro } from "./definitions.ts";

// What somebody gives a macro, each as an expression. Left out is the default.
export type Values = {
  arguments: Map<string, string>;
  positions?: string;
  names?: string;
};

// A macro that hands back a value asks for this one itself.
const returns = "returns";

export function asked(macro: Macro) {
  return macro.parameters.filter(({ name }) => name !== returns);
}

export function handsBack({ parameters }: Macro) {
  return parameters.some(({ name }) => name === returns);
}

function wordsOf(text: string) {
  const template = "{{(" + text + "\n)}}";
  const first = tags(template).next();
  if (first.done) return;
  // Text that closes the bracket itself ends before the end.
  const { words } = first.value;
  const list = bracketed(words, 0);
  if (list && words[list.close].start === template.length - 3)
    return list.parts;
}

// Whether this is one value, so nothing in it ends up as part of the call.
export function oneValue(text: string) {
  const parts = wordsOf(text);
  return (
    parts?.length === 1 &&
    !(parts[0][1]?.value === "=" && parts[0][2]?.value !== "=")
  );
}

// A list of values, or of names with a value, like in a call.
export function severalValues(text: string, named: boolean) {
  const parts = wordsOf(text);
  return !!parts?.every(
    ([name, equals, value]) =>
      (identifier.test(name.value) &&
        equals?.value === "=" &&
        value !== undefined &&
        value.value !== "=") === named,
  );
}

const known = new Set(["true", "false", "none", "True", "False", "None"]);

// Somebody who types hall means a text. Without quotes that is a variable, and
// there are none here.
export function forgotQuotes(text: string, source: string) {
  const word = text.trim();
  return (
    identifier.test(word) &&
    !known.has(word) &&
    ![...tags(source)].some(({ words }) =>
      words.some(({ value }) => value === word),
    )
  );
}

function callOf(macro: Macro, values: Values) {
  const { arguments: given, positions, names } = values;
  const parts: string[] = [];
  for (const { name, default: usual } of asked(macro)) {
    const value = given.get(name);
    // More values only end up behind the others when all of them have a place.
    if (positions) parts.push(value ?? usual ?? "none");
    else if (value !== undefined) parts.push(name + "=" + value);
  }
  if (positions) parts.push(positions);
  if (names) parts.push(names);
  const called = handsBack(macro)
    ? "(" + macro.name + " | as_function)"
    : macro.name;
  return called + "(" + parts.join(", ") + ")";
}

// The text on the screen with a call of the macro below it, so everything else
// in that file is there too. Home Assistant trims a result and makes a number
// of what looks like one. As JSON behind a mark, it arrives the way it is.
export function tryTemplate(
  source: string,
  macro: Macro,
  values: Values,
  mark: string,
) {
  return (
    source +
    `\n{{ "${mark}" ~ ((\n` +
    callOf(macro, values) +
    "\n) | to_json) }}"
  );
}

function printed(output: Rendered, mark: string): { value: unknown } | void {
  if (!("result" in output) || typeof output.result !== "string") return;
  const start = output.result.lastIndexOf(mark);
  if (start < 0) return;
  try {
    return { value: JSON.parse(output.result.slice(start + mark.length)) };
  } catch {
    return;
  }
}

function lineAt(source: string, offset: number) {
  return source.slice(0, offset).split("\n").length;
}

// Home Assistant says what is wrong, not where. The name it says is somewhere,
// and when that is one line, that is the place.
export function errorLine(source: string, macro: Macro, error: string) {
  const syntax = /^Template(Syntax|Assertion)Error/.test(error);
  const next = macroDefinitions(source).find(
    ({ start }) => start > macro.start,
  );
  const from = syntax ? 0 : macro.start;
  const to = syntax ? source.length : (next?.start ?? source.length);
  const wanted = new Set(
    [...error.matchAll(/'([^'\n]+)'/g)].map(([, name]) => name),
  );
  const file = /^TemplateNotFound: (\S+)$/.exec(error)?.[1];
  if (file) wanted.add(file);

  const lines = new Set<number>();
  for (const { words } of tags(source))
    for (const { value, start } of words) {
      const literal = /^['"]/.test(value) ? value.slice(1, -1) : value;
      const inside = file ? true : start >= from && start < to;
      if (inside && wanted.has(literal)) lines.add(lineAt(source, start));
    }
  if (lines.size === 1) return [...lines][0];
}

function errorText(source: string, macro: Macro, file: string, error: string) {
  const line = errorLine(source, macro, error);
  if (line === undefined)
    return [
      error,
      t(
        "Home Assistant does not say on which line. {0} starts on line {1} of {2}.",
        macro.name,
        lineAt(source, macro.start),
        file,
      ),
    ];
  const text = source.split("\n")[line - 1].trim();
  return [error, t("Line {0} of {1}", line, file) + "\n" + text];
}

function resultText(value: unknown) {
  if (typeof value !== "string")
    return [t("It hands back this value."), JSON.stringify(value, null, 2)];
  if (!value) return [t("It prints nothing.")];
  const size = [
    countText(value.length, "{0} character", "{0} characters"),
    countText(value.split("\n").length, "{0} line", "{0} lines"),
  ].join(" · ");
  if (!value.trim())
    return [t("It prints only spaces and line breaks.") + " " + size];
  return [size, value];
}

// What somebody reads about one try.
export function tryText(options: {
  home: string;
  source: string;
  file: string;
  macro: Macro;
  values: Values;
  output: Rendered;
  mark: string;
}) {
  const { home, source, file, macro, values, output, mark } = options;
  const result = printed(output, mark);
  const body = result
    ? resultText(result.value)
    : errorText(
        source,
        macro,
        file,
        "error" in output
          ? output.error
          : t("Home Assistant returned something else than this macro."),
      );
  const imports = [...tags(source)].some(
    ({ kind, words }) =>
      kind === "statement" &&
      (words[0]?.value === "import" || words[0]?.value === "from"),
  );
  return [
    [callOf(macro, values), home].join(" · "),
    ...(imports
      ? [t("Files it imports count the way Home Assistant loaded them.")]
      : []),
    ...body,
  ].join("\n\n");
}
