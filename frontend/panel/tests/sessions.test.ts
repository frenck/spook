import type {
  SpookSession,
  SpookSessionUser,
} from "@spook/shared/websocket/sessions-list";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  ANDROID_CLIENT_ID,
  clientOf,
  IOS_CLIENT_ID,
  rolesOf,
} from "../src/sessions";
import { homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

enableAutoUnmount(afterEach);

const PANEL = "component.spook.config_panel";

const t = (key: string) => `<${key}>`;

const session = (overrides: Partial<SpookSession> = {}): SpookSession => ({
  id: "phone",
  type: "normal",
  client_id: ANDROID_CLIENT_ID,
  client_name: null,
  created_at: "2026-11-01T08:00:00+00:00",
  last_used_at: "2026-12-02T08:00:00+00:00",
  last_used_ip: "192.168.1.23",
  expire_at: "2027-03-02T08:00:00+00:00",
  is_current: false,
  ...overrides,
});

const user = (overrides: Partial<SpookSessionUser> = {}): SpookSessionUser => ({
  id: "wanda",
  name: "Wanda Ghost",
  is_owner: false,
  is_admin: false,
  is_active: true,
  local_only: false,
  tokens: [],
  ...overrides,
});

/** An administrator on this browser, and Wanda on her phone and heating. */
const household = () => [
  user({
    id: "casper",
    name: "Casper Friendly",
    is_owner: true,
    is_admin: true,
    tokens: [
      session({
        id: "this-browser",
        client_id: "http://homeassistant.local:8123/",
        is_current: true,
      }),
    ],
  }),
  user({
    tokens: [
      session(),
      session({
        id: "heating",
        type: "long_lived_access_token",
        client_id: null,
        client_name: "Heating",
        last_used_at: null,
        last_used_ip: null,
        expire_at: null,
      }),
    ],
  }),
  user({ id: "guest", name: "Guest", is_active: false }),
];

const modal = () => document.body.querySelector('[role="dialog"]');
const press = async (selector: string) => {
  document.body.querySelector<HTMLElement>(selector)?.click();
  await flushPromises();
};

describe("what a session looks like", () => {
  it("names the apps the way the profile page does", () => {
    expect(clientOf(session({ client_id: IOS_CLIENT_ID }), t)).toBe(
      "<sessions_page.ios_app>",
    );
    expect(clientOf(session(), t)).toBe("<sessions_page.android_app>");
  });

  it("names a token by its name, and a browser by its address", () => {
    expect(clientOf(session({ client_name: "Heating" }), t)).toBe(
      "<sessions_page.android_app>",
    );
    expect(
      clientOf(session({ client_id: null, client_name: "Heating" }), t),
    ).toBe("Heating");
    expect(
      clientOf(session({ client_id: "http://homeassistant.local:8123/" }), t),
    ).toBe("http://homeassistant.local:8123/");
    expect(clientOf(session({ client_id: null }), t)).toBe(
      "<sessions_page.unknown_client>",
    );
  });

  it("says owner rather than administrator, and who cannot sign in", () => {
    expect(rolesOf(user({ is_owner: true, is_admin: true }))).toEqual([
      "owner",
    ]);
    expect(
      rolesOf(user({ is_admin: true, is_active: false, local_only: true })),
    ).toEqual(["admin", "inactive", "local_only"]);
    expect(rolesOf(user())).toEqual([]);
  });
});

describe("the signed in page", () => {
  it("shows every user, with where and when each was last used", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    expect(
      wrapper
        .findAll("[data-user]")
        .map((card) => card.attributes("data-user")),
    ).toEqual(["casper", "wanda", "guest"]);

    const phone = wrapper.find('[data-session="phone"]');
    expect(phone.find("[data-client]").text()).toBe(
      `<${PANEL}.sessions_page.android_app>`,
    );
    expect(phone.find("[data-last-used]").text()).toContain(
      '"address":"192.168.1.23"',
    );
    expect(phone.find("[data-token]").exists()).toBe(false);
  });

  it("says a token has no use on record, never that it is unused", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    const heating = wrapper.find('[data-session="heating"]');
    expect(heating.find("[data-token]").exists()).toBe(true);
    expect(heating.find("[data-last-used]").text()).toBe(
      `<${PANEL}.sessions_page.no_use>`,
    );
    expect(heating.find("[data-created]").text()).toContain(
      `${PANEL}.sessions_page.created`,
    );
  });

  it("marks this session, and has no button to remove it", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    const own = wrapper.find('[data-session="this-browser"]');
    expect(own.find("[data-current]").exists()).toBe(true);
    expect(own.find("[data-remove]").exists()).toBe(false);
  });

  it("shows who cannot sign in, and who is signed in nowhere", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    const guest = wrapper.find('[data-user="guest"]');
    expect(guest.find('[data-role="inactive"]').exists()).toBe(true);
    expect(guest.find("[data-nowhere]").exists()).toBe(true);
    expect(
      wrapper.find('[data-user="casper"] [data-role="owner"]').exists(),
    ).toBe(true);
  });

  it("asks first, and removes nothing on cancel", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    await wrapper.find('[data-session="phone"] [data-remove]').trigger("click");
    await flushPromises();

    expect(modal()?.textContent).toContain(
      `${PANEL}.sessions_page.confirm.session_title`,
    );
    expect(modal()?.textContent).toContain('"user":"Wanda Ghost"');

    await press("[data-cancel]");

    expect(callWS).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "spook/sessions/remove" }),
    );
    expect(wrapper.find('[data-session="phone"]').exists()).toBe(true);
  });

  it("asks for the question's words only with the names in them", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    await wrapper.find('[data-session="phone"] [data-remove]').trigger("click");
    await flushPromises();
    await press("[data-cancel]");

    // Home Assistant logs an error for a string asked without its values.
    const asked = vi
      .mocked(hass.localize)
      .mock.calls.filter(([key]) => key.includes("sessions_page.confirm."));
    expect(asked.length).toBeGreaterThan(0);
    for (const [key, values] of asked) {
      if (key.endsWith("_title") || key.endsWith("_text")) {
        expect(values).toEqual({
          user: "Wanda Ghost",
          client: expect.any(String),
        });
      }
    }
  });

  it("removes it once confirmed, and shows the list without it", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");

    await wrapper
      .find('[data-session="heating"] [data-remove]')
      .trigger("click");
    await flushPromises();

    // A token says what stops working, not who gets signed out.
    expect(modal()?.textContent).toContain(
      `${PANEL}.sessions_page.confirm.token_text`,
    );

    await press("[data-go]");

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/sessions/remove",
      token_id: "heating",
    });
    expect(wrapper.find('[data-session="heating"]').exists()).toBe(false);
    expect(wrapper.find('[data-session="phone"]').exists()).toBe(true);
  });

  it("shows the list again after a remove, when a read failed meanwhile", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");
    const [, reconnected] = vi
      .mocked(hass.connection.addEventListener)
      .mock.calls.find(([event]) => event === "ready")!;

    await wrapper.find('[data-session="phone"] [data-remove]').trigger("click");
    await flushPromises();

    // The connection comes back while the question is open, and the read
    // of the list fails.
    state.refuseSessions = { code: "unknown_error", message: "Boo" };
    (reconnected as () => void)();
    await flushPromises();
    expect(wrapper.find("[data-problem]").exists()).toBe(true);

    state.refuseSessions = undefined;
    await press("[data-go]");

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
    expect(wrapper.find('[data-session="phone"]').exists()).toBe(false);
    expect(wrapper.find('[data-session="heating"]').exists()).toBe(true);
  });

  it("asks for the list again when a read passed a slow remove", async () => {
    const { hass, state, holdSessionRemoves } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");
    const [, reconnected] = vi
      .mocked(hass.connection.addEventListener)
      .mock.calls.find(([event]) => event === "ready")!;
    const release = holdSessionRemoves();

    await wrapper.find('[data-session="phone"] [data-remove]').trigger("click");
    await flushPromises();
    await press("[data-go]");

    // While the answer is on its way, Wanda signs in on a tablet, and the
    // connection comes back.
    state.sessions.users[1]!.tokens.push(session({ id: "tablet" }));
    (reconnected as () => void)();
    await flushPromises();

    // The remove answers last, with a list from before the tablet.
    release();
    await flushPromises();

    expect(wrapper.find('[data-session="phone"]').exists()).toBe(false);
    expect(wrapper.find('[data-session="tablet"]').exists()).toBe(true);
  });

  it("says when Home Assistant refuses, and asks for the list again", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");
    state.refuseSessionRemove = { code: "not_found", message: "Gone" };
    callWS.mockClear();

    await wrapper.find('[data-session="phone"] [data-remove]').trigger("click");
    await flushPromises();
    await press("[data-go]");

    expect(document.body.textContent).toContain(
      `<${PANEL}.sessions_page.refused>`,
    );
    // In the page's own words, not Home Assistant's English.
    expect(document.body.textContent).toContain(
      `<${PANEL}.sessions_page.refusals.not_found>`,
    );
    expect(document.body.textContent).not.toContain("Gone");
    expect(callWS).toHaveBeenCalledWith({ type: "spook/sessions/list" });
  });

  it("passes on Home Assistant's message for a refusal it has no words for", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");
    state.refuseSessionRemove = { code: "unknown_error", message: "Boo" };

    await wrapper.find('[data-session="phone"] [data-remove]').trigger("click");
    await flushPromises();
    await press("[data-go]");

    expect(document.body.textContent).toContain("Boo");
  });

  it("says so while Spook is not loaded, and asks again", async () => {
    vi.useFakeTimers();
    const { hass, state } = homeAssistant();
    state.refuseSessions = { code: "not_loaded", message: "Not now" };
    const { wrapper } = await mountPanel(hass, "/sessions");

    expect(wrapper.find("[data-problem]").text()).toContain(
      `${PANEL}.sessions_page.problems.not_loaded`,
    );

    state.refuseSessions = undefined;
    state.sessions = { users: household() };
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.find("[data-problem]").exists()).toBe(false);
    expect(wrapper.findAll("[data-user]")).toHaveLength(3);
  });

  it("asks again when the connection is back", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { wrapper } = await mountPanel(hass, "/sessions");
    const [, reconnected] = vi
      .mocked(hass.connection.addEventListener)
      .mock.calls.find(([event]) => event === "ready")!;

    // Somebody signed out on their own meanwhile.
    state.sessions.users[1]!.tokens = [];
    (reconnected as () => void)();
    await flushPromises();

    expect(wrapper.find('[data-session="phone"]').exists()).toBe(false);
  });

  it("stops listening once the page is gone", async () => {
    const { hass, state } = homeAssistant();
    state.sessions = { users: household() };
    const { router } = await mountPanel(hass, "/sessions");

    await router.push("/settings");
    await flushPromises();

    expect(hass.connection.removeEventListener).toHaveBeenCalledWith(
      "ready",
      expect.any(Function),
    );
  });
});
