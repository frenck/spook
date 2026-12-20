import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { studioHome } from "../../src/connection/home.ts";

const api =
  "data:text/javascript,export const window={},workspace={},env={},Uri={parse:value=>value}";
const { window, workspace, env } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { browserHome, openHome } =
  await import("../../src/connection/browser.ts");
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
