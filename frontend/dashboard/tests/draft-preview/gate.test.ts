import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Gate, type Config } from "../../src/draft-preview/gate";

const page = "spook-draft-1";

/** What went out to Home Assistant. */
let out: unknown[] = [];

class FakeSocket extends EventTarget {
  public heard: Record<string, unknown>[] = [];

  constructor(public url = `ws://${location.host}/api/websocket`) {
    super();
    this.addEventListener("message", (event) =>
      this.heard.push(JSON.parse((event as MessageEvent<string>).data)),
    );
  }

  public send(data: unknown): void {
    out.push(typeof data === "string" ? JSON.parse(data) : data);
  }

  public ask(message: object): void {
    this.send(JSON.stringify({ id: 1, ...message }));
  }
}

let panels: object | undefined;
const save = vi.fn<(config: Config) => Promise<void>>();
const originals = {
  fetch: window.fetch,
  send: FakeSocket.prototype.send,
};

const build = () =>
  new Gate(page, {
    save,
    refusal: () => "Nothing changes",
    name: () => "Draft",
    panels: () => panels,
  });

beforeEach(() => {
  out = [];
  panels = undefined;
  vi.useFakeTimers();
  FakeSocket.prototype.send = originals.send;
  vi.stubGlobal("WebSocket", FakeSocket);
  window.fetch = vi.fn(async () => new Response("home"));
  save.mockReset().mockResolvedValue();
});

