import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { folder } from "../../configuration/configuration-host.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {};
  export const Uri = { joinPath: (uri, ...parts) => {
    const path = [uri.path, ...parts].join("/");
    return { ...uri, path, toString: () => uri.scheme + ":" + path };
  }};
  export const FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { workspace, Uri } = await import(api);
const { configurationProjects } =
  await import("../../../../src/editor/configuration/workspace.ts");
const { linkedFiles } =
  await import("../../../../src/editor/targets/refactor/linked.ts");
const { planChanges } =
  await import("../../../../src/editor/targets/refactor/plan.ts");
hooks.deregister();

function host() {
  const root = folder("house");
  const files: Record<string, string> = {
    "configuration.yaml": [
      "automation: !include rules.yaml",
      "script: !include scripts.yaml",
      "script private: !include secrets.yaml",
      "script unsafe: !include symlink.yaml",
      "lovelace:",
      "  dashboards:",
      "    wall-panel: {mode: yaml, filename: wall.yaml}",
    ].join("\n"),
    "rules.yaml": "[]",
    "scripts.yaml": "lights: {sequence: []}",
    "wall.yaml": "views: []",
    "secrets.yaml": "",
    "symlink.yaml": "",
    "other.yaml": "",
  };
  const reads: string[] = [];
  workspace.isTrusted = true;
  workspace.workspaceFolders = [root, folder("other"), folder("home", "spook")];
  workspace.getWorkspaceFolder = () => root;
  workspace.fs = {
    async readDirectory() {
      return Object.keys(files).map((name) => [
        name,
        name === "symlink.yaml" ? 65 : 1,
      ]);
    },
    async stat() {
      return { type: 1, size: 50 };
    },
    async readFile({ path }: { path: string }) {
      reads.push(path);
      return new TextEncoder().encode(files[path.slice(7)]);
    },
  };
  const uri = Uri.joinPath(root.uri, "rules.yaml");
  workspace.textDocuments = [{ uri, getText: () => "- alias: unsaved" }];
  const projects = configurationProjects();
  let linked = true;
  const scan = (cancelled = false) =>
    linkedFiles(
      projects,
      (folder) => linked && folder === root,
      () => true,
      () => cancelled,
    );
  return {
    files,
    scan,
    reads,
    unlink: () => (linked = false),
    projects,
    root,
    uri,
  };
}

test("reads only linked sources, preferring unsaved YAML", async () => {
  const { scan, reads, unlink } = host();
  const { files } = await scan();
  assert.deepEqual(
    files.map(({ label, kind }) => [label, kind]),
    [
      ["configuration.yaml", { domain: undefined, area: "root" }],
      ["rules.yaml", { domain: "automation", area: "automation" }],
      ["scripts.yaml", { domain: "script", area: "script" }],
      ["wall.yaml", "dashboard"],
    ],
  );
  assert.equal(files[1].text, "- alias: unsaved");
  assert.deepEqual(
    [...new Set(reads)],
    ["/house/configuration.yaml", "/house/scripts.yaml", "/house/wall.yaml"],
  );
  unlink();
  assert.equal(
    files.some((file) => file.current()),
    false,
  );
});

test("included packages and templates are part of the configuration too", async () => {
  const { scan, files } = host();
  Object.assign(files, {
    "configuration.yaml":
      "homeassistant: {packages: !include packages.yaml}\ntemplate: !include templates.yaml\nsensor: !include sensors.yaml",
    "packages.yaml":
      "hall:\n  automation:\n    - triggers:\n        - trigger: state\n          entity_id: light.old\n",
    "templates.yaml":
      "- triggers:\n    - trigger: state\n      entity_id: light.old\n  sensor: []\n",
    "sensors.yaml": "- entity_id: light.old\n",
  });
  const found = (await scan()).files;
  const change = (label: string) => {
    const file = found.find((file) => file.label === label);
    const ref = { kind: "entity" as const, id: "light.old", start: 0, end: 0 };
    return (
      file &&
      planChanges(file, ref, "light.new")?.map(({ start, end }) =>
        file.text.slice(start, end),
      )
    );
  };
  assert.deepEqual(change("packages.yaml"), ["light.old"]);
  assert.deepEqual(change("templates.yaml"), ["light.old"]);
  assert.equal(change("sensors.yaml"), undefined);
});

test("respects cancellation, workspace trust and project changes", async () => {
  const { scan, reads, projects, root, uri } = host();
  await scan(true);
  workspace.isTrusted = false;
  await scan();
  assert.deepEqual(reads, []);
  workspace.isTrusted = true;
  const { files } = await scan();
  projects.edit(root, uri);
  assert.equal(
    files.some((file) => file.current()),
    false,
  );
});

test("skips a file owned by another workspace and a missing dashboard", async () => {
  const { scan, root } = host();
  workspace.getWorkspaceFolder = ({ path }: { path: string }) =>
    path.endsWith("rules.yaml") ? folder("different") : root;
  const list = workspace.fs.readDirectory;
  workspace.fs.readDirectory = async () =>
    (await list()).filter(([name]: [string]) => name !== "wall.yaml");
  const { files, skipped } = await scan();
  assert.deepEqual(
    files.map(({ label }) => label),
    ["configuration.yaml", "scripts.yaml"],
  );
  // Two unsafe includes, the nested workspace and the missing dashboard.
  assert.equal(skipped, 4);
});

test("refactor overlaps reads while checking ownership and budgets in order", async () => {
  const { scan, projects, root } = host();
  const project = await projects.forFolder(root);
  assert.ok(project);
  let pending = 0;
  let peak = 0;
  project.data.readSource = async (path) => {
    peak = Math.max(peak, ++pending);
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (path === "configuration.yaml")
      await new Promise<void>((resolve) => setImmediate(resolve));
    pending--;
    return "a".repeat(path === "configuration.yaml" ? 1_000_001 : 1_000_000);
  };
  const { files, skipped } = await scan();
  assert.equal(peak, 4);
  assert.deepEqual(
    files.map(({ label }) => label),
    ["configuration.yaml", "rules.yaml", "scripts.yaml"],
  );
  assert.equal(skipped, 3);
});
