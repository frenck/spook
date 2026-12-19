import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { QuickPickItem } from "vscode";
import type { Remote } from "../../../src/connection/session.ts";
import type { BlueprintKind } from "../../../src/editor/blueprints/catalog.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(
    "export const window={}; export const QuickPickItemKind={Separator:-1};",
  );
const { window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { prepareBlueprint } =
  await import("../../../src/editor/blueprints/create.ts");
hooks.deregister();

const path = "test/hall.yaml";
const name = "Hallway lights";
type Choice = QuickPickItem & { value?: unknown };
type Scenario =
  | "create"
  | "cancel blueprint"
  | "cancel name"
  | "cancel inputs"
  | "switch"
  | "changed";

function wizard(kind: BlueprintKind, scenario: Scenario = "create") {
  const calls: unknown[] = [];
  const client = {
    async request<T>(type: string, fields?: Record<string, unknown>) {
      calls.push([type, fields]);
      assert.equal(type, "blueprint/list");
      const changed = scenario === "changed" && calls.length > 1;
      return {
        [path]: {
          metadata: {
            name: "Motion lighting",
            domain: kind,
            input: {
              quiet: { name: "Quiet mode", selector: { boolean: {} } },
              delay: {
                name: "Delay",
                default: changed ? 30 : 10,
                selector: { number: {} },
              },
            },
          },
        },
      } as T;
    },
  };
  const remote = {
    name: "My home",
    home: "https://example.test/",
    client,
  } as unknown as Remote;
  let active = true;
  let selections = 0;
  window.showInputBox = () => (scenario === "cancel name" ? undefined : name);
  window.showInformationMessage = () => {};
  window.showWarningMessage = () => {};
  window.showQuickPick = (items: Choice[]) => {
    selections++;
    if (selections === 1)
      return scenario === "cancel blueprint" ? undefined : items[0];
    if (scenario === "cancel inputs") return;
    if (selections === 2)
      return items.find((item) => item.label.includes("Quiet mode"));
    if (selections === 3) {
      if (scenario === "switch") active = false;
      return items.find((item) => item.value === false);
    }
    assert.equal(selections, 4);
    return items.find((item) =>
      item.label.toLowerCase().includes("create " + kind),
    );
  };
  return {
    run: () => prepareBlueprint(remote, kind, homeData(client), () => active),
    calls,
    selections: () => selections,
  };
}

test("prepare a disabled automation or a script, preserve false and leave defaults to Home Assistant", async () => {
  for (const kind of ["automation", "script"] as const) {
    const { run, calls } = wizard(kind);
    assert.deepEqual(await run(), {
      name,
      config: {
        alias: name,
        ...(kind === "automation" ? { initial_state: false } : {}),
        use_blueprint: { path, input: { quiet: false } },
      },
    });
    assert.deepEqual(calls, [
      ["blueprint/list", { domain: kind }],
      ["blueprint/list", { domain: kind }],
    ]);
  }
});

test("cancel the blueprint, name or input selection without writing", async () => {
  for (const scenario of [
    "cancel blueprint",
    "cancel name",
    "cancel inputs",
  ] as const) {
    const { run, calls } = wizard("automation", scenario);
    assert.equal(await run(), undefined, scenario);
    assert.deepEqual(calls, [["blueprint/list", { domain: "automation" }]]);
  }
});

test("switching homes during an input prevents a stale draft", async () => {
  const { run, calls, selections } = wizard("script", "switch");
  assert.equal(await run(), undefined);
  assert.equal(selections(), 3);
  assert.deepEqual(calls, [["blueprint/list", { domain: "script" }]]);
});

test("refetch the definition and reject changed metadata before returning a document", async () => {
  const { run, calls } = wizard("automation", "changed");
  const result = await run().catch((error: unknown) => {
    assert.match(String(error), /blueprint|changed/i);
  });
  assert.equal(result, undefined);
  assert.deepEqual(calls, [
    ["blueprint/list", { domain: "automation" }],
    ["blueprint/list", { domain: "automation" }],
  ]);
});
