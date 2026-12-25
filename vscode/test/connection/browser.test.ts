import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { studioHome } from "../../src/connection/home.ts";

const api =
  "data:text/javascript,export const commands={},window={},workspace={},env={},Uri={parse:value=>value}";
const { commands, window, workspace, env } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { browserHome, openHome } =
  await import("../../src/connection/browser.ts");
const { openHomeTab, openTab } =
  await import("../../src/connection/integrated-browser.ts");
hooks.deregister();

function studio(saved?: string, entered?: string) {
  const writes: unknown[][] = [];
  const opened: string[] = [];
  let prompts = 0;
  workspace.getConfiguration = (section: string) => {
    assert.equal(section, "spook.studio");
    return {
      get(key: string) {
        assert.equal(key, "browserUrl");
        return saved;
      },
      async update(...args: unknown[]) {
        writes.push(args);
      },
    };
  };
  window.showInputBox = async () => {
    prompts++;
    return entered;
  };
  env.openExternal = async (url: string) => {
    opened.push(url);
    return true;
  };
  return { writes, opened, prompts: () => prompts };
}

test("Studio keeps a saved browser path prefix without prompting or rewriting it", async () => {
  const h = studio("https://example.org/proxy/home");
  assert.equal(
    await browserHome(studioHome),
    "https://example.org/proxy/home/",
  );
  await openHome(studioHome);
  assert.deepEqual(h.opened, ["https://example.org/proxy/home/"]);
  assert.deepEqual(h.writes, []);
  assert.equal(h.prompts(), 0);
});

test("Studio saves a manually entered browser prefix in user settings", async () => {
  const h = studio(undefined, "https://example.org/proxy/home");
  window.showQuickPick = async (items: { label: string }[]) => {
    assert.deepEqual(
      items.map(({ label }) => label),
      ["https://example.org/", "https://example.org/proxy/home/"],
    );
    return items[1];
  };
  await openHome(studioHome);
  assert.deepEqual(h.writes, [
    ["browserUrl", "https://example.org/proxy/home/", true],
  ]);
  assert.deepEqual(h.opened, ["https://example.org/proxy/home/"]);
});

for (const saved of [true, false]) {
  test(`Studio rejects a ${saved ? "saved" : "manual"} ingress URL behind a proxy`, async () => {
    const ingress = "https://example.org/proxy/api/hassio_ingress/fake-token/";
    const h = saved ? studio(ingress) : studio(undefined, ingress);
    await assert.rejects(openHome(studioHome), (error: Error) => {
      assert.match(error.message, /Home Assistant|ingress/i);
      assert.doesNotMatch(error.message, /fake-token/);
      return true;
    });
    assert.equal(h.prompts(), saved ? 0 : 1);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.opened, []);
  });
}

test("Studio asks to replace a saved doubly encoded ingress path without opening it", async () => {
  const h = studio(
    "https://example.org/proxy/api%252Fhassio_ingress%252Ffake-token/",
  );
  await assert.rejects(openHome(studioHome), (error: Error) => {
    assert.match(error.message, /Replace .*spook\.studio\.browserUrl/);
    assert.doesNotMatch(error.message, /fake-token/);
    return true;
  });
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.writes, []);
});

test("unusable saved Studio addresses point to the setting without showing the URL", async () => {
  for (const address of [
    "http://supervisor/core",
    "https://private.invalid/",
    "https://[private",
  ]) {
    const h = studio(address);
    await assert.rejects(openHome(studioHome), (error: Error) => {
      assert.match(error.message, /spook\.studio\.browserUrl/);
      assert.doesNotMatch(error.message, /private|supervisor/);
      return true;
    });
    assert.deepEqual(h.opened, []);
    assert.deepEqual(h.writes, []);
  }
});

test("cancelling the Studio browser address leaves settings and browser alone", async () => {
  const h = studio();
  await openHome(studioHome);
  assert.equal(h.prompts(), 1);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.opened, []);
});

