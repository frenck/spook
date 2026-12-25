import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const env = {appName:"Visual Studio Code",uriScheme:"vscode",appHost:"desktop",uiKind:1};
  export const ExtensionMode = {Production:1}, UIKind = {Desktop:1};
  export const Uri = { parse: value => value };
  export const workspace = {isTrusted:true}, window = {state:{focused:true}};
`);
const { env, window, workspace, ExtensionMode } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerReview } = await import("../../src/reviews/prompt.ts");
hooks.deregister();

function setup(t: TestContext, marketplace = true) {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: new Date(2026, 0, 10, 12),
  });
  const stored = new Map<string, unknown>();
  const context = {
    subscriptions: [],
    extensionMode: ExtensionMode.Production,
    extension: { id: "frenck.spook", packageJSON: { version: "6.1.243" } },
    globalState: {
      get: (key: string, fallback?: unknown) => stored.get(key) ?? fallback,
      async update(key: string, value: unknown) {
        stored.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
  const document = {
    uri: { scheme: "file", path: "/private.yaml" },
    languageId: "yaml",
    isDirty: true,
    isClosed: false,
    version: 1,
  };
  const prefs = { enabled: true, recognized: true, review: false };
  const prompts: unknown[][] = [];
  const links: string[] = [];
  let change: ((event: unknown) => void) | undefined;
  workspace.onDidChangeTextDocument = (handler: typeof change) => {
    change = handler;
    return {
      dispose() {
        change = undefined;
      },
    };
  };
  workspace.getConfiguration = () => ({ get: () => prefs.enabled });
  window.activeTextEditor = { document };
  window.showInformationMessage = async (...items: unknown[]) => {
    prompts.push(
      items.map((item) =>
        typeof item === "string" ? item : (item as { title: string }).title,
      ),
    );
    return prefs.review ? items[1] : undefined;
  };
  env.openExternal = async (url: string) => {
    links.push(url);
    return true;
  };
  registerReview(context, async () => prefs.recognized, marketplace);
  t.after(() => {
    for (const entry of context.subscriptions) entry.dispose();
  });
  async function advance(ms: number) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  async function edit() {
    document.version++;
    change?.({ document, contentChanges: [{ text: "private edit" }] });
    await setImmediate();
  }
  async function week() {
    for (const interval of [1, 1, 1, 4]) {
      await edit();
      await advance(30_000);
      await advance(interval * 86_400_000 - 30_000);
    }
    await edit();
    assert.deepEqual(prompts, []);
  }
  return { prefs, prompts, links, week, advance, edit };
}

test("ask once after five editing days, a week and 30 idle seconds", async (t) => {
  const host = setup(t);
  await host.week();
  await host.advance(29_999);
  assert.equal(host.prompts.length, 0);
  await host.advance(1);
  assert.equal(host.prompts.length, 1);
  await host.advance(86_400_000);
  await host.edit();
  await host.advance(30_000);
  assert.equal(host.prompts.length, 1);
  assert.deepEqual(host.links, []);
});

test("only Leave a Review opens the fixed Marketplace listing", async (t) => {
  const host = setup(t);
  host.prefs.review = true;
  await host.week();
  await host.advance(30_000);
  assert.ok(host.prompts[0].includes("Leave a Review"));
  assert.deepEqual(host.links, [
    "https://marketplace.visualstudio.com/items?itemName=frenck.spook&ssr=false&utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode#review-details",
  ]);
});

for (const mode of [
  "other distribution",
  "disabled",
  "unrelated YAML",
  "disabled during delay",
]) {
  test("skip the prompt when " + mode, async (t) => {
    const host = setup(t, mode !== "other distribution");
    host.prefs.enabled = mode !== "disabled";
    host.prefs.recognized = mode !== "unrelated YAML";
    await host.week();
    if (mode === "disabled during delay") host.prefs.enabled = false;
    await host.advance(30_000);
    assert.deepEqual(host.prompts, []);
    assert.deepEqual(host.links, []);
  });
}

test("do not interrupt a new edit or a different active document", async (t) => {
  const host = setup(t);
  await host.week();
  await host.advance(29000);
  await host.edit();
  await host.advance(1000);
  assert.equal(host.prompts.length, 0);
  window.activeTextEditor = undefined;
  await host.advance(30000);
  assert.equal(host.prompts.length, 0);
});

test("do not prompt inside Studio even with the release package", async (t) => {
  const original = env.appName;
  env.appName = "code-server";
  t.after(() => {
    env.appName = original;
  });
  const host = setup(t);
  await host.week();
  await host.advance(30000);
  assert.equal(host.prompts.length, 0);
});
