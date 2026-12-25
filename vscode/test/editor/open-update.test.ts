import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../src/connection/session.ts";
import {
  type Feature,
  requireSpook,
  SpookTooOld,
  tooOldMessage,
} from "../../src/editor/too-old.ts";
import { useDutch } from "../dutch.ts";

const api =
  "data:text/javascript,export const commands={},window={},workspace={},env={},Uri={parse:value=>value}";
const { env, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
  // Only a test needs to see the whole table, so the module does not export it.
  load(url, context, next) {
    const module = next(url, context);
    return url.endsWith("/too-old.ts?features")
      ? { ...module, source: module.source + "\nexport { features };" }
      : module;
  },
});
const table = "../../src/editor/too-old.ts?features";
const features: Record<Feature, string> = (await import(table)).features;
const { showFailure, tellTooOld } =
  await import("../../src/editor/open-update.ts");
hooks.deregister();

function remote(capabilities: string[] = []) {
  return {
    home: "https://home.example/",
    address: "https://home.example/",
    client: { result: { capabilities } },
  } as unknown as Remote;
}

function host(answer?: string) {
  const messages: string[] = [];
  const quiet: string[] = [];
  const errors: string[] = [];
  const opened: string[] = [];
  window.showInformationMessage = async (text: string, button: string) => {
    messages.push(text + " [" + button + "]");
    return answer;
  };
  window.setStatusBarMessage = (text: string) => quiet.push(text);
  window.showErrorMessage = (text: string) => errors.push(text);
  env.openExternal = async (url: string) => !!opened.push(url);
  return { messages, quiet, errors, opened };
}

test("one connection gets one message with Open Update, then only a quiet line", async () => {
  const h = host();
  const home = remote();
  await tellTooOld(home, "search");
  await tellTooOld(home, "create");
  assert.deepEqual(h.messages, [
    "This needs a newer Spook in Home Assistant: searching your home. [Open Update]",
  ]);
  assert.deepEqual(h.quiet, [
    "$(info) This needs a newer Spook in Home Assistant: creating items.",
  ]);
  assert.deepEqual(h.opened, []);

  // Connected again is a new connection, maybe to another Spook.
  await tellTooOld(remote(), "create");
  assert.equal(h.messages.length, 2);
});

test("Open Update goes to the updates of this home, and says so when it cannot", async () => {
  const h = host("Open Update");
  await tellTooOld(remote(), "search");
  assert.deepEqual(h.opened, ["https://home.example/config/updates"]);
  assert.deepEqual(h.errors, []);

  env.openExternal = async () => false;
  await tellTooOld(remote(), "search");
  assert.deepEqual(h.errors, [
    "Could not open Home Assistant in your browser.",
  ]);
});

test("only an old Spook gets the update message, another failure keeps its own words", async () => {
  const h = host();
  requireSpook(remote(["editor.search"]), "editor.search", "search");
  assert.throws(
    () => requireSpook(remote(), "editor.search", "search"),
    SpookTooOld,
  );
  showFailure(new SpookTooOld(remote(), "search"), "Search failed.");
  assert.equal(h.messages.length, 1);
  showFailure(new Error("The file changed."), "Search failed.");
  showFailure(undefined, "Search failed.");
  assert.deepEqual(h.errors, ["The file changed.", "Search failed."]);
});

test("every feature reads in another language too", (context) => {
  useDutch(context);
  for (const [feature, english] of Object.entries(features)) {
    const message = tooOldMessage(feature as Feature);
    assert.match(message, /nieuwere Spook/);
    if (english !== "X-ray") assert.ok(!message.includes(english), message);
  }
});
