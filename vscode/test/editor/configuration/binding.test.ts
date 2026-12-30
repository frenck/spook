import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext, WorkspaceFolder } from "vscode";

import manifest from "../../../package.json" with { type: "json" };
import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { Unready } from "../../../src/connection/status-bar.ts";
import type { ConfigurationSource } from "../../../src/editor/configuration/workspace.ts";
import { fakeDocument } from "../../document.ts";
import {
  commands,
  languages,
  registerBindings,
  window,
  workspace,
} from "./configuration-host.ts";
import { workspaceFolder } from "./files.ts";

function document(root: WorkspaceFolder) {
  return fakeDocument("", { ...root });
}
const configurationFolder = (name: string) => {
  const root = workspaceFolder(name, "spook-config");
  return { ...root, uri: root.uri.with({ authority: name }) };
};
const first = document(workspaceFolder("house"));
const second = document(workspaceFolder("cabin", "vscode-remote"));
const house = { home: "https://example.test/house/", name: "House" } as Remote;
const cabin = { home: "https://example.test/cabin/", name: "Cabin" } as Remote;
const key = (root: WorkspaceFolder) =>
  "spook.configurationHome:" + root.uri.toString();

function host(
  area?: string,
  limited = false,
  initial = house,
  mounted?: WorkspaceFolder,
  path = "file.yaml",
  inStudio = false,
) {
  commands.executeCommand = async () => {};
  const state = new Map<string, unknown>();
  const global = new Map<string, unknown>();
  const errors: string[] = [];
  const resumed: string[] = [];
  const status = { text: "", detail: "", command: { command: "" } };
  const capabilities = ["target.registry"];
  let remote = { ...initial, client: { result: { capabilities } } } as Remote;
  let unready: Unready | undefined;
  let checksNames = true;
  let configurationChanged: (event: {
    affectsConfiguration: (key: string) => boolean;
  }) => void;
  const source = (root: WorkspaceFolder) =>
    ({
      folder: root,
      path,
      data: {
        area: () => area,
        domain: () => (path === "file.yaml" ? undefined : "automation"),
        limited,
        dashboardRoutes: () => [{ file: "file.yaml", start: 0, end: 0 }],
      },
      current: () => true,
    }) as unknown as ConfigurationSource;
  // Which home a configuration folder is from is known on this computer only.
  if (mounted)
    global.set("spook.workspaceRoots", [
      { home: house.home, uri: mounted.uri.toString() },
    ]);
  const context = {
    globalState: {
      get: (name: string, none: unknown) => global.get(name) ?? none,
      update: (name: string, value: unknown) => global.set(name, value),
    },
    workspaceState: {
      get: (name: string) => state.get(name),
      update: (name: string, value: unknown) => state.set(name, value),
    },
    subscriptions: [],
  } as unknown as ExtensionContext;
  Object.assign(workspace, {
    isTrusted: true,
    getConfiguration: (section: string) => ({
      get: (name: string) => {
        assert.equal(section + "." + name, "spook.checks.namesAndFields");
        return checksNames;
      },
    }),
    onDidChangeConfiguration: (handler: typeof configurationChanged) => {
      configurationChanged = handler;
    },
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
  const projects = {
    get: async (root: WorkspaceFolder) => source(root),
  } as unknown as Parameters<typeof registerBindings>[1];
  const binding = registerBindings(context, projects, {
    current: () => remote,
    select: async () => (remote = cabin),
    changed: () => {},
    async connectLinked(home) {
      resumed.push(home);
      return (remote = home === house.home ? house : cabin);
    },
    unready: () => unready,
    inStudio,
  });
  return {
    state,
    global,
    capabilities,
    // No home, and what keeps the Spook of one from running.
    away(reason?: Unready) {
      remote = undefined as unknown as Remote;
      unready = reason;
    },
    async setChecksNames(enabled: boolean) {
      checksNames = enabled;
      configurationChanged({
        affectsConfiguration: (key) => key === "spook.checks.namesAndFields",
      });
      await setImmediate();
    },
    errors,
    resumed,
    status,
    binding,
    source,
    run: (command: string) => commands[command](),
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
    ...items: { title: string }[]
  ) => {
    if (!options.modal) return;
    prompts.push(message);
    return items[prompts.length === 1 ? 1 : 0];
  };
  await h.run("spook.linkConfiguration");
  assert.deepEqual(h.errors, []);
  assert.equal(prompts[0], "Link cabin to House?");
  assert.equal(prompts[1], "Link cabin to Cabin?");
  assert.equal(h.global.get(key(second)), cabin.home);
  assert.equal(h.global.has(key(first)), false);
  assert.equal(h.binding.matches(h.source(second)), true);
});

// On a network share, a folder can get another date. To VS Code that is another
// workspace, with nothing in it.
test("a linked folder stays linked in another workspace, until it is unlinked", async () => {
  function open(global = new Map<string, unknown>()) {
    const h = host();
    for (const [key, value] of global) h.global.set(key, value);
    window.activeTextEditor = { document: first };
    window.showInformationMessage = async (
      _message: string,
      _options: unknown,
      answer: unknown,
    ) => answer;
    return h;
  }

  const linking = open();
  await linking.run("spook.linkConfiguration");
  assert.equal(linking.state.size, 0);

  const next = open(linking.global);
  assert.ok(next.binding.linked(first));
  await next.run("spook.unlinkConfiguration");
  assert.equal(open(next.global).binding.linked(first), false);
  assert.deepEqual([...linking.errors, ...next.errors], []);
});

test("linking tells what is sent, when, and which settings turn it off", async () => {
  const h = host();
  window.activeTextEditor = { document: first };
  let detail = "";
  window.showInformationMessage = async (
    _message: string,
    options: { detail: string },
  ) => {
    ({ detail } = options);
  };
  await h.run("spook.linkConfiguration");
  assert.match(detail, /sends the automation, script or template/);
  assert.match(detail, /when you open or change it, also before you save/);
  assert.doesNotMatch(detail, /optional/i);
  // The settings it names exist, and are on until somebody turns them off.
  const settings = Object.assign(
    {},
    ...[manifest.contributes.configuration]
      .flat()
      .map(({ properties }) => properties),
  );
  for (const setting of ["spook.checks.askHome", "spook.live.feedback"]) {
    assert.ok(detail.includes(setting));
    assert.ok(![false, "off"].includes(settings[setting].default), setting);
  }
  assert.equal(h.state.size + h.global.size, 0);
});

test("Studio folder links show the app name and retain the exact internal home", async () => {
  const h = host(undefined, false, {
    ...house,
    home: studioHome,
    name: undefined,
  });
  h.global.set(key(second), cabin.home);
  window.activeTextEditor = { document: first };
  const prompts: string[] = [];
  window.showInformationMessage = async (
    message: string,
    _options: unknown,
    link: unknown,
  ) => {
    prompts.push(message);
    return prompts.length === 1 ? link : undefined;
  };
  await h.run("spook.linkConfiguration");
  assert.equal(h.global.get(key(first)), studioHome);
  assert.ok(h.binding.matches(h.source(first)));
  await h.binding.refresh();
  assert.match(h.status.detail, /Suggestions from Studio Code Server/);
  await h.run("spook.linkConfiguration");
  await h.run("spook.unlinkConfiguration");
  assert.equal(prompts.length, 3);
  for (const prompt of prompts) {
    assert.match(prompt, /Studio Code Server/);
    assert.doesNotMatch(prompt, /studio-code-server\.invalid/);
  }
  window.activeTextEditor = undefined;
  window.showQuickPick = async (items: { description: string }[]) => {
    assert.deepEqual(
      items.map((item) => item.description),
      ["Studio Code Server", "example.test"],
    );
  };
  await h.run("spook.unlinkConfiguration");
  assert.deepEqual(h.errors, []);
});

const studio = { ...house, home: studioHome } as Remote;
const own = document(workspaceFolder("config"));
const offline = "spook.configurationOffline:" + own.uri.toString();

function inApp(folder = own, remote = studio, inStudio = true) {
  const h = host(undefined, false, remote, undefined, undefined, inStudio);
  workspace.workspaceFolders = [folder];
  window.activeTextEditor = { document: folder };
  return h;
}

test("the folder of the home Studio runs on is linked without a question", async () => {
  const h = inApp();
  window.showInformationMessage = async () => assert.fail("Nobody is asked");
  await h.binding.refresh();
  await setImmediate();
  assert.ok(h.binding.linked(own));
  assert.match(h.status.text, /Linked$/);
  assert.match(h.status.detail, /Suggestions from/);
  // Nobody chose anything, so there is nothing to remember.
  assert.equal(h.state.size + h.global.size, 0);
});

test("only the own folder of the own home is linked by itself", async () => {
  for (const folder of [
    document(workspaceFolder("share")),
    document(workspaceFolder("config/www")),
    document(workspaceFolder("config", "memfs")),
  ])
    assert.equal(inApp(folder).binding.linked(folder), false);
  assert.equal(inApp(own, cabin).binding.linked(own), false, "another home");
  assert.equal(inApp(own, studio, false).binding.linked(own), false, "outside");

  const h = inApp();
  workspace.isTrusted = false;
  assert.equal(h.binding.linked(own), false, "an untrusted workspace");
});

test("an own folder that a person unlinked stays that way until they link it", async () => {
  const h = inApp();
  const messages: string[] = [];
  window.showInformationMessage = async (
    message: string,
    _options: unknown,
    first: unknown,
  ) => {
    messages.push(message);
    return first;
  };
  await h.run("spook.unlinkConfiguration");
  assert.deepEqual(h.errors, []);
  assert.equal(h.binding.linked(own), false);

  // The same folder in another workspace only has what is kept for all of them,
  // and asks nothing either.
  const next = inApp();
  for (const [key, value] of h.global) next.global.set(key, value);
  window.showInformationMessage = async () => assert.fail("Nobody is asked");
  await next.binding.refresh();
  await setImmediate();
  assert.match(next.status.text, /Local YAML$/);
  assert.equal(next.status.command.command, "spook.linkConfiguration");

  window.showInformationMessage = async (
    _message: string,
    _options: unknown,
    link: unknown,
  ) => link;
  await next.run("spook.linkConfiguration");
  assert.deepEqual(next.errors, []);
  assert.ok(next.binding.linked(own));
  // Linking it again counts everywhere as well.
  const third = inApp();
  for (const [key, value] of next.global) third.global.set(key, value);
  assert.ok(third.binding.linked(own));

  // And so does a no after that, where somebody linked it by hand.
  next.global.set(offline, true);
  assert.equal(next.binding.linked(own), false);
});

// VS Code hands out the folder the way it was opened.
const slash = document(workspaceFolder("config/"));

for (const [folder, other] of [
  [own, slash],
  [slash, own],
])
  test(`a no for ${folder.uri} is one for ${other.uri} as well`, async () => {
    const h = inApp(folder);
    window.showInformationMessage = async (
      _message: string,
      _options: unknown,
      first: unknown,
    ) => first;
    await h.run("spook.unlinkConfiguration");
    assert.deepEqual(h.errors, []);

    const next = inApp(other);
    for (const [key, value] of h.global) next.global.set(key, value);
    assert.equal(next.binding.linked(other), false);
    window.showInformationMessage = async () => assert.fail("Nobody is asked");
    await next.binding.refresh();
    await setImmediate();
    assert.deepEqual(next.errors, []);
  });

for (const [folder, other] of [
  [own, slash],
  [slash, own],
])
  test(`another home for ${folder.uri} is the one of ${other.uri} as well`, async () => {
    // The same folder, opened in one way or the other.
    function open(folder: typeof own, global: Map<string, unknown>) {
      const h = inApp(folder, cabin);
      for (const [key, value] of global) h.global.set(key, value);
      window.showInformationMessage = async (
        _message: string,
        _options: unknown,
        first: unknown,
      ) => first;
      return h;
    }

    // The link from before for the other way does not win from the new one.
    const linking = open(folder, new Map([[key(other), house.home]]));
    await linking.run("spook.linkConfiguration");
    const h = open(other, linking.global);
    assert.ok(h.binding.linked(other));

    h.global.set(key(folder), cabin.home).set(key(other), cabin.home);
    await h.run("spook.unlinkConfiguration");
    assert.deepEqual([...linking.errors, ...h.errors], []);
    for (const opened of [own, slash]) {
      assert.equal(h.global.get(key(opened)), undefined);
      assert.equal(open(opened, h.global).binding.linked(opened), false);
    }
  });

for (const kept of ["state", "global"] as const)
  test(`an older no counts in both ways to write the folder: ${kept}`, async () => {
    for (const key of [offline, offline + "/"])
      for (const folder of [own, slash]) {
        const h = inApp(folder);
        h[kept].set(key, true);
        assert.equal(h.binding.linked(folder), false);

        window.showInformationMessage = async (
          _message: string,
          _options: unknown,
          link: unknown,
        ) => link;
        await h.run("spook.linkConfiguration");
        assert.deepEqual(h.errors, []);
        assert.ok(h.binding.linked(folder));
      }
  });

test("linking the own folder to another home is no yes to its own", async () => {
  const h = inApp(own, cabin);
  h.global.set(offline, true);
  window.showInformationMessage = async (
    _message: string,
    _options: unknown,
    link: unknown,
  ) => link;
  await h.run("spook.linkConfiguration");
  assert.deepEqual(h.errors, []);
  assert.ok(h.binding.linked(own));
  assert.equal(h.global.get(offline), true);
});

test("Keep Offline from before counts for the own folder too", async () => {
  const h = inApp();
  h.state.set(offline, true);
  assert.equal(h.binding.linked(own), false);

  h.global.set(key(own), studioHome);
  assert.ok(h.binding.linked(own));
});

test("a home that a person chose for the own folder stays", () => {
  const h = inApp(own, cabin);
  h.global.set(key(own), cabin.home);
  assert.ok(h.binding.linked(own));
});

test("a linked folder says what keeps Spook from running, and starts the steps", async () => {
  for (const [issue, state, step] of [
    ["missing", "Not Installed", "Install Spook…"],
    ["unconfigured", "Not Set Up", "Set Up Spook…"],
    ["disabled", "Disabled", "Enable Spook…"],
  ] as const) {
    const h = inApp();
    h.away({ place: { home: studioHome }, issue });
    await h.binding.refresh();
    assert.equal(h.status.text, "$(info) Spook · " + state);
    assert.match(h.status.detail, /needs Spook to give you suggestions\.$/);
    assert.doesNotMatch(h.status.detail, /studio-code-server/);
    assert.deepEqual(h.status.command, {
      command: "spook.connection",
      title: step,
    });
  }

  // Another home without Spook says nothing about this folder.
  const h = inApp();
  h.away({ place: { home: cabin.home }, issue: "missing" });
  await h.binding.refresh();
  assert.match(h.status.text, /Link paused$/);
});

test("resuming a paused Studio link displays the app name and uses its stored identity", async () => {
  const h = host();
  h.global.set(key(first), studioHome);
  window.activeTextEditor = { document: first };
  await h.binding.refresh();
  assert.match(h.status.detail, /Connect to Studio Code Server/);
  window.showInformationMessage = async (message: string) => {
    assert.match(message, /Connect to Studio Code Server for/);
    return "Connect";
  };
  await h.run("spook.resumeConfiguration");
  assert.deepEqual(h.resumed, [studioHome]);
});

test("a paused folder resumes its exact URL without changing sibling links", async () => {
  const h = host();
  h.global.set(key(first), house.home);
  h.global.set(key(second), cabin.home);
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
  assert.equal(h.global.get(key(first)), house.home);
});

test("an unlinked active folder does not hide a linked sibling", async () => {
  const h = host();
  h.global.set(key(second), cabin.home);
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
      h.global.set(key(second), cabin.home);
      window.showInformationMessage = async (
        _message: string,
        _options: unknown,
        confirm: string,
      ) => {
        if (change === "trust") workspace.isTrusted = false;
        else h.global.set(key(second), "https://changed.example/");
        return confirm;
      };
      await h.run("spook." + operation + "Configuration");
      assert.deepEqual(h.resumed, []);
      assert.equal(
        h.global.get(key(second)),
        change === "trust" ? cabin.home : "https://changed.example/",
      );
      assert.match(h.errors[0], /changed/);
    }
  }
});