test("open the trusted home in VS Code from Welcome and leave active work alone", async () => {
  const home = "https://home.example/prefix/";
  const remote = { home } as import("../../src/connection/session.ts").Remote;
  const calls: unknown[][] = [];
  const open = "workbench.action.browser.open";
  commands.getCommands = async () => [open];
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  workspace.isTrusted = true;
  let enabled = true;
  workspace.getConfiguration = () => ({ get: () => enabled });
  window.tabGroups = {
    all: [
      { tabs: [{ input: { viewType: "mainThreadWebview-spook.welcome" } }] },
    ],
  };
  const run = (automatic = true) =>
    openHomeTab(remote, () => remote, automatic);
  await run();
  assert.deepEqual(calls, [[open, { url: home, reuseUrlFilter: home }]]);
  calls.length = 0;
  window.tabGroups.all[0].tabs = [{ input: { uri: "file:///example.yaml" } }];
  await run();
  window.tabGroups.all = [];
  enabled = false;
  await run();
  enabled = true;
  const studioRemote = { ...remote, home: studioHome };
  await openHomeTab(studioRemote, () => studioRemote, true);
  enabled = false;
  assert.deepEqual(calls, []);
  await run(false);
  assert.equal(calls.length, 1);
  enabled = true;
  commands.getCommands = async () => [];
  window.showInformationMessage = () => "Open in External Browser";
  await run();
  assert.equal(calls.length, 1);
  await run(false);
  assert.deepEqual(calls[1], ["spook.openHome"]);
  commands.getCommands = async () => {
    workspace.isTrusted = false;
    return [open];
  };
  await run(false);
  assert.equal(calls.length, 2);
});

test("the browser alone gets the proof and a stale home never opens", async () => {
  const home = "https://home.example/";
  const calls: unknown[][] = [];
  let digest = "";
  let ready = true;
  let active = true;
  const remote = {
    home,
    address: home,
    client: {
      async request(type: string, fields: { origin: string; digest: string }) {
        assert.equal(type, "spook/editor/browser");
        assert.equal(fields.origin, "https://home.example");
        digest = fields.digest;
        return ready;
      },
    },
  } as unknown as import("../../src/connection/session.ts").Remote;
  const open = "workbench.action.browser.open";
  commands.getCommands = async () => [open];
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  workspace.isTrusted = true;
  const run = () =>
    openHomeTab(remote, () => (active ? remote : undefined), false);
  await run();
  const address = (calls[0][1] as { url: string }).url;
  assert.match(
    address,
    /^https:\/\/home\.example\/api\/spook\/editor\/browser#[a-f0-9]{64}$/,
  );
  const { createHash } = await import("node:crypto");
  assert.equal(
    createHash("sha256").update(new URL(address).hash.slice(1)).digest("hex"),
    digest,
  );
  ready = false;
  await run();
  assert.deepEqual(calls[1], [open, { url: home, reuseUrlFilter: home }]);
  active = false;
  await run();
  assert.equal(calls.length, 2);
});

test("authenticated detail tabs reuse the exact destination and keep IDs in the fragment", async () => {
  const home = "https://home.example/";
  const remote = {
    home,
    address: home,
    client: { request: async () => true },
  } as unknown as import("../../src/connection/session.ts").Remote;
  const calls: { url: string; reuseUrlFilter: string }[] = [];
  workspace.isTrusted = true;
  commands.getCommands = async () => ["workbench.action.browser.open"];
  commands.executeCommand = (_: string, options: (typeof calls)[number]) =>
    calls.push(options);
  for (const [kind, id, path] of [
    ["entity", "light.hall", "entities?search="],
    ["device", "b".repeat(32), "devices/device/"],
    ["helper", "input_number.lux", "helpers?search="],
  ] as const) {
    assert.ok(await openTab(remote, () => true, { kind, id }));
    const { url, reuseUrlFilter } = calls.pop()!;
    assert.equal(reuseUrlFilter, home + "config/" + path + id);
    const landing = new URL(url);
    assert.equal(landing.search, "?page=" + kind);
    assert.match(landing.hash.slice(1, 65), /^[a-f0-9]{64}$/);
    assert.equal(landing.hash.slice(65), "&" + id);
  }
  assert.equal(
    await openTab(remote, () => true, { kind: "device", id: "../other" }),
    false,
  );
  assert.equal(calls.length, 0);
});
