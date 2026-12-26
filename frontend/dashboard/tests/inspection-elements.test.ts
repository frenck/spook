import { describe, expect, it } from "vitest";
import { elementAt, inspectionElements } from "../src/inspection-elements";

function append(parent: ParentNode, tag: string, props: object = {}) {
  const el = Object.assign(document.createElement(tag), props);
  parent.append(el);
  return el;
}

function page() {
  const root = document.implementation.createHTMLDocument();
  const app = append(root.body, "home-assistant");
  return { root, shell: app.attachShadow({ mode: "open" }) };
}

describe("inspectionElements", () => {
  it("uses the source path even for reordered cards and hidden entity rows", () => {
    const { root, shell } = page();
    const card = { type: "entities", entities: ["switch.a", "switch.b"] };
    const section = { cards: [{ type: "button" }, card] };
    const badge = { type: "entity" };
    const config = { views: [{}, { sections: [section], badges: [badge] }] };
    const host = append(shell, "hui-root", { config }).attachShadow({
      mode: "open",
    });
    const group = append(host, "hui-section", { config: section });
    const wrapper = append(group, "hui-card", { config: card });
    const states = append(
      append(wrapper, "hui-entities-card").attachShadow({ mode: "open" }),
      "div",
      { id: "states" },
    );
    append(states, "div", { hidden: true });
    const row = append(states, "div");
    const icon = append(host, "hui-badge", { config: badge });
    const clone = append(host, "hui-card", { config: { ...card } });
    const targets = inspectionElements(root, "dashboard");
    expect(targets.get(group)).toEqual(["views", 1, "sections", 0]);
    expect(targets.get(wrapper)).toEqual([
      "views",
      1,
      "sections",
      0,
      "cards",
      1,
    ]);
    expect(targets.get(row)).toEqual([
      "views",
      1,
      "sections",
      0,
      "cards",
      1,
      "entities",
      1,
    ]);
    expect(targets.get(icon)).toEqual(["views", 1, "badges", 0]);
    expect(targets.has(clone)).toBe(false);
    append(states, "div");
    expect(inspectionElements(root, "dashboard").has(row)).toBe(false);
  });

  it("resolves nested automation rows, excluding ambiguous and dirty edits", () => {
    const { root, shell } = page();
    const action = { delay: 2 };
    const condition = { condition: "state" };
    const trigger = { trigger: "event" };
    const config = {
      triggers: [trigger],
      conditions: [condition],
      actions: [{ then: [action] }],
    };
    const editor = append(shell, "manual-automation-editor", { config });
    const tree = editor.attachShadow({ mode: "open" });
    const when = append(tree, "ha-automation-trigger-row", { trigger });
    const check = append(tree, "ha-automation-condition-row", { condition });
    const step = append(tree, "ha-automation-action-row", { action });
    const targets = inspectionElements(root, "automation");
    expect(targets.get(when)).toEqual(["triggers", 0]);
    expect(targets.get(check)).toEqual(["conditions", 0]);
    expect(targets.get(step)).toEqual(["actions", 0, "then", 0]);
    append(tree, "ha-automation-action-row", { action });
    expect(inspectionElements(root, "automation").has(step)).toBe(false);
    Object.assign(editor, { dirty: true });
    expect(inspectionElements(root, "automation").size).toBe(0);
  });

  it("finds nothing during editing, except in a draft", () => {
    const { root, shell } = page();
    const card = { type: "button" };
    const host = append(shell, "hui-root", {
      config: { views: [{ cards: [card] }] },
      lovelace: { editMode: true },
    }).attachShadow({ mode: "open" });
    const wrapper = append(host, "hui-card", { config: card });
    expect(inspectionElements(root, "dashboard").size).toBe(0);
    expect(inspectionElements(root, "dashboard", true).get(wrapper)).toEqual([
      "views",
      0,
      "cards",
      0,
    ]);
  });
});

it("maps script steps to sequence paths and ignores dirty script editors", () => {
  const { root, shell } = page();
  const action = { delay: 2 };
  const editor = append(shell, "manual-script-editor", {
    config: { sequence: [{ then: [action] }] },
  });
  const row = append(editor, "ha-automation-action-row", { action });
  expect(inspectionElements(root, "script").get(row)).toEqual([
    "sequence",
    0,
    "then",
    0,
  ]);
  expect(inspectionElements(root, "automation").size).toBe(0);
  Object.assign(editor, { dirty: true });
  expect(inspectionElements(root, "script").size).toBe(0);
});

it("takes the first element at a path, and no other path", () => {
  const [first, second, part] = ["first", "second", "part"].map((tag) =>
    document.createElement(tag),
  );
  const targets = new Map([
    [part, ["views", 0]],
    [first, ["views", 0, "cards", 0]],
    [second, ["views", 0, "cards", 0]],
  ]);
  expect(elementAt(targets, ["views", 0, "cards", 0])).toBe(first);
  expect(elementAt(targets, ["views", 0, "cards", "0"])).toBeUndefined();
  expect(elementAt(targets, ["views"])).toBeUndefined();
});
