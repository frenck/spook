import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../../src/connection/session.ts";
import type { Relationship } from "../../../../src/editor/explore/xray/relationships.ts";
import { browseXray, window } from "../quick-pick-host.ts";

const lamp = "light.hall";
const automation = "automation.hall";
const remote = {
  client: {
    result: { capabilities: ["xray.browse"] },
    async request(type: string, { entity_id }: { entity_id?: string }) {
      if (type === "spook/xray/reach")
        return { place: { id: automation }, entities: [{ entity_id: lamp }] };
      return {
        thing: { entity_id },
        uses: {
          automation: [{ id: automation, entities: [lamp] }],
          dashboard: [{ id: "hall-overview", entities: [lamp] }],
        },
      };
    },
  },
} as unknown as Remote;

type Item = { action?: string; link?: Relationship };

test("follow dependencies in either direction, return to a previous focus and inspect it", async () => {
  const steps = [automation, lamp, "back", "inspect"];
  const titles: string[] = [];
  window.showQuickPick = (items: Item[], options: { title: string }) => {
    titles.push(options.title);
    const step = steps.shift();
    assert.ok(step);
    const selected = items.find(
      (item) => item.action === step || item.link?.target.id === step,
    );
    assert.ok(selected);
    return selected;
  };
  assert.equal(await browseXray(remote, lamp, () => true), automation);
  assert.deepEqual(
    titles.map((t) => t.split(" · ").at(-1)),
    [lamp, automation, lamp, automation],
  );
});

test("cancel and stale home changes cannot hand off a selection", async () => {
  window.showQuickPick = () => undefined;
  assert.equal(await browseXray(remote, lamp, () => true), undefined);
  let current = true;
  window.showQuickPick = (items: Item[]) => {
    current = false;
    return items.find((item) => item.action === "inspect");
  };
  assert.equal(await browseXray(remote, lamp, () => current), undefined);
});

test("open a dashboard consumer by its URL path only", async () => {
  window.showQuickPick = (items: Item[]) =>
    items.find((item) => item.link?.target.kind === "dashboard");
  const paths: string[] = [];
  await browseXray(
    remote,
    lamp,
    () => true,
    undefined,
    async (path) => paths.push(path),
  );
  assert.deepEqual(paths, ["hall-overview"]);
});

test("X-ray passes only relationship counts to the chat draft", async () => {
  window.showQuickPick = (items: Item[]) =>
    items.find((row) => row.action === "explain");
  const summary: string[] = [];
  await browseXray(
    remote,
    lamp,
    () => true,
    undefined,
    undefined,
    async (counts) => {
      summary.push(...counts);
    },
  );
  assert.deepEqual(summary, ["Entity", "Used by ×2"]);
});
