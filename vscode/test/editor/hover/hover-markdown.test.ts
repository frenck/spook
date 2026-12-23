import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { entityCatalog } from "../../../src/editor/home/entities.ts";
import {
  attributeTarget,
  attributeHandle,
} from "../../../src/editor/hover/attribute-link.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { targetCard } from "../../../src/editor/hover/hover-card.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, env={}, window={}, workspace={}, Uri={}, ColorThemeKind={};
  export class MarkdownString {
    constructor(value){this.value=value}
    appendText(text){this.value+=text;return this}
    appendMarkdown(text){return this.appendText(text)}
  }
`);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { hoverContents, cardMarkdown } =
  await import("../../../src/editor/hover/hover-markdown.ts");
hooks.deregister();

test("a hover answers first, then says why, and ends with the details", () => {
  const { value } = cardMarkdown({
    kind: "fail",
    title: "Condition does not pass now",
    value: "night",
    description: "Mode must be day.",
    id: "input_select.mode",
    facts: [{ label: "Live check", value: "Evaluated by Home Assistant" }],
  });
  const [first, ...rest] = value.split("\n").filter(Boolean);
  assert.match(first, /Condition does not pass now\*\*.*night/);
  assert.match(rest[0], /^Mode must be day\./);
  assert.match(rest[1], /^input_select\.mode/);
  assert.match(rest.at(-1)!, /Live check/);
});

test("entity hovers isolate the inspection command from home-supplied content", () => {
  function card(attributes: object, disabled = false) {
    const [entity] = entityCatalog([
      { entity_id: "sensor.room", state: "42", attributes },
    ]);
    return targetCard("entity", { id: entity.id, disabled }, entity);
  }
  const metadata = {
    friendly_name: "Room",
    supported_features: 8,
    device_class: "temperature",
    unit_of_measurement: "°C",
  };
  const extra = { ...metadata, access_token: "private", latitude: 12.345 };
  const item = card(extra);
  const hover = hoverContents(item);
  assert.ok(!Array.isArray(hover));
  const home = { attributeLinks: new Map<string, string>() } as HomeData;
  const contents = hoverContents(item, undefined, home);
  assert.ok(Array.isArray(contents));
  const [body, action] = contents;
  assert.equal(body.isTrusted, undefined);
  assert.deepEqual(action.isTrusted, {
    enabledCommands: ["spook.inspectHoverAttributes"],
  });
  assert.doesNotMatch(
    action.value,
    /sensor.room|access_token|private|latitude|12\.345/,
  );
  const query = /command:spook.inspectHoverAttributes\?([^)]+)/.exec(
    action.value,
  )![1];
  const [handle] = JSON.parse(decodeURIComponent(query));
  assert.equal(attributeTarget(handle, home), "sensor.room");
  assert.equal(
    attributeTarget(handle, {
      attributeLinks: new Map<string, string>(),
    } as HomeData),
    undefined,
  );
  assert.equal(attributeTarget("sensor.room", home), undefined);
  assert.equal(attributeTarget({}, home), undefined);
  assert.equal(attributeHandle(home, "invalid"), undefined);
  for (let i = 0; i < 32; i++) attributeHandle(home, "sensor.other");
  assert.equal(attributeTarget(handle, home), undefined);
  assert.doesNotMatch(
    hover.value,
    /command:|access_token|private|latitude|12\.345/,
  );
  assert.equal(hover.isTrusted, undefined);
  assert.doesNotMatch(cardMarkdown(item).value, /Inspect Entity/);
  for (const quiet of [card(metadata), card(extra, true)]) {
    const body = hoverContents(quiet, undefined, home);
    assert.ok(!Array.isArray(body));
    assert.doesNotMatch(body.value, /Inspect Entity/);
  }
});
