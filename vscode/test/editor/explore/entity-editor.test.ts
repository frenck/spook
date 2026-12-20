import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, env = {}, workspace = {};
  export const Uri = { parse: value => value }, Selection = class {};
  export const tree = {};
  export const entityTree = () => tree;
  export const registerGraph = () => ({});
  function idle() {}
  export {
    idle as firmwareNavigation, idle as devices, idle as registerWatch,
    idle as browseXray, idle as sourceEntity, idle as registerEntityDrop,
    idle as pickEntity, idle as inspectEntity, idle as compareTarget,
    idle as explainTarget, idle as pickDocumentEntity, idle as pickEntityUse
  };
`);
const { commands, env, workspace, tree } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode" ||
      (context.parentURL?.endsWith("/explore/entity-editor.ts") &&
        !name.startsWith("../../connection/") &&
        name !== "../drafts/draft.ts")
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerEntities } =
  await import("../../../src/editor/explore/entity-editor.ts");
hooks.deregister();

test("open device registry pages only for current selections on the same home", async () => {
  const calls = new Map<string, (row: unknown) => Promise<void>>();
  commands.registerCommand = (
    id: string,
    run: (row: unknown) => Promise<void>,
  ) => calls.set(id, run);
  const links: string[] = [];
  env.openExternal = (link: string) => {
    links.push(link);
    return true;
  };
  const base = "https://home.test/prefix/";
  const devices = [
    { id: "a".repeat(32) },
    { id: "b".repeat(32), esphome: true },
    { id: "../other" },
  ];
  tree.selectedDevice = (row: unknown) =>
    devices.find((device) => device === row);
  let current: Remote | undefined = { home: base } as Remote;
  registerEntities(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => current,
    async () => undefined,
    {} as Parameters<typeof registerEntities>[3],
  );
  const open = calls.get("spook.openDeviceInHome")!;
  for (const device of devices) await open(device);
  await open({ ...devices[0] });
  await open(undefined);
  assert.deepEqual(
    links,
    devices
      .slice(0, 2)
      .map((device) => base + "config/devices/device/" + device.id),
  );

  current = { home: studioHome } as Remote;
  workspace.getConfiguration = () => ({ get: () => base });
  const pending = open(devices[0]);
  current = { home: "https://other.test/" } as Remote;
  await pending;
  current = undefined;
  await open(devices[0]);
  assert.equal(links.length, 2);
});
