import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Address } from "../../src/connection/home.ts";
import type { EditorClient } from "../../src/protocol/client.ts";
import { SetupRequired } from "../../src/protocol/setup.ts";
import {
  homeassistant,
  marketplace,
  version,
} from "../protocol/onboarding/catalog.ts";

const api =
  "data:text/javascript,export const window={},workspace={isTrusted:true}";
const { window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { flowRequests } =
  await import("../../src/protocol/onboarding/config-flow.ts");
const { setup } = await import("../../src/connection/onboarding.ts");
hooks.deregister();

function session() {
  const controller = new AbortController();
  const catalog = marketplace();
  const handle = setup(
    "https://home.example/" as Address,
    flowRequests("https://home.example/" as Address, () => "secret"),
    version,
    controller.signal,
  );
  const calls: string[] = [];
  const entries: unknown[] = [];
  const request: EditorClient["request"] = async <T>(
    type: string,
    fields?: Record<string, unknown>,
  ) => {
    calls.push(type);
    if (type === "auth/current_user") return { is_admin: true } as T;
    if (type === "manifest/get")
      throw Object.assign(new Error(), { code: "not_found" });
    if (type === "config_entries/get") return entries as T;
    return catalog.request<T>(type, fields);
  };
  workspace.isTrusted = true;
  window.showWarningMessage = async () => undefined;
  const run = (issue: SetupRequired["issue"] = "missing") =>
    handle(new SetupRequired(issue), request, homeassistant);
  return { run, controller, calls, entries };
}

test("installation needs consent for the selected home and a fresh diagnosis", async () => {
  const { run, calls } = session();
  window.showWarningMessage = async (
    message: string,
    options: { modal: boolean; detail: string },
    approve: unknown,
  ) => {
    assert.match(message, /home\.example/);
    assert.ok(options.modal);
    assert.match(options.detail, /frenck\/spook v6\.1\.0/);
    assert.ok(!calls.includes("marketplace/repository/install"));
    return approve;
  };
  assert.equal(await run(), "retry");
  assert.ok(calls.includes("manifest/get"));
  assert.equal(calls.at(-1), "marketplace/repository/install");
  assert.equal(await run(), "manual");
  assert.equal(calls.filter((type) => type.endsWith("/install")).length, 1);
});

test("cancel, manual handoff and a superseded connection never install", async () => {
  for (const choice of [
    undefined,
    "Continue in Home Assistant",
    "Install Spook",
  ]) {
    const { run, controller, calls } = session();
    window.showWarningMessage = async (
      _: string,
      _opts: unknown,
      ...actions: { title: string }[]
    ) => {
      if (choice === "Install Spook") controller.abort();
      return actions.find((item) => item.title === choice);
    };
    assert.equal(
      await run(),
      choice === "Continue in Home Assistant" ? "manual" : "cancel",
    );
    assert.ok(!calls.includes("marketplace/repository/install"));
  }
});

test("untrusted workspaces and inactive entries cannot initiate setup", async () => {
  const { run, calls } = session();
  assert.equal(await run("inactive"), "manual");
  assert.equal(await run("disabled"), "manual");
  workspace.isTrusted = false;
  assert.equal(await run(), "cancel");
  assert.deepEqual(calls, []);
});

test("setup requires a separate confirmation and retries once", async (t) => {
  const { run } = session();
  const flow = { handler: "spook", flow_id: "a".repeat(32) };
  const requests = [
    { ...flow, type: "form", step_id: "user", data_schema: [] },
    { ...flow, type: "create_entry", result: { domain: "spook" } },
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(requests.shift()),
  );
  window.showWarningMessage = async (
    _: string,
    _opts: unknown,
    approve: unknown,
  ) => {
    assert.equal(requests.length, 1);
    return approve;
  };
  assert.equal(await run("unconfigured"), "retry");
  assert.equal(await run("unconfigured"), "manual");
  assert.equal(requests.length, 0);
});

test("a disabled entry stays manual without a prompt or install", async () => {
  const { run, entries, calls } = session();
  let asked = false;
  entries.push({ disabled_by: "user" });
  window.showWarningMessage = async () => {
    asked = true;
    return undefined;
  };
  assert.equal(await run(), "manual");
  assert.ok(!asked);
  assert.deepEqual(calls, ["config_entries/get"]);
});

test("an entry appearing during approval blocks installation", async () => {
  const { run, entries, calls } = session();
  window.showWarningMessage = async (
    _: string,
    _opts: unknown,
    approve: unknown,
  ) => {
    entries.push({ disabled_by: "user" });
    return approve;
  };
  assert.equal(await run(), "manual");
  assert.ok(!calls.includes("marketplace/repository/install"));
});
