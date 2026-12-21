import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import type { ConfigurationSource } from "../../../src/editor/configuration/workspace.ts";

// Exercise the real document and range formatter registrations. Keep the
// unrelated navigation and authoring providers idle.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {}, languages = {}, window = {}, commands = {};
  export class RelativePattern { constructor(folder, path) {this.folder=folder;this.path=path} }
  export class Disposable {
    constructor(dispose) {this.dispose=dispose}
    static from(...items) {return new Disposable(() => items.forEach(item => item.dispose()))}
  }
  export class Range {}
  export const TextEdit = {};
  const register = () => new Disposable(() => {});
  export {
    register as registerAnchorNavigation,register as registerAliasCompletion,register as registerAuthoring, register as registerColors, register as registerConfigurationHighlighting,
    register as registerConfigurationOutline, register as registerSelection,
    register as registerScriptCompletion, register as registerConfigurationVariables,
    register as registerConfigurationTriggers, register as registerConfigurationSyntax,
    register as registerCallHierarchy, register as registerConfigurationReferences,
    register as registerIncludeReferences, register as registerIntegrationFixes,
    register as registerMigrationFixes,
  };
`);
const { workspace, languages, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (
      name === "vscode" ||
      (ctx.parentURL?.endsWith("/configuration/file-providers.ts") &&
        name !== "../yaml/format-provider.ts")
    )
      return { shortCircuit: true, url: api };
    return next(name, ctx);
  },
});
const { fileProviders } =
  await import("../../../src/editor/configuration/file-providers.ts");
const { registerFormatting } =
  await import("../../../src/editor/yaml/format-provider.ts");
hooks.deregister();

function host() {
  const events = new Set<(event: unknown) => void>();
  const settings = new Map<string, boolean>();
  const selected: string[] = [];
  const optOut = new Set<string>();
  const associations = new Map<string, Record<string, string>>();
  languages.setTextDocumentLanguage = async (
    doc: TextDocument,
    language: string,
  ) => {
    assert.equal(language, "spook-yaml");
    selected.push(doc.uri.path);
    return doc;
  };
  languages.match = ({ pattern }: { pattern: string }, doc: TextDocument) =>
    pattern === "**/*.yaml" ||
    pattern === "**/" + doc.uri.path ||
    pattern === doc.uri.path
      ? 10
      : 0;
  const active = new Set<string>();
  const history: string[] = [];
  workspace.getConfiguration = (section: string, uri: { path: string }) => ({
    get(key: string, fallback: boolean) {
      if (section === "files" && key === "associations")
        return associations.get(uri.path) ?? fallback;
      if (section === "spook.yaml" && key === "autoSelectLanguage")
        return !optOut.has(uri.path);
      assert.equal(section + "." + key, "spook.yaml.registerFileFormatter");
      return settings.get(uri.path) ?? fallback;
    },
  });
  workspace.onDidChangeConfiguration = (listener: (event: unknown) => void) => {
    events.add(listener);
    return { dispose: () => events.delete(listener) };
  };
  function change(path: string, enabled: boolean) {
    settings.set(path, enabled);
    for (const event of events)
      event({
        affectsConfiguration: (key: string, uri: { path: string }) =>
          key === "spook.yaml.registerFileFormatter" && uri.path === path,
      });
  }
  for (const kind of ["Document", "DocumentRange"]) {
    languages["register" + kind + "FormattingEditProvider"] = (selector: {
      pattern?: { folder: string };
      scheme: string;
    }) => {
      const key = (selector.pattern?.folder ?? selector.scheme) + "/" + kind;
      assert.ok(!active.has(key));
      active.add(key);
      history.push(key);
      return { dispose: () => active.delete(key) };
    };
  }
  const providers = fileProviders(
    {} as Parameters<typeof fileProviders>[0],
    async () => undefined,
  );
  function open(path: string, languageId = "yaml") {
    const doc = {
      uri: { path, scheme: "file" },
      isClosed: false,
      languageId,
    } as unknown as TextDocument;
    const source = {
      folder: path,
      path: "configuration.yaml",
    } as unknown as ConfigurationSource;
    providers.update(doc, source);
    return { doc, source };
  }
  return {
    providers,
    history,
    active,
    events,
    change,
    open,
    selected,
    optOut,
    associations,
  };
}

test("folder settings toggle both local formatters without touching managed drafts", () => {
  const { providers, history, active, events, change, open } = host();
  const registered = new Set<string>();
  commands.registerCommand = (id: string) => {
    registered.add(id);
    return { dispose: () => registered.delete(id) };
  };
  const managed = registerFormatting(
    () => undefined,
    () => undefined,
    {} as Parameters<typeof registerFormatting>[2],
  );
  change("two", false);
  const { doc, source } = open("one");
  open("two");
  assert.deepEqual(
    [...active],
    [
      "spook/Document",
      "spook/DocumentRange",
      "one/Document",
      "one/DocumentRange",
    ],
  );
  providers.update(doc, source);
  change("one", true);
  assert.equal(history.length, 4);
  change("two", true);
  change("one", false);
  assert.deepEqual(
    [...active],
    [
      "spook/Document",
      "spook/DocumentRange",
      "two/Document",
      "two/DocumentRange",
    ],
  );
  providers.remove(doc);
  change("one", true);
  assert.equal(history.length, 6);
  providers.dispose();
  assert.equal(events.size, 0);
  assert.deepEqual([...active], ["spook/Document", "spook/DocumentRange"]);
  assert.ok(registered.has("spook.formatConfiguration"));
  managed.dispose();
  assert.equal(registered.size, 0);
  assert.equal(active.size, 0);
});

test("folder refresh can reuse the provider set and stop tracking unrecognized files", () => {
  const { providers, active, events, change, open } = host();
  open("old");
  providers.dispose();
  const { doc } = open("new");
  change("old", true);
  assert.deepEqual([...active], ["new/Document", "new/DocumentRange"]);
  providers.update(doc, undefined);
  assert.equal(active.size, 0);
  assert.equal(events.size, 0);
});

test("recognized files default to Home Assistant YAML once per document independently of the formatter", () => {
  const { providers, open, selected, change } = host();
  change("configuration.yaml", false);
  const { doc, source } = open("configuration.yaml");
  providers.remove(doc);
  providers.update(doc, source);
  providers.update(doc, undefined);
  providers.update(doc, source);
  open("scripts.yaml", "plaintext");
  open("lamp.yaml", "esphome");
  open("automations.yaml", "spook-yaml");
  assert.deepEqual(selected, ["configuration.yaml", "scripts.yaml"]);
  providers.dispose();
});

test("folder opt-outs and matching file associations preserve ordinary YAML", () => {
  const { providers, open, selected, optOut, associations } = host();
  optOut.add("package.yaml");
  associations.set("configuration.yaml", { "*.yaml": "yaml" });
  associations.set("lights.yaml", { "lights.yaml": "yaml" });
  associations.set("/home/scripts.yaml", { "/home/scripts.yaml": "yaml" });
  associations.set("automations.yaml", { "*.json": "json" });
  for (const file of [...optOut, ...associations.keys()]) open(file);
  assert.deepEqual(selected, ["automations.yaml"]);
  providers.dispose();
});

test("an unrelated file or a manual language change before recognition never triggers a switch", () => {
  const { providers, open, selected } = host();
  const { source } = open("configuration.yaml");
  const doc = {
    uri: { path: "other.yaml", scheme: "file" },
    languageId: "yaml",
    isClosed: false,
  } as unknown as TextDocument;
  providers.update(doc, undefined);
  providers.remove(doc);
  providers.update(doc, {
    ...source,
    path: "other.yaml",
    folder: "second" as unknown as ConfigurationSource["folder"],
  });
  assert.deepEqual(selected, ["configuration.yaml"]);
  providers.dispose();
});
