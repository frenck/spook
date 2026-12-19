import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument, Uri } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, FileType = { File: 1, Directory: 2 };
  export class FileSystemError extends Error {}
  export const Uri = { joinPath: (root, ...parts) => ({path: [root.path, ...parts].join("/")}) };
`);
const { workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { configurationProjects } =
  await import("../../../src/editor/configuration/workspace.ts");
hooks.deregister();

test("a directory include leaves documents in ESPHome language mode to ESPHome", async () => {
  const folder = { uri: { path: "/home", scheme: "file" } };
  workspace.isTrusted = true;
  workspace.getWorkspaceFolder = () => folder;
  workspace.textDocuments = [];
  workspace.fs = {
    async readDirectory({ path }: Uri) {
      return path === "/home"
        ? [
            ["configuration.yaml", 1],
            ["packages", 2],
          ]
        : [["porch.yaml", 1]];
    },
    async stat() {
      return { type: 1, size: 100 };
    },
    async readFile({ path }: Uri) {
      return new TextEncoder().encode(
        path.endsWith("configuration.yaml")
          ? "homeassistant:\n  packages: !include_dir_named packages"
          : "esphome:\n  name: porch",
      );
    },
  };
  const projects = configurationProjects();
  function doc(languageId: string) {
    return {
      uri: { path: "/home/packages/porch.yaml", scheme: "file" },
      languageId,
      version: 1,
    } as TextDocument;
  }
  assert.equal((await projects.get(doc("yaml")))?.path, "packages/porch.yaml");
  assert.equal(await projects.get(doc("esphome")), undefined);
  assert.ok(await projects.get(doc("spook-yaml")));
  projects.dispose();
});