test("resume finds a paused sibling while editing the connected folder", async () => {
  const h = host();
  h.global.set(key(first), house.home);
  h.global.set(key(second), cabin.home);
  window.activeTextEditor = { document: first };
  window.showInformationMessage = async () => "Connect";
  await h.run("spook.resumeConfiguration");
  assert.deepEqual(h.resumed, [cabin.home]);
});

test("language status describes local checks independently of the connection", async () => {
  for (const [area, scope] of [
    ["dashboard", "dashboard navigation and gestures"],
    ["themes:named", "theme structure"],
    ["scene", "scene structure"],
    ["sentences", "custom sentences"],
    ["template", "template structure"],
  ]) {
    const h = host(area);
    window.activeTextEditor = { document: first };
    await h.binding.refresh();
    assert.ok(h.status.detail.includes(scope));
    assert.match(h.status.detail, /Link this folder/);
    h.global.set(key(first), cabin.home);
    await h.binding.refresh();
    assert.ok(h.status.detail.includes(scope));
    assert.match(h.status.detail, /Connect to/);
    assert.doesNotMatch(h.status.detail, /target checks/);
  }
});

test("language status reports recognized flows and incomplete checks", async () => {
  const h = host("package", true);
  h.global.set(key(first), house.home);
  const doc = document(first);
  window.activeTextEditor = { document: doc };
  doc.getText = () => "automation:\n  - alias: Door\n    actions: []";
  await h.binding.refresh();
  assert.match(h.status.detail, /automation steps/);
  assert.match(h.status.detail, /target checks/);
  assert.match(h.status.detail, /scan was incomplete/);
  doc.version++;
  doc.getText = () => "automation: [";
  await h.binding.refresh();
  assert.match(h.status.detail, /syntax errors/);
  assert.doesNotMatch(h.status.detail, /automation steps|target checks/);
});

