import assert from "node:assert/strict";
import test from "node:test";

import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const { languages, workspace } = fakeVscode({
  languages: {
    registerDefinitionProvider(selector, provider) {
      this.selector = selector;
      this.resolve = provider.provideDefinition;
    },
  },
  workspace: {
    isTrusted: true,
    getWorkspaceFolder: () => ({
      uri: { path: "/home", toString: () => "/home" },
    }),
    fs: {},
  },
});

const { registerTemplateImports } =
  await import("../../../src/editor/templates/import-navigation.ts");

test("F12 follows imports in the same trusted configuration and rejects symlinks and stale lookups", async () => {
  let recognized = true;
  const projects = {
    get: async () => (recognized ? { current: () => true } : undefined),
  };
  registerTemplateImports(
    projects as unknown as Parameters<typeof registerTemplateImports>[0],
  );
  const source = "{% import 'lib/site.jinja' as lib %}{{ lib.title() }}";
  const doc = fakeDocument('value: "' + source + '"', {
    uri: { scheme: "file", path: "/home/configuration.yaml" },
    offsetAt: () => doc.getText().indexOf("title"),
  });
  const resolve = () => languages.resolve(doc, 0, {});
  let symlink = false;
  workspace.fs.stat = async ({ path }: { path: string }) => ({
    type:
      path.endsWith("/lib") && symlink
        ? 66
        : /\.(jinja|yaml)$/.test(path)
          ? 1
          : 2,
    size: 100,
  });
  let opened = 0;
  let edit = false;
  workspace.openTextDocument = async () => {
    opened++;
    if (edit) doc.version++;
    return fakeDocument("{% macro title() %}");
  };
  const result = await resolve();
  assert.equal(result.uri.path, "/home/custom_templates/lib/site.jinja");
  assert.equal(result.range, 9);
  recognized = false;
  assert.equal(await resolve(), undefined);
  doc.uri.path = "/home/custom_templates/source.jinja";
  doc.getText = () => source;
  assert.equal((await resolve()).range, 9);
  symlink = true;
  assert.equal(await resolve(), undefined);
  symlink = false;
  workspace.isTrusted = false;
  assert.equal(await resolve(), undefined);
  assert.equal(opened, 2);
  workspace.isTrusted = true;
  edit = true;
  assert.equal(await resolve(), undefined);
  assert.equal(opened, 3);
  assert.deepEqual(
    languages.selector
      .filter((item: { scheme: string }) => item.scheme === "spook-config")
      .map((item: { pattern: string }) => item.pattern),
    ["**/*.{yaml,yml}", "**/custom_templates/**/*.jinja"],
  );
  edit = false;
  doc.uri.scheme = "spook-config";
  const stat = workspace.fs.stat;
  workspace.fs.stat = async ({ path }: { path: string }) => {
    if (path === "/home/configuration.yaml") throw Error("not shared");
    return stat({ path });
  };
  assert.equal((await resolve()).range, 9);
  recognized = true;
  doc.uri.path = "/home/configuration.yaml";
  doc.getText = () => 'value: "' + source + '"';
  assert.equal((await resolve()).range, 9);
  workspace.fs.stat = async () => {
    throw Error("grant revoked");
  };
  assert.equal(await resolve(), undefined);
  assert.equal(opened, 5);
});
