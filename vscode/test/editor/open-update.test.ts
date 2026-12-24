import { useDutch } from "../dutch.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Remote } from "../../src/connection/session.ts";
import {
  requireSpook,
  SpookTooOld,
  tooOldMessage,
  type Feature,
} from "../../src/editor/too-old.ts";

const api =
  "data:text/javascript,export const commands={},window={},workspace={},env={},Uri={parse:value=>value}";
const { env, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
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

test("every feature reads in another language too", async (context) => {
  const source = await readFile(
    new URL("../../src/editor/too-old.ts", import.meta.url),
    "utf8",
  );
  const features = [
    ...source
      .split("const features = {")[1]
      .split("};")[0]
      .matchAll(/^ {2}(\w+): ?\s*"([^"]+)"/gm),
  ];
  assert.ok(features.length > 20);
  useDutch(context);
  for (const [, feature, english] of features) {
    const message = tooOldMessage(feature as Feature);
    assert.match(message, /nieuwere Spook/);
    if (english !== "X-ray") assert.ok(!message.includes(english), message);
  }
});
