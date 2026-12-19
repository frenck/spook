import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import { Draft } from "../../../src/editor/drafts/draft.ts";
import { firstSave } from "../../../src/editor/drafts/first-save.ts";

const text =
  "alias: Test\ninitial_state: false\nuse_blueprint:\n  path: hall.yaml\n  input:\n    lamp: light.hall\n";
function setup(error?: string) {
  const home = "https://home.test";
  const draft = new Draft(
    home,
    { kind: "automation", id: "New automation" },
    { key: "new:1", snapshot: { revision: "", text } },
  );
  const events: string[] = [];
  const remote = {
    home,
    client: {
      result: {
        capabilities: [
          "automation.create",
          "automation.open",
          "automation.save",
        ],
      },
      async request(type: string) {
        events.push(type);
        if (type === "blueprint/list")
          return {
            "hall.yaml": {
              metadata: {
                name: "Hall",
                domain: "automation",
                input: { lamp: { name: "Light" } },
              },
            },
          };
        if (type === "spook/editor/create_automation") {
          if (error) throw Object.assign(new Error(error), { code: error });
          return { loaded: true, entity_id: "automation.test", key: "42" };
        }
        return { key: "42", revision: "saved" };
      },
    },
  } as unknown as Remote;
  const save = (current = () => true) =>
    firstSave(draft, remote, text, current, async () => {
      events.push("persist " + draft.revision);
    });
  return { draft, events, save };
}
test("a first save records the attempt, creates once and opens the actual entity", async () => {
  const { events, save } = setup();
  assert.equal((await save()).ref.id, "automation.test");
  await assert.rejects(save(), /already attempted/);
  assert.deepEqual(events, [
    "blueprint/list",
    "persist creating",
    "spook/editor/create_automation",
    "spook/editor/open_automation",
  ]);
});
test("a lost reply prevents a duplicate creation, a validation error can be corrected", async () => {
  for (const error of ["invalid_config", "uncertain_create"]) {
    const { draft, save } = setup(error);
    await assert.rejects(save(), new RegExp(error));
    assert.equal(draft.revision, error === "invalid_config" ? "" : "creating");
  }
});
test("a changed home or draft during staging does not create anything", async () => {
  const { draft, events, save } = setup();
  let calls = 0;
  await assert.rejects(
    save(() => ++calls === 1),
    /changed/,
  );
  assert.equal(draft.revision, "");
  assert.deepEqual(events, ["blueprint/list", "persist creating", "persist "]);
});
