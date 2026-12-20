import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { inspect } from "node:util";
import test from "node:test";
import type { TextDocument, WorkspaceFolder } from "vscode";
import type { ConfigurationSource } from "../../../src/editor/configuration/workspace.ts";

// Stub only the VS Code classes the secret helpers build. Each stub keeps the
// value it was given, so the assertions see what an editor would render.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export const Uri = { joinPath: (uri, name) => uri.path + "/" + name };
  export class Range {
    constructor(start, end) { this.start = start; this.end = end }
  }
  export class Hover {
    constructor(contents, range) { this.contents = contents; this.range = range }
  }
  export class MarkdownString {
    constructor(value = "", isTrusted = false) { this.value = value; this.isTrusted = isTrusted }
    appendText(text) { this.value += text; return this }
    appendMarkdown(text) { this.value += text; return this }
  }
  export class CompletionItem {
    constructor(label, kind) { this.label = label; this.kind = kind }
  }
  export class Diagnostic {
    constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity }
  }
  export class CodeAction {
    constructor(title, kind) { this.title = title; this.kind = kind }
  }
  export const CompletionItemKind = { Reference: 18 };
  export const DiagnosticSeverity = { Information: 2, Warning: 1 };
  export const CodeActionKind = { QuickFix: "quickfix" };
  export const commands = {};
  export const languages = {};
  export const window = {};
  export const workspace = {};
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { secretCatalog } =
  await import("../../../src/editor/configuration/secrets.ts");
const { secretDiagnostics, secretHover, secretSuggestions } =
  await import("../../../src/editor/configuration/secret-editor.ts");
hooks.deregister();

const sentinel = "sentinel-secret-value";
const configuration = "packages/hall/lights.yaml";
const folder = {
  name: "home",
  uri: { scheme: "file", path: "/home", toString: () => "file:/home" },
} as unknown as WorkspaceFolder;

function document(text: string) {
  return {
    getText: () => text,
    positionAt: (offset: number) => offset,
  } as unknown as TextDocument;
}

function reference(text: string, name: string, at = text.indexOf(name)) {
  return { name, start: at, end: at + name.length };
}

// The real catalog reads the fixture, so results take the same path as in the
// extension. The secret value sits in the nearer file and in a parent file.
function source(
  text: string,
  read: (path: string) => Promise<string | undefined>,
  names = ["token", "missing"],
) {
  return {
    folder,
    path: configuration,
    data: {} as ConfigurationSource["data"],
    links: [],
    current: () => true,
    secretRefs: names.map((name) => reference(text, name)),
    secrets: () => secretCatalog(configuration, read),
  };
}

const fixture = new Map([
  ["packages/hall/secrets.yaml", `token: ${sentinel}\n`],
  ["secrets.yaml", `host: ${sentinel}\n`],
]);
const readFixture = async (path: string) => fixture.get(path);

function exposed(value: unknown) {
  return inspect(value, { depth: null, showHidden: true });
}

test("hover and diagnostics name the secret file but never its value", async () => {
  const text = "password: !secret token\nalias: !secret missing\n";
  const current = source(text, readFixture);

  const hover = await secretHover(
    document(text),
    current,
    reference(text, "token"),
  );
  const diagnostics = await secretDiagnostics(document(text), current);

  assert.ok(hover);
  assert.match(exposed(hover), /packages\/hall\/secrets\.yaml/);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].code, "unknown-secret-key");
  assert.doesNotMatch(exposed(hover), new RegExp(sentinel));
  assert.doesNotMatch(exposed(diagnostics), new RegExp(sentinel));
});

test("completions offer key names and paths without values", async () => {
  const text = "password: !secret \n";
  const at = text.indexOf("!secret ") + "!secret ".length;

  const items = await secretSuggestions(
    document(text),
    source(text, readFixture),
    { name: "", start: at, end: at },
  );

  assert.deepEqual(
    items.map((item) => [item.label, item.detail]),
    [
      ["token", "packages/hall/secrets.yaml"],
      ["host", "secrets.yaml"],
    ],
  );
  assert.doesNotMatch(exposed(items), new RegExp(sentinel));
});

test("an invalid or unreadable nearer file hides the parent value", async () => {
  const text = "password: !secret token\n";
  const readers = [
    async (path: string) =>
      path === "packages/hall/secrets.yaml"
        ? `token: [${sentinel}`
        : `host: ${sentinel}\n`,
    async (path: string) => {
      if (path === "packages/hall/secrets.yaml") throw new Error(sentinel);
      return `host: ${sentinel}\n`;
    },
  ];

  for (const read of readers) {
    const hover = await secretHover(
      document(text),
      source(text, read),
      reference(text, "token"),
    );

    assert.ok(hover);
    assert.doesNotMatch(exposed(hover), new RegExp(sentinel));
  }
});