afterEach(() => {
  window.fetch = originals.fetch;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const answers = async (socket: FakeSocket) => {
  await vi.runAllTimersAsync();
  return socket.heard;
};

describe("the dashboard of the page", () => {
  it("is the draft, also when the page asked before it was there", async () => {
    const gate = build();
    const socket = new FakeSocket();
    socket.ask({ type: "lovelace/config", url_path: page });
    expect(await answers(socket)).toEqual([]);

    gate.show({ views: [] });
    expect(await answers(socket)).toEqual([
      { id: 1, type: "result", success: true, result: { views: [] } },
    ]);
    gate.show({ views: [{}] });
    socket.ask({ type: "lovelace/config", url_path: page });
    expect((await answers(socket))[1].result).toEqual({ views: [{}] });
    expect(gate.asked).toBe(2);
    expect(out).toEqual([]);
  });

  it("goes to VS Code when it is saved, and nowhere else", async () => {
    build();
    const socket = new FakeSocket();
    const config = { views: [{ title: "New" }] };
    socket.ask({ type: "lovelace/config/save", url_path: page, config });
    expect(await answers(socket)).toMatchObject([{ success: true }]);
    expect(save).toHaveBeenCalledWith(config);

    save.mockRejectedValue(new Error("Not like that"));
    socket.ask({ type: "lovelace/config/save", url_path: page, config });
    expect((await answers(socket))[1]).toMatchObject({
      success: false,
      error: { message: "Not like that" },
    });
    expect(out).toEqual([]);
  });

  it("is the only one there is", async () => {
    build();
    const socket = new FakeSocket();
    socket.ask({ type: "lovelace/dashboards/list" });
    socket.ask({ type: "lovelace/config", url_path: null });
    socket.ask({ type: "lovelace/config/save", url_path: null, config: {} });
    socket.ask({ type: "lovelace/config/save", url_path: "other", config: {} });
    const [list, ...others] = await answers(socket);
    expect(list.result).toMatchObject([{ url_path: page, title: "Draft" }]);
    expect(others.map(({ success }) => success)).toEqual([false, false, false]);
    expect(save).not.toHaveBeenCalled();
    expect(out).toEqual([]);
  });
});

it.each([
  { type: "call_service", domain: "light", service: "toggle" },
  { type: "call_service", domain: "script", service: "turn_on" },
  { type: "call_service", domain: "calendar", service: "create_event" },
  { type: "execute_script" },
  { type: "fire_event" },
  { type: "conversation/process" },
  { type: "assist_pipeline/run" },
  { type: "backup/generate" },
  { type: "todo/item/move" },
  { type: "config/entity_registry/update" },
  { type: "config/area_registry/create" },
  { type: "recorder/clear_statistics" },
  { type: "homeassistant/expose_entity" },
  { type: "lovelace/dashboards/update" },
  { type: "lovelace/resources/create" },
  { type: "frontend/set_user_data" },
  { type: "auth/long_lived_access_token" },
  { type: "supervisor/api", method: "post" },
  { type: "http/config/promote" },
  { type: "auth/depose_mfa" },
  { type: "webhook/handle" },
  { type: "zwave_js/begin_rebuilding_routes" },
  { type: "marketplace/repository/refresh" },
  { type: "spook/editor/redeem" },
])("$type $service $method does not leave the page", async (message) => {
  build();
  const socket = new FakeSocket();
  socket.ask(message);
  expect(await answers(socket)).toEqual([
    {
      id: 1,
      type: "result",
      success: false,
      error: { code: "spook_preview", message: "Nothing changes" },
    },
  ]);
  expect(out).toEqual([]);
});

it.each([
  { type: "auth", access_token: "token" },
  { type: "ping" },
  { type: "subscribe_entities" },
  { type: "subscribe_events" },
  { type: "unsubscribe_events" },
  { type: "render_template" },
  { type: "history/stream" },
  { type: "camera/stream" },
  { type: "camera/webrtc/offer" },
  { type: "energy/get_prefs" },
  { type: "todo/item/list" },
  { type: "config/entity_registry/list" },
  { type: "recorder/statistics_during_period" },
  { type: "frontend/get_user_data" },
  { type: "supervisor/api", method: "GET" },
  { type: "call_service", domain: "weather", service: "get_forecasts" },
  { type: "spook/editor/preview_send" },
  { type: "spook/editor/inspect" },
  { type: "subscribe_trigger" },
])("$type $service $method goes to Home Assistant", async (message) => {
  build();
  const socket = new FakeSocket();
  socket.ask(message);
  expect(await answers(socket)).toEqual([]);
  expect(out).toEqual([{ id: 1, ...message }]);
});

it("looks at each of the messages that go out together", async () => {
  const gate = build();
  gate.show({ views: [] });
  const socket = new FakeSocket();
  socket.send(
    JSON.stringify([
      { id: 1, type: "get_states" },
      { id: 2, type: "frontend/set_user_data" },
      { id: 3, type: "lovelace/config", url_path: page },
      { id: 4, type: "ping" },
    ]),
  );
  expect(await answers(socket)).toMatchObject([
    { id: 2, success: false },
    { id: 3, success: true, result: { views: [] } },
  ]);
  expect(out).toEqual([
    [
      { id: 1, type: "get_states" },
      { id: 4, type: "ping" },
    ],
  ]);
  socket.send(JSON.stringify([{ id: 5, type: "fire_event" }]));
  expect(out).toHaveLength(1);
});

it("keeps the page while its address is away for a moment", async () => {
  build();
  const socket = new FakeSocket();
  socket.ask({ type: "get_panels" });
  expect(out).toHaveLength(1);
  panels = { [page]: {} };
  socket.ask({ type: "get_panels" });
  expect(await answers(socket)).toMatchObject([
    { success: true, result: panels },
  ]);
  expect(out).toHaveLength(1);
});

it("leaves the socket of something else alone", () => {
  build();
  const socket = new FakeSocket("wss://elsewhere.example/api/websocket");
  socket.ask({ type: "call_service", domain: "light", service: "toggle" });
  const bytes = new Uint8Array([1]);
  new FakeSocket().send(bytes);
  expect(out).toHaveLength(2);
});

it("keeps an error of the page to itself", async () => {
  build();
  const socket = new FakeSocket();
  socket.ask({ type: "call_service", domain: "system_log", service: "write" });
  expect(await answers(socket)).toMatchObject([{ success: true }]);
  expect(out).toEqual([]);
});

it("only reads over HTTP", async () => {
  const { fetch } = window;
  build();
  await window.fetch("/api/states");
  await window.fetch(new Request("http://localhost:3000/api/config"));
  await window.fetch("/auth/token", { method: "POST" });
  expect(fetch).toHaveBeenCalledTimes(3);

  for (const response of [
    await window.fetch("/api/services/light/toggle", { method: "POST" }),
    await window.fetch(
      new Request("http://localhost:3000/api/x", { method: "delete" }),
    ),
    await window.fetch("https://elsewhere.example/auth/token", {
      method: "POST",
    }),
    await window.fetch("/auth/token", { method: "DELETE" }),
    await window.fetch("/api/webhook/x"),
    await window.fetch("/api/%77ebhook/x"),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Nothing changes" });
  }
  expect(fetch).toHaveBeenCalledTimes(3);

  const request = new XMLHttpRequest();
  expect(() => request.open("POST", "/api/services/light/toggle")).toThrow(
    "Nothing changes",
  );
  expect(navigator.sendBeacon("/api/webhook/x")).toBe(false);
});
