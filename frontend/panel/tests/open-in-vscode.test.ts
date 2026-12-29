/** Open in VS Code on the findings, and its dialog. X-ray's is in `xray-focus.test.ts`. */
import type { SpookSavedDocument } from "@spook/shared/websocket/editor-saved-documents";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeAssistant, issue, mountPanel } from "./home-assistant";

const HALL = "automation.hall";
const DOOR = "script.door";
const DASHBOARD = "dash-home";
const SAVED: Record<string, SpookSavedDocument> = {
  [HALL]: { kind: "automation", key: "1700000000000" },
  [DASHBOARD]: { kind: "dashboard", key: DASHBOARD },
};
const TICKET = "0123456789abcdef".repeat(3);
const LABEL = "code_editor.vscode.label";

const assign = vi.fn();

beforeEach(() => {
  // Home Assistant's own window, around the panel's iframe.
  vi.spyOn(window, "parent", "get").mockReturnValue(
    Object.assign(new EventTarget(), {
      location: { href: "http://home/spook/repairs/findings", assign },
      customPanel: { navigate: vi.fn() },
    }) as unknown as Window & typeof globalThis,
  );
});
afterEach(() => {
  document.body.innerHTML = "";
  assign.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
enableAutoUnmount(afterEach);

const finding = (id: string) => issue({ issue_id: id, translation_key: id });

/** Two findings about a hall, one about a door from YAML, one dashboard. */
const house = (admin = true) => {
  const fake = homeAssistant([
    finding("one"),
    finding("two"),
    finding("three"),
    finding("four"),
    finding("five"),
  ]);
  fake.state.owners = {
    one: { kind: "entity", thing_id: HALL },
    two: { kind: "entity", thing_id: HALL },
    three: { kind: "entity", thing_id: DOOR },
    four: { kind: "dashboard", thing_id: DASHBOARD },
    five: { kind: "entity", thing_id: "sensor.attic" },
  };
  fake.state.savedDocuments = SAVED;
  fake.hass.user = { id: "me", name: "Me", is_admin: admin };

  const asked = (type: string) =>
    fake.callWS.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === type);
  return { ...fake, asked };
};

const menuItems = () => [
  ...document.querySelectorAll<HTMLElement>("[role=menuitem]"),
];
const vscodeItem = () =>
  menuItems().find((item) => item.textContent?.includes(LABEL));

const openMenu = async (menu: { trigger(event: string): Promise<void> }) => {
  await menu.trigger("click");
  await flushPromises();
};

const inDialog = (selector: string) =>
  document.querySelector<HTMLButtonElement>(
    `[role=dialog] [data-open-in-vscode] ${selector}`,
  );
const outcome = () => inDialog("[data-outcome]")?.textContent?.trim();

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];
const groupOf = (wrapper: Wrapper, key: string) =>
  wrapper.find(`[data-group-key="${key}"]`);

