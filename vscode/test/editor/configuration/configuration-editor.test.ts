import assert from "node:assert/strict";
import test from "node:test";

import { linedDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { turns } from "../../wait-for.ts";

const idle = () => ({ dispose() {} });
// Everything the checks register, and nobody looks at.
const quiet = (own: Record<string, unknown>): any =>
  new Proxy(own, { get: (all, name: string) => all[name] ?? idle });
const published = new Map<string, any[]>();
const hovers: any[] = [];

const { workspace, Position, Uri } = fakeVscode({
  commands: quiet({}),
  languages: quiet({
    createDiagnosticCollection: (name: string) => ({
      set: (_: unknown, issues: any[]) => published.set(name, issues),
      delete: () => published.delete(name),
      clear() {},
      dispose() {},
    }),
    getDiagnostics: () => [],
    registerHoverProvider(_: unknown, provider: unknown) {
      hovers.push(provider);
      return idle();
    },
  }),
  window: quiet({ visibleTextEditors: [], tabGroups: quiet({ all: [] }) }),
  workspace: quiet({
    isTrusted: true,
    textDocuments: [],
    createFileSystemWatcher: () => quiet({}),
  }),
});
const { registerConfiguration } =
  await import("../../../src/editor/configuration/configuration-editor.ts");
const { configurationProjects } =
  await import("../../../src/editor/configuration/workspace.ts");

type Options = Parameters<typeof registerConfiguration>[2];

const folder = {
  uri: Uri.from({ scheme: "file", path: "/config" }),
  name: "config",
  index: 0,
};
workspace.workspaceFolders = [folder];
workspace.getWorkspaceFolder = () => folder;

function editor(files: Record<string, string>, open: string, home?: object) {
  let text = files[open];
  const doc = linedDocument(() => text, {
    uri: Uri.joinPath(folder.uri, open),
    languageId: "spook-yaml",
  });
  workspace.textDocuments = [doc];
  const paths = Object.keys(files);
  const pathOf = (uri: { path: string }) =>
    uri.path.slice(folder.uri.path.length + 1);
  workspace.fs = {
    stat: async () => ({ type: 1, size: 1 }),
    readFile: async (uri: { path: string }) =>
      new TextEncoder().encode(files[pathOf(uri)]),
    async readDirectory(uri: { path: string }) {
      const parent = pathOf(uri) && pathOf(uri) + "/";
      const names = new Map<string, number>();
      for (const path of paths) {
        if (!path.startsWith(parent)) continue;
        const [name, ...rest] = path.slice(parent.length).split("/");
        names.set(name, rest.length ? 2 : 1);
      }
      return [...names];
    },
  };

  published.clear();
  hovers.length = 0;
  const subscriptions: { dispose(): void }[] = [];
  const { recheck } = registerConfiguration(
    { subscriptions } as unknown as Parameters<typeof registerConfiguration>[0],
    undefined,
    {
      live: async () => home && { data: home, current: () => true },
    } as unknown as Options,
  );
  async function settled() {
    await turns();
    return (published.get("spook.includes") ?? []).map(
      ({ range, severity, code, message, source }: any) => {
        assert.equal(source, "Spook");
        const { line, character } = range.start;
        return [
          line + 1 + ":" + (character + 1),
          ["error", "warning", "information", "hint"][severity],
          code?.value ?? code ?? message,
        ].join(" ");
      },
    );
  }
  return {
    recheck,
    async hover(line: number, character: number) {
      const position = new Position(line, character);
      for (const provider of hovers) {
        const hover = await provider.provideHover(doc, position, {});
        if (hover) return hover.contents.value;
      }
    },
    settled,
    type(next: string) {
      text = next;
      doc.version++;
    },
    dispose: () => subscriptions.forEach((item) => item.dispose()),
  };
}

// The home still accepts one of these, and stopped accepting the other.
const home = (imports: () => Promise<Set<string>> = async () => new Set()) => ({
  homeAssistantVersion: "2026.5.0",
  importedDomains: imports,
  observeImports: () => () => {},
});

const everything = `homeassistant:
  packages: !include_dir_named packages
nest:
  client_id: !secret
  client_secret: !secret unknown
abode: {}
notify:
  - platform: telegram
sensor: !include missing.yaml
light: !include
rest_command:
  porch:
    urlx: http://example.com
input_number:
  volume:
    min: 10
    max: 1
template:
  - triger: []
automation:
  - alias: &name Porch
    use_blueprint:
      path: gone.yaml
`;
const files = {
  "configuration.yaml": everything,
  "packages/broken.yaml": "script: [1\n",
  "secrets.yaml": "known: 1\n",
};

test("one file shows what every check has to say", async () => {
  const { recheck, settled, hover, dispose } = editor(
    files,
    "configuration.yaml",
    home(),
  );
  recheck();
  assert.deepEqual(await settled(), [
    "9:18 warning Include target not found or unavailable.",
    "10:8 error include.missing-path",
    "4:14 error secret.missing-key",
    "2:32 error include.invalid",
    "21:12 hint anchor.unused",
    "6:1 error configuration.migrated",
    "8:5 warning configuration.deprecated",
    "19:5 error template.configuration",
    "13:5 warning configuration.integration",
    "17:10 warning Set max greater than min.",
    "5:26 warning unknown-secret-key",
    "23:13 warning Blueprint not found in this configuration.",
  ]);
  assert.match(await hover(5, 1), /^\[Home Assistant 2021\.8 release notes\]/);
  assert.match(
    await hover(7, 5),
    /^\[Home Assistant 2026\.11 .*\n\nDeprecation · \[Home Assistant 2025\.11 /,
  );
  dispose();
});

test("a file with automations shows what is wrong in each of them", async () => {
  const text = `- alias: &name Porch
  description: *nobody
- triggers:
    - platform: state
      entity_id: light.hall
      to: on
  conditions:
    - condition: trigger
      id: gone
  actions:
    - delay: {minuts: 5}
`;
  const inAutomations = [
    "11:15 error duration.unit",
    "6:11 warning yaml.quotes",
    "9:11 warning unknown-trigger-id",
  ];
  const withoutId = ["1:3 warning id.missing", "3:3 warning id.missing"];
  for (const [given, expected] of [
    [
      text,
      [
        "2:16 error alias.reference",
        "1:10 hint anchor.unused",
        ...inAutomations,
        ...withoutId,
      ],
    ],
    [
      text.replace("*nobody", "Hall").replace("&name ", ""),
      [...inAutomations, "4:7 warning trigger_platform", ...withoutId],
    ],
  ] as const) {
    const { recheck, settled, dispose } = editor(
      {
        "configuration.yaml": "automation: !include automations.yaml\n",
        "automations.yaml": given,
      },
      "automations.yaml",
    );
    recheck();
    assert.deepEqual(await settled(), expected);
    dispose();
  }
});

test("a mistake in the YAML keeps every deeper check quiet", async () => {
  const { recheck, settled, dispose } = editor(
    { ...files, "configuration.yaml": everything + "broken: [1\n" },
    "configuration.yaml",
    home(),
  );
  recheck();
  assert.deepEqual(await settled(), [
    "9:18 warning Include target not found or unavailable.",
    "10:8 error include.missing-path",
    "4:14 error secret.missing-key",
    "2:32 error include.invalid",
    "24:11 error yaml.syntax",
    "5:26 warning unknown-secret-key",
  ]);
  dispose();
});

test("an answer about an older text shows nothing", async () => {
  let answer!: (imports: Set<string>) => void;
  const { recheck, settled, type, dispose } = editor(
    files,
    "configuration.yaml",
    home(() => new Promise((resolve) => (answer = resolve))),
  );
  recheck();
  await settled();
  type("abode: {}\n");
  answer(new Set());
  assert.deepEqual(await settled(), []);
  dispose();
});

test("closing an editor of a home checks its configuration again, also without an edit", async () => {
  const uri = Uri.from({
    scheme: "spook-config",
    authority: "home",
    path: "/",
  });
  const home = { uri, name: "home", index: 0 };
  workspace.getWorkspaceFolder = () => home;
  const closing: ((doc: unknown) => void)[] = [];
  workspace.onDidCloseTextDocument = (run: (doc: unknown) => void) => {
    closing.push(run);
    return idle();
  };
  const edited: string[] = [];
  const projects = {
    ...configurationProjects(),
    edit: (_: unknown, { path }: { path: string }) => edited.push(path),
  };
  const subscriptions: { dispose(): void }[] = [];
  registerConfiguration(
    { subscriptions } as unknown as Parameters<typeof registerConfiguration>[0],
    projects as unknown as Parameters<typeof registerConfiguration>[1],
  );
  const doc = linedDocument(() => "[]\n", {
    uri: Uri.joinPath(uri, "scripts.yaml"),
    isDirty: false,
  });
  for (const close of closing) close(doc);
  assert.deepEqual(edited, ["/scripts.yaml"]);
  subscriptions.forEach((item) => item.dispose());
  workspace.getWorkspaceFolder = () => folder;
});
