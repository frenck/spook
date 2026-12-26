import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../../src/editor/home/home-data.ts";
import { calls } from "../../../../src/editor/validation/capabilities/calls.ts";
import { replacements } from "../../../../src/editor/validation/capabilities/replacements.ts";

const text = `actions:
  - action: cover.toggle
    target:
      entity_id: ['cover.old', cover.used]
`;
const [call] = calls({
  kind: "automation",
  text,
  start: 17,
  end: text.length + 17,
});
const [old, used] = call.targets;

function fixture() {
  const requests: string[] = [];
  const selector = { domain: ["cover"], supported_features: [3] };
  const registry = {
    entities: [
      { id: "cover.disabled", disabled: true },
      { id: "cover.grouped", integrations: ["group"] },
      { id: "cover.study", area_id: "study" },
    ],
    areas: [{ id: "study", name: "Study" }],
    devices: [],
    floors: [],
    labels: [],
  };
  const previous = { supported_features: 1 };
  const data = homeData(
    {
      async request<T>(type: string) {
        requests.push(type);
        if (type === "get_services")
          return { cover: { toggle: { target: { entity: [selector] } } } } as T;
        if (type === "spook/editor/target_registry") return registry as T;
        assert.equal(type, "get_states");
        return [
          { entity_id: old.id, state: "open", attributes: previous },
          { entity_id: "cover.incomplete", state: "open" },
          ...[
            used.id,
            "cover.disabled",
            "cover.grouped",
            "group.hall",
            "light.other",
            "cover.study",
            "cover.down",
            "cover.unknown",
          ].map((entity_id) => ({
            entity_id,
            state:
              entity_id === "cover.down"
                ? "unavailable"
                : entity_id === "cover.unknown"
                  ? "unknown"
                  : "closed",
            attributes: { friendly_name: "Blinds", supported_features: 3 },
          })),
        ] as T;
      },
    },
    ["target.registry"],
  );
  return { data, requests, selector, previous };
}

test("offer only compatible live replacements outside the current target list", async () => {
  const { data, requests } = fixture();
  assert.deepEqual(await replacements(data, call, old.end + 1), []);
  assert.deepEqual(requests, []);
  assert.deepEqual(await replacements(data, call, old.start + 1), [
    {
      id: "cover.study",
      label: "Blinds",
      description: "cover.study",
      detail: "Study · closed",
    },
  ]);
  assert.equal((await replacements(data, call, old.end)).length, 1);
  assert.deepEqual(await replacements(data, call, used.start), []);
  assert.deepEqual(requests, [
    "get_services",
    "get_states",
    "spook/editor/target_registry",
  ]);
});

test("recheck the mismatch after a capability or action reload", async () => {
  const { data, selector, previous } = fixture();
  assert.equal((await replacements(data, call, old.start)).length, 1);
  previous.supported_features = 3;
  data.invalidateEntities();
  assert.deepEqual(await replacements(data, call, old.start), []);
  previous.supported_features = 1;
  selector.supported_features = [1];
  data.invalidateEntities();
  data.invalidateActions();
  assert.deepEqual(await replacements(data, call, old.start), []);
});
