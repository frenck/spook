import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type {
  QuickPickItem,
  Range,
  TextDocument,
  WorkspaceFolder,
} from "vscode";
import {
  configuration,
  project,
} from "../../../../src/editor/configuration/project.ts";
import type { ConfigurationSource } from "../../../../src/editor/configuration/workspace.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, workspace = {}, FileType = {};
  export class FileSystemError extends Error {}
  export const Uri = { joinPath: (base, ...parts) => ({path: [base.path, ...parts].join("/")}) };
  export const DiagnosticSeverity = { Warning: 1 };
  export class Diagnostic {
    constructor(range, message, severity) { Object.assign(this, {range, message, severity}) }
  }
  export class Location {
    constructor(uri, range) { Object.assign(this, {uri, range}) }
  }
  export class Range {
    constructor(a, b, c, d) {
      this.start = c === undefined ? a : {line: a, character: b};
      this.end = d === undefined ? b : {line: c, character: d};
    }
  }
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { includeDiagnostics, includeSummary, registerIncludeCheck } =
  await import("../../../../src/editor/configuration/includes/report.ts");
hooks.deregister();

const first = "scripts/a.yaml";
const second = "scripts/b.yaml";
const ignored = "scripts/list.yaml";
const files: Record<string, string> = {
  [configuration]:
    "# Home\nscript: !include_dir_merge_named scripts\nother: !include missing.yaml",
  [first]: "# Original\nwake: {sequence: []}",
  [second]: "# 👻\r\n# Second\r\n'wake': {alias: private_value}",
  [ignored]: "- alias: private_value",
};

function document(path: string, content = files) {
  return {
    uri: { path: "/home/" + path },
    positionAt(offset: number) {
      const lines = content[path].slice(0, offset).split("\n");
      return { line: lines.length - 1, character: lines.at(-1)!.length };
    },
  } as TextDocument;
}

async function fixture(content = files) {
  const data = await project({
    async read(path) {
      return content[path];
    },
    async list(path) {
      if (!path)
        return [
          ...Object.keys(content)
            .filter((name) => !name.includes("/"))
            .map((name) => ({ name, directory: false })),
          { name: "scripts", directory: true },
        ];
      return [first, second, ignored].map((file) => ({
        name: file.split("/")[1],
        directory: false,
      }));
    },
  });
  let current = true;
  function source(path: string): ConfigurationSource {
    return {
      data,
      path,
      folder: { name: "Home", uri: { path: "/home" } } as WorkspaceFolder,
      links: data.links.get(path) ?? [],
      current: () => current,
      secretRefs: [],
      secrets: async () => assert.fail("Should not read secrets"),
    };
  }
  return {
    data,
    source,
    invalidate: () => {
      current = false;
    },
  };
}

test("include warnings point from the include to each key and back across files", async () => {
  const { source } = await fixture();
  const issues = (path: string) =>
    includeDiagnostics(document(path), source(path));
  const root = issues(configuration);
  assert.equal(root.length, 2);
  const collision = root.find((issue) => issue.code === "include.collision")!;
  assert.equal(collision.severity, 1);
  assert.deepEqual(collision.range.start, {
    line: 1,
    character: files[configuration].split("\n")[1].lastIndexOf("scripts"),
  });
  assert.deepEqual(
    collision.relatedInformation?.map(({ location: { uri, range } }) => [
      uri.path,
      range.start,
      range.end,
    ]),
    [
      ["/home/" + first, { line: 1, character: 0 }, { line: 1, character: 4 }],
      ["/home/" + second, { line: 2, character: 0 }, { line: 2, character: 6 }],
    ],
  );

  const [key] = issues(second);
  assert.equal(key.code, "include.collision");
  assert.deepEqual(key.range, collision.relatedInformation![1].location.range);
  assert.deepEqual(
    key.relatedInformation?.map(({ location }) => location.uri.path),
    ["/home/" + configuration, "/home/" + first],
  );
  assert.deepEqual(key.relatedInformation![0].location.range, collision.range);
  const [wrong] = issues(ignored);
  assert.equal(wrong.code, "include.shape");
  assert.deepEqual(wrong.range.end, { line: 0, character: 1 });
  assert.doesNotMatch(JSON.stringify([...root, key, wrong]), /private_value/);
});

