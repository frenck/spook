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
      kind: "developer_tools",
    });
    expect(checkContext(editor, "/config/tools/template")).toEqual({
      kind: "developer_tools",
    });
    expect(checkContext(editor, "/lovelace/0")).toEqual({ kind: "dashboard" });
    expect(checkContext(editor, "/config/areas")).toEqual({});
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
});