test("unclassified fragments do not promise structural checks", async () => {
  const h = host();
  window.activeTextEditor = { document: first };
  await h.binding.refresh();
  assert.match(
    h.status.detail,
    /^Local checks cover YAML syntax and includes\. Link this folder/,
  );
});

test("linked target status follows automatic checks and the home’s registry capability", async () => {
  const h = host("package");
  h.global.set(key(first), house.home);
  const doc = document(first);
  doc.getText = () => "script:\n  night:\n    sequence: []";
  window.activeTextEditor = { document: doc };
  await h.binding.refresh();
  assert.match(h.status.detail, /target checks/);
  await h.setChecksNames(false);
  assert.doesNotMatch(h.status.detail, /target checks/);
  assert.match(h.status.detail, /Suggestions from/);
  await h.setChecksNames(true);
  assert.match(h.status.detail, /target checks/);
  h.capabilities.length = 0;
  await h.binding.refresh();
  assert.doesNotMatch(h.status.detail, /target checks/);
  assert.match(h.status.detail, /script steps/);
});

test("advertise linked dashboard target checks only on readable views", async () => {
  const h = host("dashboard");
  h.global.set(key(first), house.home);
  const doc = document(first);
  window.activeTextEditor = { document: doc };
  for (const [text, expected] of [
    ["views: [{cards: [{type: tile, entity: light.hall}]}]", true],
    ["strategy: {type: original-states}", false],
    ["views: [{strategy: {type: custom:rooms}}]", false],
    ["views: !include views.yaml", false],
    ["views: [", false],
  ] as const) {
    doc.getText = () => text;
    doc.version++;
    await h.binding.refresh();
    assert.equal(h.status.detail.includes("target checks"), expected, text);
  }
});