test("include summaries only describe findings belonging to that reference", async () => {
  const { data } = await fixture();
  const [merge, missing] = data.links.get(configuration)!;
  const summary = includeSummary(merge, data.findings);
  assert.equal(summary.length, 2);
  for (const path of [first, second, ignored])
    assert.ok(summary.some((line) => line.includes(path)));
  assert.doesNotMatch(summary.join(" "), /private_value|missing.yaml/);
  assert.deepEqual(includeSummary(missing, data.findings), []);
});

async function picker(
  stale?: "scan" | "pick" | "open",
  content = files,
  chosen = second,
) {
  const { source, invalidate } = await fixture(content);
  const active = document(first, content);
  window.activeTextEditor = { document: active };
  workspace.textDocuments = [active];
  const picks: QuickPickItem[] = [];
  const opened: string[] = [];
  const shown: [string, Range][] = [];
  window.showInformationMessage = () => {};
  window.showWarningMessage = () => {};
  let title = "";
  window.showQuickPick = (
    items: QuickPickItem[],
    options: { title: string },
  ) => {
    title = options.title;
    picks.push(...items);
    if (stale === "pick") invalidate();
    return items.find((item) => item.description?.includes(chosen));
  };
  workspace.openTextDocument = async (uri: { path: string }) => {
    opened.push(uri.path);
    if (stale === "open") invalidate();
    return document(uri.path.slice("/home/".length), content);
  };
  window.showTextDocument = (
    doc: TextDocument,
    options: { selection: Range },
  ) => {
    shown.push([doc.uri.path, options.selection]);
  };
  let run!: () => Promise<void>;
  commands.registerCommand = (id: string, handler: typeof run) => {
    assert.equal(id, "spook.checkIncludes");
    run = handler;
  };
  registerIncludeCheck({
    async get(doc: TextDocument) {
      assert.equal(doc, active);
      if (stale === "scan")
        window.activeTextEditor = { document: document(ignored) };
      return source(first);
    },
  } as Parameters<typeof registerIncludeCheck>[0]);
  await run();
  return { picks, opened, shown, title };
}

test("Check Includes opens the chosen definition in another file with its own offsets", async () => {
  const { picks, opened, shown } = await picker();
  assert.ok(picks.some((item) => item.description?.includes(configuration)));
  assert.doesNotMatch(JSON.stringify(picks), /private_value/);
  assert.deepEqual(opened, ["/home/" + second]);
  assert.equal(shown.length, 1);
  const [[path, selection]] = shown;
  assert.equal(path, "/home/" + second);
  assert.deepEqual(selection.start, { line: 2, character: 0 });
  assert.deepEqual(selection.end, { line: 2, character: 6 });
});

test("a stale scan, selection or file lookup never navigates", async () => {
  for (const stage of ["scan", "pick", "open"] as const) {
    const { picks, opened, shown } = await picker(stage);
    assert.equal(picks.length > 0, stage !== "scan");
    assert.equal(opened.length, stage === "open" ? 1 : 0);
    assert.deepEqual(shown, []);
  }
});

const nested = {
  [configuration]: "script: !include_dir_merge_named scripts",
  [first]: "wake: !include ../broken.yaml\nwork: !include ../bare.yaml",
  [second]: "sleep: !include ../broken.yaml\nrest: !include ../bare.yaml",
  [ignored]: "{}",
  "broken.yaml": "# header\r\nsecret: [private_value}",
  "bare.yaml": "# header\r\nsequence: !include",
};

for (const [path, label, character] of [
  ["broken.yaml", "YAML syntax", 22],
  ["bare.yaml", "Missing include path", 10],
] as const) {
  test(
    "Check Includes reports " +
      label +
      " in a closed shared file and opens the error",
    async () => {
      const { picks, opened, shown } = await picker(undefined, nested, path);
      assert.doesNotMatch(JSON.stringify(picks), /private_value/);
      const matches = picks.filter(
        (item) =>
          item.label.includes(label) && item.description?.includes(path),
      );
      assert.equal(matches.length, 1);
      const [item] = matches;
      assert.match(item.description!, /Line 2/);
      for (const parent of [first, second])
        assert.ok(item.detail?.includes(parent), item.detail);
      assert.deepEqual(opened, ["/home/" + path]);
      assert.equal(shown.length, 1);
      const [[destination, selection]] = shown;
      assert.equal(destination, "/home/" + path);
      assert.deepEqual(selection.start, { line: 1, character });
      assert.deepEqual(selection.end, {
        line: 1,
        character: character + (path === "bare.yaml" ? "!include".length : 1),
      });
    },
  );
}

