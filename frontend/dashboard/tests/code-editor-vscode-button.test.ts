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
  const callWS = vi.fn(
    async (): Promise<{
      ticket: string;
      sessions?: unknown;
      studio?: unknown;
      studio_app?: unknown;
    }> => ({ ticket }),
  );
  const hass = { callWS } as unknown as Pick<HomeAssistant, "callWS">;
  const keep = (show = true) =>
    keepVSCodeButton(editor, show, hass, async () => (key) => key);
  const action = (event: Event = trusted) =>
    (editor.toolbarItems?.[1] as ToolbarItem).action!(event);
  return { editor, owner, keep, action, callWS, url, assign };
}

afterEach(() => {
  vi.restoreAllMocks();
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

  it("takes the text of the template tool along, as it is by then", async () => {
    const callWS = vi.fn(async () => ({ ticket }));
    const text = { now: "{{ 1 }}" };
    const tool = document.createElement("tools-template");
    const editor: FormattableEditor = Object.assign(
      document.createElement("ha-code-editor"),
      {
        mode: "jinja2",
        codemirror: { state: { doc: { toString: () => text.now } } },
        toolbarItems: ["divider"],
      },
    );
    tool.attachShadow({ mode: "open" }).append(editor);
    document.body.append(tool);
    const hass = { callWS } as unknown as Pick<HomeAssistant, "callWS">;
    const keep = (show = true) =>
      keepVSCodeButton(editor, show, hass, async () => (key) => key);

    await keep();
    await keep();
    expect(editor.toolbarItems).toHaveLength(2);
    const button = editor.toolbarItems![1] as ToolbarItem;
    expect(button.tooltip).toContain("vscode.template");

    text.now = "{{ 2 }}";
    await button.action!(trusted);
    expect(callWS.mock.calls).toEqual([
      [{ type: "spook/editor/handoff_template", template: "{{ 2 }}" }],
    ]);
    expect(document.querySelector("dialog p")?.textContent).toContain(
      "vscode.template",
    );

    await keep(false);
    expect(editor.toolbarItems).toEqual(["divider"]);
    expect(document.querySelector("dialog[open]")).toBeNull();

    // Another template field on a page is not the tool.
    const field = document.createElement("ha-selector-template");
    field.attachShadow({ mode: "open" }).append(editor);
    document.body.append(field);
    await keep();
    expect(editor.toolbarItems).toEqual(["divider"]);
  });

  it("sends a ticket once to the explicitly selected web window", async () => {
    const { keep, action, callWS, assign } = page();
    const session = "abcdef012345";
    const sessions = ["123456abcdef", session, session, "bad", 123456789012];
    callWS.mockResolvedValueOnce({ ticket, sessions });
    await keep();
    await action();
    const buttons =
      document.querySelectorAll<HTMLButtonElement>("dialog button");
    expect(buttons).toHaveLength(5);
    expect(buttons[2].textContent).toContain(sessions[0]);
    expect(buttons[3].textContent).toContain(session);
    buttons[3].click();
    expect(callWS).toHaveBeenCalledTimes(1);
    buttons[3].onclick!(trusted);
    buttons[2].onclick!(trusted);
    buttons[0].onclick!(trusted);
    await vi.waitFor(() =>
      expect(document.querySelector("dialog p")?.textContent).toContain(
        "vscode.sent",
      ),
    );
    expect(callWS.mock.calls.slice(1)).toEqual([
      [{ type: "spook/editor/web_send", session, ticket }],
    ]);
    expect(assign).not.toHaveBeenCalled();
    expect(document.querySelectorAll("dialog button")).toHaveLength(1);
  });

  it("opens only the bare web editor on a trusted click without a connected window", async () => {
    const { keep, action, callWS, assign } = page();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await keep();
    await action();
    expect(document.querySelector("dialog")?.textContent).toContain(
      "vscode.web_hint",
    );
    const web =
      document.querySelectorAll<HTMLButtonElement>("dialog button")[2];
    web.click();
    expect(open).not.toHaveBeenCalled();
    web.onclick!(trusted);
    expect(open.mock.calls).toEqual([
      [
        "https://vscode.dev/?utm_source=spook&utm_medium=referral&utm_campaign=spook_integration",
        "_blank",
        "noopener,noreferrer",
      ],
    ]);
    expect(callWS).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });

  it("offers the windows of Studio Code Server right after the desktop", async () => {
    const { keep, action, callWS } = page();
    const [first, session] = ["123456abcdef", "abcdef012345"];
    callWS.mockResolvedValueOnce({ ticket, studio: [first, session] });
    await keep();
    await action();
    const buttons =
      document.querySelectorAll<HTMLButtonElement>("dialog button");
    expect([...buttons].map((button) => button.textContent)).toEqual([
      expect.stringContaining("vscode.label"),
      expect.stringContaining(`vscode.studio (${first})`),
      expect.stringContaining(`vscode.studio (${session})`),
      expect.stringContaining("vscode.insiders"),
      expect.stringContaining("vscode.web"),
      expect.stringContaining("vscode.close"),
    ]);
    expect(document.querySelector("dialog a")).toBeNull();
    expect(document.querySelector("dialog")?.textContent).not.toContain(
      "studio_hint",
    );

    buttons[2].onclick!(trusted);
    await vi.waitFor(() =>
      expect(document.querySelector("dialog p")?.textContent).toContain(
        "vscode.studio_sent",
      ),
    );
    expect(callWS.mock.calls.slice(1)).toEqual([
      [{ type: "spook/editor/studio_send", ticket, session }],
    ]);
  });

  it("links to Studio Code Server when none is connected, and lets it wait", async () => {
    const { keep, action, callWS } = page();
    callWS.mockResolvedValueOnce({
      ticket,
      studio: [],
      studio_app: "40817795_vscode",
    });
    await keep();
    await action();
    const link = document.querySelector<HTMLAnchorElement>("dialog a")!;
    expect(link.getAttribute("href")).toBe("/app/40817795_vscode");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.previousElementSibling?.textContent).toContain("studio_hint");

    link.onclick!(trusted);
    await vi.waitFor(() =>
      expect(document.querySelector("dialog p")?.textContent).toContain(
        "vscode.studio_waiting",
      ),
    );
    expect(callWS.mock.calls.slice(1)).toEqual([
      [{ type: "spook/editor/studio_send", ticket }],
    ]);
    expect(document.querySelector("dialog a")).toBeNull();
  });

  it("does not open Studio Code Server with a ticket that is too old", async () => {
    const { keep, action, callWS } = page();
    callWS.mockResolvedValueOnce({
      ticket,
      studio: [],
      studio_app: "40817795_vscode",
    });
    await keep();
    await action();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    const preventDefault = vi.fn();

    document.querySelector<HTMLAnchorElement>("dialog a")!.onclick!({
      ...trusted,
      preventDefault,
    } as unknown as PointerEvent);

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(callWS).toHaveBeenCalledTimes(1);
    expect(document.querySelector("dialog p")?.textContent).toContain(
      "vscode.error",
    );
  });

  it.each(["expired", "disconnected"])(
    "handles a %s web handoff",
    async (failure) => {
      const { keep, action, callWS, assign } = page();
      callWS.mockResolvedValueOnce({ ticket, sessions: ["abcdef123456"] });
      await keep();
      await action();
      if (failure === "expired")
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
      else callWS.mockRejectedValueOnce(new Error("gone"));
      const web =
        document.querySelectorAll<HTMLButtonElement>("dialog button")[2];
      web.onclick!(trusted);
      await vi.waitFor(() =>
        expect(document.querySelector("dialog p")?.textContent).toContain(
          "vscode.error",
        ),
      );
      expect(callWS).toHaveBeenCalledTimes(failure === "expired" ? 1 : 2);
      expect(assign).not.toHaveBeenCalled();
      expect(document.querySelectorAll("dialog button")).toHaveLength(1);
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

  it("says so in a home that does not take VS Code, and offers nothing", async () => {
    const { keep, action, callWS } = page();
    await keep();
    callWS.mockRejectedValueOnce({
      code: "vscode_access_nowhere",
      message: "private data",
    });
    await action();
    const text = document.querySelector("dialog p")?.textContent;
    expect(text).toContain("vscode.nowhere");
    expect(text).not.toContain("private data");
    expect(document.querySelectorAll("dialog button")).toHaveLength(1);
  });

  it("says so when the home stops taking VS Code while the dialog is open", async () => {
    const { keep, action, callWS } = page();
    const session = "abcdef012345";
    callWS.mockResolvedValueOnce({ ticket, sessions: [session] });
    await keep();
    await action();
    callWS.mockRejectedValueOnce({ code: "vscode_access_nowhere" });
    const buttons =
      document.querySelectorAll<HTMLButtonElement>("dialog button");
    buttons[2].onclick!(trusted);
    await vi.waitFor(() =>
      expect(document.querySelector("dialog p")?.textContent).toContain(
        "vscode.nowhere",
      ),
    );
  });
});