test("a mounted Home Assistant file has no folder linking action", async () => {
  const h = host();
  const mounted = document(configurationFolder("remote"));
  workspace.workspaceFolders = [mounted];
  window.activeTextEditor = { document: mounted };
  await h.binding.refresh();
  assert.equal(h.status.command, undefined);
  assert.doesNotMatch(h.status.detail, /Link this folder/);
});

test("mounted YAML gets live data only from the registered home and matching workspace", async () => {
  const mounted = document(configurationFolder("remote"));
  const h = host(undefined, false, house, mounted);
  workspace.workspaceFolders = [mounted];
  window.activeTextEditor = { document: mounted };
  await h.binding.refresh();
  assert.ok(h.binding.matches(h.source(mounted)));
  assert.match(h.status.detail, /Suggestions from example.test/);
  assert.equal(h.status.command, undefined);
  assert.ok(!h.binding.linked(configurationFolder("other")));
  workspace.isTrusted = false;
  assert.ok(!h.binding.linked(mounted));
  const other = host(undefined, false, cabin, mounted);
  other.state.set(key(mounted), cabin.home);
  assert.ok(!other.binding.linked(mounted));
});

test("instruction context changes only on section transitions and clears on stale edits", async () => {
  const h = host("package");
  const text = "automation: []\nscript: {}";
  const doc = {
    ...first,
    getText: () => text,
    offsetAt: (offset: number) => offset,
  };
  const editor = { document: doc, selection: { active: 1 } };
  window.activeTextEditor = editor;
  const topics: string[] = [];
  commands.executeCommand = (_name: string, key: string, value: string) => {
    if (key === "spook.fileTopics") topics.push(value);
  };
  await h.binding.refresh();
  h.binding.updateTopics();
  editor.selection.active = text.indexOf("script");
  h.binding.updateTopics();
  doc.version++;
  h.binding.updateTopics();
  assert.deepEqual(topics, ["packages automation", "packages script", ""]);
});

test("checks for flows are offered on linked flows and not on blueprints", async () => {
  const flow = "- triggers: []\n  actions: []\n";
  const blueprint =
    "blueprint: {name: Hall, domain: automation}\ntriggers: []\nactions: []\n";
  for (const [path, text, offered] of [
    ["automations.yaml", flow, true],
    ["blueprints/automation/hall.yaml", blueprint, false],
  ] as const) {
    const h = host("automation", false, house, undefined, path);
    h.global.set(key(first), house.home);
    const contexts = new Map<string, unknown>();
    commands.executeCommand = async (
      _command: string,
      name: string,
      value: unknown,
    ) => {
      contexts.set(name, value);
    };
    window.activeTextEditor = { document: { ...first, getText: () => text } };
    await h.binding.refresh();
    assert.equal(contexts.get("spook.linkedEditor"), true, path);
    assert.equal(contexts.get("spook.linkedFlows"), offered, path);
  }
});