describe("on the findings", () => {
  it("asks once for the page, about what can have a document", async () => {
    const { hass, asked, fireIssueRegistryUpdated } = house();
    await mountPanel(hass, "/repairs");
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(asked("spook/editor/saved_documents")).toEqual([
      { type: "spook/editor/saved_documents", ids: [HALL, DOOR, DASHBOARD] },
    ]);
  });

  it("opens one finding at its place, from its own menu", async () => {
    const { hass, asked } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");
    const hall = groupOf(wrapper, `entity|${HALL}`);
    await hall.find("[data-group-toggle]").trigger("click");

    await openMenu(hall.findAll("[data-line-menu]")[1]!);
    vscodeItem()!.click();
    await flushPromises();

    expect(asked("spook/editor/handoff")).toEqual([
      {
        type: "spook/editor/handoff",
        ...SAVED[HALL],
        issue_id: "two",
      },
    ]);
    // Only a second select launches anything.
    expect(assign).not.toHaveBeenCalled();
    inDialog("[data-app=vscode]")!.click();
    await flushPromises();
    expect(assign.mock.calls).toEqual([
      [`vscode://frenck.spook/open?ticket=${TICKET}`],
    ]);
  });

  it("opens a thing with more findings as a whole, from the thing's menu", async () => {
    const { hass, asked } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await openMenu(
      groupOf(wrapper, `entity|${HALL}`).find("[data-group-menu]"),
    );
    vscodeItem()!.click();
    await flushPromises();

    expect(asked("spook/editor/handoff")).toEqual([
      { type: "spook/editor/handoff", ...SAVED[HALL] },
    ]);
  });

  it("opens the only finding of a dashboard at its place", async () => {
    const { hass, asked } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    await openMenu(
      groupOf(wrapper, `dashboard|${DASHBOARD}`).find("[data-group-menu]"),
    );
    vscodeItem()!.click();
    await flushPromises();

    expect(asked("spook/editor/handoff")).toEqual([
      {
        type: "spook/editor/handoff",
        ...SAVED[DASHBOARD],
        issue_id: "four",
      },
    ]);
  });

  it("offers nothing for what is written in YAML files, or is no document", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/repairs");

    for (const key of [`entity|${DOOR}`, "entity|sensor.attic"]) {
      await openMenu(groupOf(wrapper, key).find("[data-group-menu]"));
      expect(menuItems().length).toBeGreaterThan(0);
      expect(vscodeItem()).toBeUndefined();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await flushPromises();
    }
  });

  it("follows where the home takes VS Code from", async () => {
    const { hass, asked, changeSettings } = house();
    const { wrapper } = await mountPanel(hass, "/repairs?view=urgent");
    expect(wrapper.findAll("[data-issue-in-vscode]")).toHaveLength(3);

    changeSettings({ vscode_access: "nowhere" });
    await flushPromises();
    expect(wrapper.findAll("[data-issue-in-vscode]")).toHaveLength(0);

    changeSettings({ vscode_access: "home_network" });
    await flushPromises();
    expect(asked("spook/editor/saved_documents")).toHaveLength(2);
    expect(wrapper.findAll("[data-issue-in-vscode]")).toHaveLength(3);
  });

  it("has a quiet button on a row of the most urgent first", async () => {
    const { hass, asked } = house();
    const { wrapper } = await mountPanel(hass, "/repairs?view=urgent");

    const buttons = wrapper.findAll("[data-issue-in-vscode]");
    expect(buttons).toHaveLength(3);
    expect(buttons[0]!.attributes("aria-label")).toContain(LABEL);
    await buttons[0]!.trigger("click");
    await flushPromises();

    expect(asked("spook/editor/handoff")).toHaveLength(1);
    expect(asked("spook/editor/handoff")[0]).toHaveProperty("issue_id");
  });

  it("follows the switch of the code editor", async () => {
    const { hass, state, asked } = house();
    state.userData = { code_editor: false };
    const { wrapper } = await mountPanel(hass, "/repairs?view=urgent");

    expect(asked("spook/editor/saved_documents")).toEqual([]);
    expect(wrapper.find("[data-issue-in-vscode]").exists()).toBe(false);
  });

  it("offers nothing to somebody who is no administrator", async () => {
    const { hass, asked } = house(false);
    const { wrapper } = await mountPanel(hass, "/repairs?view=urgent");

    expect(asked("spook/editor/saved_documents")).toEqual([]);
    expect(wrapper.find("[data-issue-in-vscode]").exists()).toBe(false);
  });

  it("shows the findings without the button when Spook cannot say", async () => {
    const { hass, state } = house();
    state.refuseSavedDocuments = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, "/repairs?view=urgent");

    expect(wrapper.findAll("[data-issue]")).toHaveLength(5);
    expect(wrapper.find("[data-issue-in-vscode]").exists()).toBe(false);
  });
});

