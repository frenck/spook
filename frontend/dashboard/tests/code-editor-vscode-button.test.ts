import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import type {
  FormattableEditor,
  ToolbarItem,
} from "../src/code-editor/format-button";
import { keepVSCodeButton } from "../src/code-editor/vscode-button";

const ticket = "ab".repeat(24);
const trusted = { isTrusted: true } as PointerEvent;

function page(
  kind = "automation",
  key = "123",
  route = `/config/${kind}/edit/${key}`,
) {
  const assign = vi.fn();
  const url = { pathname: route, assign };
  vi.stubGlobal("location", url);
  const owner = Object.assign(
    document.createElement(
      kind === "dashboard" ? "hui-editor" : `ha-${kind}-editor`,
    ),
    {
      [kind + "Id"]: key,
      lovelace: { mode: "storage", urlPath: key },
    },
  );
  const yaml = document.createElement("ha-yaml-editor");
  const editor: FormattableEditor = Object.assign(
    document.createElement("ha-code-editor"),
    {
      mode: "yaml",
      codemirror: { state: { doc: "unsaved private data" } },
      toolbarItems: ["other"],
    },
  );
  document.body.append(owner);
  owner.attachShadow({ mode: "open" }).append(yaml);
  yaml.attachShadow({ mode: "open" }).append(editor);
  const callWS = vi.fn(async () => ({ ticket }));
  const hass = { callWS } as unknown as Pick<HomeAssistant, "callWS">;
  const keep = (show = true) =>
    keepVSCodeButton(editor, show, hass, async () => (key) => key);
  const action = (event: Event = trusted) =>
    (editor.toolbarItems?.[1] as ToolbarItem).action!(event);
  return { editor, owner, keep, action, callWS, url, assign };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("Open in VS Code", () => {
  it.each([
    ["automation", "123", "/config/automation/edit/123", "vscode", 0],
    [
      "script",
      "good_night",
      "/config/script/edit/good_night",
      "vscode-insiders",
      1,
    ],
    ["dashboard", "my-home", "/my-home/room", "vscode", 0],
  ] as const)(
    "hands off only a stored %s key and launches only on a second click",
    async (kind, key, route, scheme, index) => {
      const { keep, action, callWS, assign, editor } = page(kind, key, route);
      await keep();
      await keep();
      expect(editor.toolbarItems).toHaveLength(2);
      await action(new Event("click"));
      expect(callWS).not.toHaveBeenCalled();
      await action();
      expect(callWS.mock.calls).toEqual([
        [{ type: "spook/editor/handoff", kind, key }],
      ]);
      const button = document.querySelectorAll("dialog button")[
        index
      ] as HTMLButtonElement;
      button.click();
      expect(assign).not.toHaveBeenCalled();
      button.onclick!(trusted);
      expect(assign.mock.calls).toEqual([
        [`${scheme}://frenck.spook/open?ticket=${ticket}`],
      ]);
      await keep(false);
      expect(editor.toolbarItems).toEqual(["other"]);
    },
  );

  it("skips new, unrelated and mismatched editors", async () => {
    const { keep, editor, url } = page();
    for (const pathname of [
      "/config/automation/new",
      "/config/script/edit/123",
      "/config/automation/edit/456",
      "/config/automation/edit/123/other",
    ]) {
      url.pathname = pathname;
      await keep();
      expect(editor.toolbarItems).toEqual(["other"]);
    }
    const dashboard = page("dashboard", "my-home", "/my-home/room");
    dashboard.owner.lovelace.mode = "yaml";
    await dashboard.keep();
    expect(dashboard.editor.toolbarItems).toEqual(["other"]);
  });

  it("stops if the page changed while waiting or the view was replaced before opening", async () => {
    const { keep, action, url, assign, editor } = page();
    await keep();
    const pending = action();
    url.pathname = "/config/automation/edit/321";
    await pending;
    expect(document.querySelector("dialog[open]")).toBeNull();
    const next = page();
    await next.keep();
    await next.action();
    const button = document.querySelector<HTMLButtonElement>(
      "dialog[open] button",
    )!;
    next.editor.codemirror = editor.codemirror;
    button.onclick!(trusted);
    expect(assign).not.toHaveBeenCalled();
    expect(next.assign).not.toHaveBeenCalled();
  });

  it("never launches malformed tickets", async () => {
    const { keep, action, callWS } = page();
    await keep();
    callWS.mockResolvedValueOnce({ ticket: ticket + "&host=example.com" });
    await action();
    expect(document.querySelector("dialog p")?.textContent).toContain(
      "vscode.error",
    );
    expect(document.querySelectorAll("dialog button")).toHaveLength(1);
  });
});
