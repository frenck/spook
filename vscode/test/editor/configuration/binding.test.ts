import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionContext, WorkspaceFolder } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { ConfigurationSource } from "../../../src/editor/configuration/workspace.ts";
import {
  commands,
  folder,
  languages,
  registerBindings,
  window,
  workspace,
} from "./configuration-host.ts";

const first = folder("house");
const second = folder("cabin", "vscode-remote");
const house = { home: "https://example.test/house/", name: "House" } as Remote;
const cabin = { home: "https://example.test/cabin/", name: "Cabin" } as Remote;
const key = (root: WorkspaceFolder) =>
  "spook.configurationHome:" + root.uri.toString();

function host() {
  commands.executeCommand = async () => {};
  const handlers = new Map<string, () => Promise<void>>();
  const state = new Map<string, string>();
  const errors: string[] = [];
  const resumed: string[] = [];
  const status = { command: { command: "" } };
  let remote = house;
  const source = (root: WorkspaceFolder) =>
    ({
      folder: root,
      data: { area: () => undefined, domain: () => undefined },
      current: () => true,
    }) as unknown as ConfigurationSource;
  const context = {
    workspaceState: {
      get: (name: string) => state.get(name),
      update: (name: string, home: string) => state.set(name, home),
    },
    subscriptions: [],
  } as unknown as ExtensionContext;
  Object.assign(workspace, {
    isTrusted: true,
    workspaceFolders: [first, second],
    fs: { stat: async () => ({ type: 1 }) },
  });
  Object.assign(window, {
    activeTextEditor: undefined,
    onDidChangeActiveTextEditor: () => {},
    showErrorMessage: (message: string) => errors.push(message),
    showInformationMessage: async () => undefined,
    showQuickPick: async () => assert.fail("Unexpected folder picker"),
  });
  languages.createLanguageStatusItem = () => status;
  commands.registerCommand = (name: string, handler: () => Promise<void>) =>
    handlers.set(name, handler);
  const projects = {
    get: async (root: WorkspaceFolder) => source(root),
  } as unknown as Parameters<typeof registerBindings>[1];
  const binding = registerBindings(
    context,
    projects,
    () => remote,
    async () => (remote = cabin),
    () => {},
    async (home) => {
      resumed.push(home);
      return (remote = home === house.home ? house : cabin);
    },
  );
  return {
    state,
    errors,
    resumed,
    status,
    binding,
    source,
    run: (command: string) => handlers.get(command)!(),
  };
}

test("link a selected remote folder without an active file and choose another home", async () => {
  const h = host();
  window.showQuickPick = async (items: { folder: WorkspaceFolder }[]) => {
    assert.deepEqual(
      items.map((item) => item.folder),
      [first, second],
    );
    return items[1];
  };
  const prompts: string[] = [];
  window.showInformationMessage = async (
    message: string,
    options: { modal?: boolean },
  ) => {
    if (!options.modal) return;
    prompts.push(message);
    return prompts.length === 1 ? "Choose Another Home…" : "Link Folder";
  };
  await h.run("spook.linkConfiguration");
  assert.deepEqual(h.errors, []);
  assert.match(prompts[0], /house\//);
  assert.match(prompts[1], /cabin\//);
  assert.equal(h.state.get(key(second)), cabin.home);
  assert.equal(h.state.has(key(first)), false);
  assert.equal(h.binding.matches(h.source(second)), true);
});

test("a paused folder resumes its exact URL without changing sibling links", async () => {
  const h = host();
  h.state.set(key(first), house.home);
  h.state.set(key(second), cabin.home);
  window.activeTextEditor = { document: second };
  await h.binding.refresh();
  assert.equal(h.status.command.command, "spook.resumeConfiguration");
  assert.equal(h.binding.matches(h.source(first)), true);
  assert.equal(h.binding.matches(h.source(second)), false);
  window.showInformationMessage = async () => "Connect";
  await h.run(h.status.command.command);
  assert.deepEqual(h.resumed, [cabin.home]);
  assert.equal(h.binding.matches(h.source(first)), false);
  assert.equal(h.binding.matches(h.source(second)), true);
  assert.equal(h.state.get(key(first)), house.home);
});

test("an unlinked active folder does not hide a linked sibling", async () => {
  const h = host();
  h.state.set(key(second), cabin.home);
  window.activeTextEditor = { document: first };
  window.showInformationMessage = async () => "Connect";
  await h.run("spook.resumeConfiguration");
  assert.deepEqual(h.resumed, [cabin.home]);
});

test("confirmation expires when trust or the folder link changes", async () => {
  for (const operation of ["link", "resume", "unlink"]) {
    for (const change of ["trust", "link"]) {
      const h = host();
      window.activeTextEditor = { document: second };
      h.state.set(key(second), cabin.home);
      window.showInformationMessage = async (
        _message: string,
        _options: unknown,
        confirm: string,
      ) => {
        if (change === "trust") workspace.isTrusted = false;
        else h.state.set(key(second), "https://changed.example/");
        return confirm;
      };
      await h.run("spook." + operation + "Configuration");
      assert.deepEqual(h.resumed, []);
      assert.equal(
        h.state.get(key(second)),
        change === "trust" ? cabin.home : "https://changed.example/",
      );
      assert.match(h.errors[0], /changed/);
    }
  }
});

test("resume finds a paused sibling while editing the connected folder", async () => {
  const h = host();
  h.state.set(key(first), house.home);
  h.state.set(key(second), cabin.home);
  window.activeTextEditor = { document: first };
  window.showInformationMessage = async () => "Connect";
  await h.run("spook.resumeConfiguration");
  assert.deepEqual(h.resumed, [cabin.home]);
});
