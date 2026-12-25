import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../src/editor/home/home-data.ts";
import {
  activeParameter,
  argumentValues,
  functionCatalog,
  keywords,
  signature,
} from "../../../src/editor/templates/template-functions.ts";
const entries = [
  {
    name: "custom",
    kind: "function",
    parameters: [
      { name: "value", kind: "positional", required: true },
      { name: "target", kind: "both", required: true },
      { name: "unit", kind: "keyword", required: false },
      { name: "options", kind: "kwargs", required: false },
    ],
  },
];
test("signatures distinguish positional-only, optional, and named arguments", () => {
  const [fn] = functionCatalog(entries);
  assert.equal(signature(fn), "custom(value, /, target, *, unit?, **options)");
  assert.deepEqual(
    keywords(fn, { index: 1, used: [] }).map((p) => p.name),
    ["target", "unit"],
  );
  assert.deepEqual(
    keywords(fn, { index: 2, used: ["target"] }).map((p) => p.name),
    ["unit"],
  );
  assert.equal(activeParameter(fn, { index: 1, used: [], keyword: "unit" }), 2);
  assert.equal(
    activeParameter(fn, { index: 2, used: ["unit"], keyword: "other" }),
    3,
  );
});
test("unsupported signatures retain the name without inventing parameter information", () => {
  const items = functionCatalog([
    undefined,
    { name: "invalid()", kind: "function" },
    { name: "third_party", kind: "filter", parameters: [{}] },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].parameters, null);
});
test("metadata is fetched only for a compatible connection and shared between requests", async () => {
  let requests = 0;
  const client = {
    async request<T>(type: string) {
      requests++;
      assert.equal(type, "spook/editor/template_functions");
      return entries as T;
    },
  };
  assert.deepEqual(await homeData(client).functions(), []);
  const data = homeData(client, ["template.functions"]);
  const [one, two] = await Promise.all([data.functions(), data.functions()]);
  assert.equal(one, two);
  assert.equal(requests, 1);
});
test("entity argument choices reflect actual attribute keys and available modes", () => {
  const entity = {
    id: "select.room",
    state: "Day",
    options: ["Night", "Day"],
    attributeNames: ["friendly_name", "options"],
  };
  assert.deepEqual(argumentValues(entity, "state_attr"), entity.attributeNames);
  assert.deepEqual(argumentValues(entity, "is_state"), ["Day", "Night"]);
});
