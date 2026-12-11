import { describe, expect, it } from "vitest";
import { checkContext } from "../src/code-editor/template-checks";

/*
 * Where an editor sits, as far as Spook can tell from the page: the path
 * says which page, the element around the editor what its template does.
 */

const inside = (tag: string) => {
  const host = document.createElement(tag);
  const root = host.attachShadow({ mode: "open" });
  const editor = document.createElement("ha-code-editor");
  root.appendChild(document.createElement("div")).appendChild(editor);
  document.body.appendChild(host);
  return editor;
};

// Inside a field of the form of an element, as Home Assistant's `ha-form`
// renders one: a `ha-selector` with the name of the field, maybe in another.
const inField = (tag: string, ...fields: string[]) => {
  const host = document.createElement(tag);
  let parent: Node = host.attachShadow({ mode: "open" });
  for (const field of fields) {
    const selector = Object.assign(document.createElement("ha-selector"), {
      name: field,
    });
    parent.appendChild(selector);
    parent = selector.attachShadow({ mode: "open" });
  }
  const editor = parent.appendChild(document.createElement("ha-code-editor"));
  document.body.appendChild(host);
  return editor as HTMLElement;
};

describe("where the code editor is", () => {
  it("knows the page by its path", () => {
    const editor = document.createElement("ha-code-editor");

    expect(checkContext(editor, "/config/automation/edit/1")).toEqual({
      kind: "automation",
    });
    expect(checkContext(editor, "/config/script/edit/x")).toEqual({
      kind: "script",
    });
    expect(checkContext(editor, "/config/helpers")).toEqual({
      kind: "template",
    });
    expect(checkContext(editor, "/developer-tools/template")).toEqual({
      kind: "tools",
    });
    expect(checkContext(editor, "/config/tools/template")).toEqual({
      kind: "tools",
    });
    expect(checkContext(editor, "/lovelace/0")).toEqual({ kind: "dashboard" });
    expect(checkContext(editor, "/config/areas")).toEqual({});
  });

  it("takes the page an editor says it is on over the path", () => {
    // The preview on Spook's Settings page: an automation, on a page whose
    // path would make it a dashboard.
    const editor = document.createElement("ha-code-editor");
    editor.dataset.spookCheckKind = "automation";
    expect(checkContext(editor, "/spook/settings")).toEqual({
      kind: "automation",
    });

    // Anything Spook does not know is no kind: the path decides.
    editor.dataset.spookCheckKind = "toaster";
    expect(checkContext(editor, "/spook/settings")).toEqual({
      kind: "dashboard",
    });
  });

  it("knows a template that has to pass by the element around it, through shadow roots", () => {
    expect(
      checkContext(inside("ha-automation-condition-template"), "/config/x"),
    ).toEqual({ role: "condition" });
    expect(
      checkContext(inside("ha-automation-trigger-template"), "/config/x"),
    ).toEqual({ role: "trigger" });
    expect(
      checkContext(inside("ha-automation-action-wait_template"), "/config/x"),
    ).toEqual({ role: "wait" });
    expect(checkContext(inside("ha-card"), "/config/x")).toEqual({});
  });

  it("gives a role to the field of the template only, not to a duration", () => {
    expect(
      checkContext(
        inField("ha-automation-action-wait_template", "wait_template"),
        "/config/x",
      ),
    ).toEqual({ role: "wait" });
    expect(
      checkContext(
        inField("ha-automation-trigger-template", "value_template"),
        "/config/x",
      ),
    ).toEqual({ role: "trigger" });
    expect(
      checkContext(
        inField("ha-automation-action-wait_template", "timeout"),
        "/config/x",
      ),
    ).toEqual({});
    // The `for` of a trigger is a choice, with a selector of its own inside.
    expect(
      checkContext(
        inField("ha-automation-trigger-template", "for", "template"),
        "/config/x",
      ),
    ).toEqual({});
  });
});
