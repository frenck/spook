import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const window = {}, workspace = {};
export const commands = { registerCommand(id, run) { this.id = id; this.run = run; } };
export const FileType = { File: 1, Directory: 2 }, FileSystemError = Error;
export class Uri {
  constructor(path) { this.path = path; this.scheme = "file"; }
  static joinPath(root,...parts) { return new Uri([root.path,...parts].join("/")); }
  toString() { return "file:" + this.path; }
}
export class Range { constructor(start,end) { this.start = start; this.end = end; } }
`);
const { window, workspace, commands, Uri } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerGoToIncludingFile } =
  await import("../../../../src/editor/configuration/parents/go-to.ts");
const { configurationProjects } =
  await import("../../../../src/editor/configuration/workspace.ts");
hooks.deregister();

const root = "/home/configuration.yaml";
const include = "one: !include lights.yaml\ntwo: !include ./lights.yaml";

async function choose(revised: string, switchEditor = false) {
  const folder = { uri: new Uri("/home") };
  const doc = (path: string, text: string) => ({
    uri: new Uri(path),
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
  });
  const lights = doc("/home/lights.yaml", "- platform: demo");
  let parent = doc(root, include);
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.textDocuments = [lights, parent];
  workspace.fs = {
    readDirectory: async () => [
      ["configuration.yaml", 1],
      ["lights.yaml", 1],
    ],
    stat: async () => ({ type: 1, size: 100 }),
  };
  const opened: string[] = [];
  workspace.openTextDocument = async (uri: { path: string }) => {
    opened.push(uri.path);
    return parent;
  };
  window.activeTextEditor = { document: lights };
  const messages: string[] = [];
  window.showInformationMessage = window.showWarningMessage = (
    message: string,
  ) => messages.push(message);
  const selected: string[] = [];
  window.showTextDocument = (
    document: typeof parent,
    { selection }: { selection: { start: number; end: number } },
  ) => selected.push(document.getText().slice(selection.start, selection.end));
  const projects = configurationProjects();
  registerGoToIncludingFile(projects);
  assert.equal(commands.id, "spook.includingFile");
  let picked = false;
  window.showQuickPick = async (items: unknown[]) => {
    assert.equal(items.length, 2);
    picked = true;
    await new Promise((resolve) => setImmediate(resolve));
    parent = doc(root, revised);
    workspace.textDocuments = [lights, parent];
    projects.invalidate();
    if (switchEditor) window.activeTextEditor = { document: parent };
    return items[1];
  };
  await commands.run();
  projects.dispose();
  assert.ok(picked);
  return { opened, selected, messages };
}

test("revalidate the chosen include and reveal its new range after a delayed refresh", async () => {
  const result = await choose("# Added above the includes\r\n" + include);
  assert.deepEqual(result, {
    opened: [root],
    selected: ["./lights.yaml"],
    messages: [],
  });
});

test("do not substitute the remaining include after the chosen target changed", async () => {
  const result = await choose(include.replace("./lights.yaml", "other.yaml"));
  assert.deepEqual(result.opened, []);
  assert.deepEqual(result.selected, []);
  assert.match(result.messages.join(" "), /configuration changed/i);
});

test("reject a selection that now matches two includes in the same file", async () => {
  const result = await choose(include + "\nthree: !include ./lights.yaml");
  assert.deepEqual(result.opened, []);
  assert.match(result.messages.join(" "), /configuration changed/i);
});

test("leave a different active editor alone after the picker closes", async () => {
  const result = await choose(include, true);
  assert.deepEqual(result.messages, []);
  assert.deepEqual(result.opened, []);
  assert.deepEqual(result.selected, []);
});
