import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { McpStatus } from "../../../src/connection/mcp/status.ts";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(
    "export const commands={},extensions={},window={},workspace={},env={},Uri={parse:value=>value}",
  );
const { commands, extensions, window, workspace, env } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { firstMcpSetup, showMcpStatus } =
  await import("../../../src/connection/mcp/status.ts");
hooks.deregister();

function host() {
  const remote = {
    home: "https://example.org/prefix/",
    name: "Kitchen",
  } as Remote;
  const state = {
    current: remote,
    status: "missing" as McpStatus,
    copilot: true,
    disabled: false,
    mcp: true,
    shown: false,
    action: "",
    messages: [] as string[][],
    opened: [] as string[],
    calls: [] as string[][],
  };
  const context = {
    subscriptions: [],
    globalState: {
      get: () => state.shown,
      update: async (key: string, value: boolean) => {
        assert.equal(key, "spook.mcp.setupShown");
        state.shown = value;
      },
    },
  } as unknown as ExtensionContext;
  workspace.isTrusted = true;
  workspace.getConfiguration = (section: string) => ({
    get: () => (section === "chat" ? state.disabled : state.mcp),
  });
  extensions.getExtension = () => state.copilot;
  commands.executeCommand = (...args: string[]) => state.calls.push(args);
  window.showInformationMessage = async (
    message: string,
    ...actions: { title: string }[]
  ) => {
    state.messages.push([message, ...actions.map((a) => a.title)]);
    return actions.find((x) => x.title === state.action);
  };
  env.openExternal = (address: string) => {
    state.opened.push(address);
    return true;
  };
  const current = () => state.current;
  const schedule = firstMcpSetup(context, current, async () => state.status);
  return { remote, state, schedule, context, current };
}

test("missing MCP offers setup once, preserves browser prefix and stays quiet on reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { schedule, state, remote, context, current } = host();
  state.action = "Open Setup";
  schedule(remote);
  t.mock.timers.tick(3000);
  await tick();
  assert.equal(state.messages.length, 1);
  assert.match(state.messages[0][0], /Kitchen.*Copilot.*Spook’s API/);
  assert.deepEqual(state.opened, [
    "https://example.org/prefix/config/integrations/dashboard/add?domain=mcp_server",
  ]);
  schedule(remote);
  firstMcpSetup(context, current, async () => "missing")(remote);
  t.mock.timers.tick(5000);
  await tick();
  assert.equal(state.messages.length, 1);
});
test("no unsolicited guidance for healthy, disabled, restricted, stale or disposed sessions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const reason of [
    "offered",
    "duplicate",
    "untrusted",
    "disabled",
    "optout",
    "absent",
    "switch",
    "disposed",
    "disconnect",
  ]) {
    const { schedule, state, remote, context } = host();
    if (reason === "offered" || reason === "duplicate") state.status = reason;
    if (reason === "disabled") state.disabled = true;
    if (reason === "optout") state.mcp = false;
    if (reason === "untrusted") workspace.isTrusted = false;
    if (reason === "absent") state.copilot = false;
    schedule(remote);
    if (reason === "switch") state.current = { ...remote };
    if (reason === "disposed")
      context.subscriptions.forEach((d) => d.dispose());
    if (reason === "disconnect") schedule();
    t.mock.timers.tick(5000);
    await tick();
    assert.equal(state.messages.length, 0, reason);
    assert.equal(state.shown, false, reason);
  }
});
test("installed integration opens existing settings, sign-in reconnects and permission checks are explicit", async () => {
  const { state, remote, current } = host();
  state.action = "Check Integration";
  await showMcpStatus(remote, "inactive", current);
  assert.deepEqual(state.opened, [
    "https://example.org/prefix/config/integrations/integration/mcp_server",
  ]);
  state.action = "Reconnect";
  await showMcpStatus(remote, "signin", current);
  assert.deepEqual(state.calls, [["spook.reconnect"]]);
  state.action = "Spook agent tools";
  let inspections = 0;
  await showMcpStatus(remote, "offered", current, async () => {
    inspections++;
  });
  assert.equal(inspections, 1);
  assert.match(state.messages.at(-1)![0], /Missing tools/);
  state.action = "Open Setup";
  const pending = showMcpStatus(remote, "missing", current);
  state.current = { ...remote };
  await pending;
  assert.equal(state.opened.length, 1);
});

test("a repaired connection refreshes a stale setup notice instead of opening the add flow", async () => {
  const { state, remote, current } = host();
  state.action = "Open Setup";
  await showMcpStatus(
    remote,
    "missing",
    current,
    undefined,
    async () => "offered",
  );
  assert.deepEqual(state.opened, []);
  assert.deepEqual(state.calls, [["spook.mcpStatus"]]);
});
