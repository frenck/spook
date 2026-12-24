import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { SearchFile } from "../../../src/editor/search/home-search.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, env = {}, window = {}, workspace = {}, languages = {};
  export const ProgressLocation = {}, QuickPickItemKind = {Separator: -1};
  export const ColorThemeKind = {};
  export class Range {}
  export class Uri {}
  export class MarkdownString {}
  export class ThemeIcon {}
  export class EventEmitter {}
  export class Disposable {}
`);
const { commands, window } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerAudit } =
  await import("../../../src/editor/targets/audit-editor.ts");
hooks.deregister();

type Pick = { label: string; ignored?: boolean; finding?: unknown };

const file = (key: string, id: string) => ({
  kind: "dashboard",
  id: key,
  key,
  revision: "1",
  config: { views: [{ cards: [{ type: "entity", entity: id }] }] },
});

async function audit(
  files: object[],
  ignored: string[] | "fails",
  choose: (labels: string[], picks: Pick[]) => Pick | undefined = () =>
    undefined,
  button?: string,
) {
  const messages: string[] = [];
  const lists: { title: string; labels: string[] }[] = [];
  const revealed: string[] = [];
  let run!: () => Promise<void>;
  commands.registerCommand = (_: string, action: typeof run) => {
    run = action;
  };
  Object.assign(window, {
    withProgress: (_: unknown, action: (...args: unknown[]) => unknown) =>
      action(undefined, { isCancellationRequested: false }),
    showInformationMessage: async (message: string, ...buttons: string[]) => {
      messages.push([message, ...buttons].join(" | "));
      return buttons.find((name) => name === button);
    },
    showErrorMessage: async (message: string) => messages.push(message),
    showQuickPick: async (picks: Pick[], { title }: { title: string }) => {
      const labels = picks.map(({ label }) => label);
      lists.push({ title, labels });
      return choose(labels, picks);
    },
  });
  const remote = {
    home: "https://home.example.test/",
    address: "https://home.example.test/",
    name: "Home",
    client: {
      result: { capabilities: ["editor.audit", "editor.ignored"] },
      async request(type: string, fields: { items: { key: string }[] }) {
        if (type === "spook/editor/audit") return { files, truncated: false };
        assert.equal(type, "spook/editor/ignored");
        if (ignored === "fails") throw new Error("busy");
        return {
          switched_off: [],
          items: fields.items.map((item) => ({
            ...item,
            excluded: false,
            findings: [
              {
                finds: "entity",
                issue_id: item.key,
                ids: ignored,
                ignored: true,
                until: null,
              },
            ],
          })),
        };
      },
    },
  } as unknown as Remote;
  const data = {
    supportsTargets: true,
    invalidateTargets() {},
    inventory: async () => ({
      registry: targetRegistry({ entities: [] }),
      states: new Map(),
    }),
  } as unknown as HomeData;
  registerAudit(
    () => remote,
    () => data,
    {
      openFiles: () => [],
      reveal: async (_: unknown, { key }: SearchFile) => {
        revealed.push(key);
      },
    } as unknown as Parameters<typeof registerAudit>[2],
  );
  await run();
  return { messages, lists, revealed };
}

test("the list says how many are ignored, and shows them when asked", async () => {
  const { lists, revealed } = await audit(
    [file("one", "light.old"), file("two", "light.new")],
    ["light.old"],
    (_, picks) =>
      picks.find((pick) => pick.ignored) ?? picks.find((pick) => pick.finding),
  );
  assert.match(lists[0].title, /Home · 1 target issue$/);
  assert.equal(
    lists[0].labels.at(-1),
    "$(bell-slash) 1 is ignored in Spook’s panel",
  );
  assert.ok(!lists[0].labels.includes("light.old"));
  assert.deepEqual(lists[1].labels, ["light.old"]);
  assert.deepEqual(revealed, ["one"]);
});

test("with everything ignored there is no issue, and still a way to see them", async () => {
  const files = [file("one", "light.old"), file("two", "light.old")];
  const { messages, lists } = await audit(
    files,
    ["light.old"],
    undefined,
    "Show Ignored",
  );
  assert.deepEqual(messages, [
    "No issues found in the supported targets checked on Home · 2 are ignored in Spook’s panel | Show Ignored",
  ]);
  assert.deepEqual(lists[0].labels, ["light.old", "light.old"]);
});

test("without an answer about ignores everything counts, and the list says so", async () => {
  const { lists } = await audit([file("one", "light.old")], "fails");
  assert.equal(
    lists[0].title,
    "Home · 1 target issue · Could not read what is ignored",
  );
  assert.ok(lists[0].labels.includes("light.old"));
});
