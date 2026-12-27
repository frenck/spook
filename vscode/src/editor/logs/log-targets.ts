import { yamlMarkAt } from "../diagnostics/locations.ts";

// A place in a file. The path is from the configuration folder, or from the
// source of Home Assistant.
export type LogPlace = { path: string; line: number; column: number };

type About =
  | { kind: "file" | "source"; place: LogPlace }
  // From the name of a logger. A script writes under its key, which can be
  // another one than its entity ID.
  | { kind: "script"; action: string }
  | { kind: "automation" | "entity"; id: string };

export type LogTarget = About & { start: number; end: number };

const logger =
  /(?<=\[)homeassistant\.components\.(automation|script)\.([a-z0-9_]+)(?=\])/g;
const frame = /File "([^"\\]{1,512})", line ([1-9]\d{0,6})(?!\d)/g;
const entity = /(?<![\w./-])[a-z_][a-z0-9_]*\.[a-z0-9_]+(?![\w/]|[.-]\w)/g;

// Only names of modules: without a dot, a percent sign or a backslash, nothing
// leads out of the folder.
const customModule = /^\/config\/(custom_components(?:\/\w+){2,}\.py)$/;
// Where Home Assistant is in its container, and where Python installs it. Any
// package can have a folder with this name.
const builtInModule =
  /^(?!.*custom_components)(?:\/usr\/src\/homeassistant|\/(?:[^/]+\/)*site-packages)\/homeassistant\/((?:\w+\/)*\w+\.py)$/;
// Only these are on GitHub under their own name.
const release = /^\d{4}\.\d{1,2}\.\d{1,3}(?:b\d{1,3})?$/;

function targetOf(
  text: string,
  offset: number,
  pattern: RegExp,
  about: (match: string[]) => About | undefined,
): LogTarget | undefined {
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (offset < start || offset > end) continue;
    const found = about(match);
    return found && { ...found, start, end };
  }
}

function aboutFrame([, file, line]: string[]): About | undefined {
  const custom = customModule.exec(file)?.[1];
  const path = custom ?? builtInModule.exec(file)?.[1];
  if (!path) return;
  const place = { path, line: Number(line), column: 1 };
  return { kind: custom ? "file" : "source", place };
}

function aboutLogger([, domain, name]: string[]): About {
  const id = domain + "." + name;
  return domain === "script"
    ? { kind: "script", action: id }
    : { kind: "automation", id };
}

function yamlAt(text: string, offset: number): LogTarget | undefined {
  const found = yamlMarkAt(text, offset);
  if (!found) return;
  const { location, column, start, end } = found;
  return { kind: "file", place: { ...location, column }, start, end };
}

// What a line says at one place. Whether it is there is another question.
export function targetAt(text: string, offset: number) {
  return (
    targetOf(text, offset, frame, aboutFrame) ??
    yamlAt(text, offset) ??
    targetOf(text, offset, logger, aboutLogger) ??
    targetOf(text, offset, entity, ([id]) => ({ kind: "entity", id }))
  );
}

// A line of Home Assistant on GitHub, in the version that wrote it.
export function sourceAddress({ path, line }: LogPlace, version: unknown) {
  if (typeof version !== "string" || !release.test(version)) return;
  return `https://github.com/home-assistant/core/blob/${version}/homeassistant/${path}#L${line}`;
}