describe("the dialog", () => {
  const opened = async (fake: ReturnType<typeof house>) => {
    const { wrapper } = await mountPanel(fake.hass, "/repairs?view=urgent");
    await wrapper.find("[data-issue-in-vscode]").trigger("click");
    await flushPromises();
    return wrapper;
  };

  it("sends the ticket to the window somebody chose, once", async () => {
    const fake = house();
    fake.state.handoff = {
      ticket: TICKET,
      sessions: ["abcdef012345", "543210fedcba"],
    };
    await opened(fake);
    expect(inDialog("[data-web]")).toBeNull();

    inDialog('[data-window="543210fedcba"]')!.click();
    await flushPromises();

    expect(fake.asked("spook/editor/web_send")).toEqual([
      {
        type: "spook/editor/web_send",
        session: "543210fedcba",
        ticket: TICKET,
      },
    ]);
    expect(outcome()).toContain("vscode.sent");
    expect(inDialog("button")).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  it("sends the ticket to a window of Studio Code Server, right after the app", async () => {
    const fake = house();
    fake.state.handoff = {
      ticket: TICKET,
      studio: ["abcdef012345", "543210fedcba"],
    };
    await opened(fake);
    const places = [
      ...document.querySelectorAll<HTMLElement>(
        "[role=dialog] [data-open-in-vscode] button",
      ),
    ].map(({ dataset }) => dataset.app ?? dataset.studioWindow ?? "web");
    expect(places).toEqual([
      "vscode",
      "abcdef012345",
      "543210fedcba",
      "vscode-insiders",
      "web",
    ]);
    expect(inDialog("[data-studio]")).toBeNull();

    inDialog('[data-studio-window="543210fedcba"]')!.click();
    await flushPromises();

    expect(fake.asked("spook/editor/studio_send")).toEqual([
      {
        type: "spook/editor/studio_send",
        ticket: TICKET,
        session: "543210fedcba",
      },
    ]);
    expect(outcome()).toContain("vscode.studio_sent");
    expect(inDialog("button")).toBeNull();
  });

  it("links to Studio Code Server when none is connected, and lets it wait", async () => {
    const fake = house();
    fake.state.handoff = {
      ticket: TICKET,
      studio: [],
      studio_app: "40817795_vscode",
    };
    await opened(fake);
    const link = inDialog("a[data-studio]")!;
    expect(link.getAttribute("href")).toBe("/app/40817795_vscode");
    expect(link.getAttribute("target")).toBe("_blank");

    // There is no app to open here.
    window.addEventListener("click", (click) => click.preventDefault(), {
      once: true,
    });
    link.click();
    await flushPromises();

    expect(fake.asked("spook/editor/studio_send")).toEqual([
      { type: "spook/editor/studio_send", ticket: TICKET },
    ]);
    expect(outcome()).toContain("vscode.studio_waiting");
    expect(inDialog("a[data-studio]")).toBeNull();
  });

  it("does not open Studio Code Server with a ticket that is too old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = house();
    fake.state.handoff = {
      ticket: TICKET,
      studio: [],
      studio_app: "40817795_vscode",
    };
    await opened(fake);

    vi.setSystemTime(Date.now() + 61_000);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    inDialog("a[data-studio]")!.dispatchEvent(click);
    await flushPromises();

    expect(click.defaultPrevented).toBe(true);
    expect(fake.asked("spook/editor/studio_send")).toEqual([]);
    expect(outcome()).toContain("vscode.error");
  });

  it("leaves Studio Code Server out where the app does not run", async () => {
    await opened(house());

    expect(inDialog("[data-app=vscode-insiders]")).not.toBeNull();
    expect(inDialog("[data-studio], [data-studio-window]")).toBeNull();
  });

  it("opens the bare web editor when no window is connected", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await opened(house());

    inDialog("[data-web]")!.click();
    await flushPromises();

    expect(open.mock.calls[0]![0]).not.toContain(TICKET);
    expect(assign).not.toHaveBeenCalled();
  });

  it("says where to change it in a home that does not take VS Code", async () => {
    const fake = house();
    fake.state.refuseHandoff = { code: "vscode_access_nowhere", message: "No" };
    await opened(fake);

    expect(outcome()).toContain("vscode.nowhere");
    expect(inDialog("button")).toBeNull();
  });

  it("says so when the home stops taking VS Code while the dialog is open", async () => {
    const fake = house();
    fake.state.handoff = { ticket: TICKET, sessions: ["abcdef012345"] };
    await opened(fake);
    fake.state.refuseWebSend = { code: "vscode_access_nowhere", message: "No" };

    inDialog('[data-window="abcdef012345"]')!.click();
    await flushPromises();

    expect(outcome()).toContain("vscode.nowhere");
  });

  it("says so when Spook gives no ticket, and asks anew the next time", async () => {
    const fake = house();
    fake.state.refuseHandoff = { code: "not_found", message: "Gone" };
    const wrapper = await opened(fake);
    expect(outcome()).toContain("vscode.error");
    expect(inDialog("button")).toBeNull();

    document.querySelector<HTMLButtonElement>("[role=dialog] button")!.click();
    await flushPromises();
    fake.state.refuseHandoff = undefined;
    await wrapper.find("[data-issue-in-vscode]").trigger("click");
    await flushPromises();

    expect(outcome()).toBe("");
    expect(inDialog("[data-app=vscode]")!.disabled).toBe(false);
  });

  it("does not launch a ticket that is too old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await opened(house());

    vi.setSystemTime(Date.now() + 61_000);
    inDialog("[data-app=vscode-insiders]")!.click();
    await flushPromises();

    expect(assign).not.toHaveBeenCalled();
    expect(outcome()).toContain("vscode.error");
  });
});