test("parent errors link to each shared fragment once through both include chains", async () => {
  const { source } = await fixture(nested);
  const diagnostics = (path: string) =>
    includeDiagnostics(document(path, nested), source(path));
  for (const path of [first, second]) {
    const issues = diagnostics(path);
    assert.deepEqual(
      issues.map((i) => i.range.start.line),
      [0, 1],
    );
    assert.deepEqual(
      issues.map((i) => i.relatedInformation?.[0].location.uri.path),
      ["/home/broken.yaml", "/home/bare.yaml"],
    );
  }
  const issues = diagnostics(configuration);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "include.invalid");
  assert.deepEqual(
    issues[0].relatedInformation?.map((i) => [
      i.location.uri.path,
      i.location.range.start,
    ]),
    [
      ["/home/broken.yaml", { line: 1, character: 22 }],
      ["/home/bare.yaml", { line: 1, character: 10 }],
    ],
  );
  assert.doesNotMatch(JSON.stringify(issues), /private_value/);
  assert.deepEqual(diagnostics("broken.yaml"), []);
});

test("Check Includes names all affected roots and intermediate files once across cycles", async () => {
  const content = {
    [configuration]: `other: !include branch.yaml
lovelace:
  dashboards:
    first-panel: {mode: yaml, filename: one.yaml}
    second-panel: {mode: yaml, filename: two.yaml}
    other-panel: {mode: yaml, filename: unrelated.yaml}
`,
    "one.yaml": "views: !include branch.yaml",
    "two.yaml": "views: !include branch.yaml",
    "unrelated.yaml": "views: []",
    "branch.yaml": "a: !include shared.yaml\nb: !include shared.yaml",
    "shared.yaml":
      "again: !include branch.yaml\nbroken: !include\nmissing: !include absent.yaml",
  };
  const { picks, title } = await picker(undefined, content, "shared.yaml");
  assert.doesNotMatch(title, /Partial/);
  const items = picks.filter((item) =>
    item.description?.includes("shared.yaml"),
  );
  assert.ok(items.some((item) => item.label.includes("Missing include path")));
  assert.ok(items.some((item) => item.description?.includes("Line 3")));
  for (const item of items) {
    const context = item.detail!.split(" Included by ")[1];
    assert.deepEqual(context.slice(0, -1).split(", ").sort(), [
      "branch.yaml",
      configuration,
      "one.yaml",
      "two.yaml",
    ]);
  }
});

test("Check Includes keeps the root when a shared error has many parents", async () => {
  const content: Record<string, string> = {
    "broken.yaml": "bad: !include",
    [configuration]: "",
  };
  for (let i = 0; i < 26; i++) {
    content[configuration] += `key${i}: !include file${i}.yaml\n`;
    content[`file${i}.yaml`] = "nested: !include broken.yaml";
  }
  const { picks, title } = await picker(undefined, content, "broken.yaml");
  assert.match(title, /Partial results/);
  assert.equal(picks.length, 1);
  assert.match(
    picks[0].detail!,
    /Included by configuration\.yaml, .* and 3 more\./,
  );
});

test("Check Includes says when there are more problems than the list holds", async () => {
  const broken = (count: number) => ({
    [configuration]: Array.from(
      { length: count },
      (_, i) => `key${i}: !include`,
    ).join("\n"),
  });
  const full = await picker(undefined, broken(1001));
  assert.equal(full.picks.length, 1000);
  assert.match(full.title, /First 1000\. There are more\./);
  const fits = await picker(undefined, broken(1000));
  assert.equal(fits.picks.length, 1000);
  assert.doesNotMatch(fits.title, /First/);
});
