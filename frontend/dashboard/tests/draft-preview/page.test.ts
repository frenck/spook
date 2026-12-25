import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The page of one draft, between a fake Home Assistant and a fake VS Code. */
const session = "a".repeat(32);
const page = `spook-draft-${session}`;

interface Message {
  id?: number;
  success?: boolean;
  result?: unknown;
  error?: { message: string };
  change?: { id: number; version: number; config: object };
  missing?: boolean;
  shown?: number;
  message?: Message;
}

interface Lovelace {
  config: unknown;
  editMode?: boolean;
  setEditMode: () => void;
}

let hear: (update: object) => void;
let refuseUs: boolean;
let hearing: (typeof hear)[];
let sent: Message[];
let went: Message[];
let toasts: string[];
let closed: boolean;
let socket: EventTarget & { send(data: string): void };
let root: HTMLElement & { lovelace?: Lovelace };
let connection: EventTarget;

class FakeSocket extends EventTarget {
  public url = `ws://${location.host}/api/websocket`;

  public send(data: string): void {
    went.push(JSON.parse(data));
  }
}

/** What the dashboard page of Home Assistant does: ask, and draw. */
const drawn = async () => {
  const id = Math.random();
  const answer = new Promise<Message>((resolve) => {
    const listen = (event: Event) => {
      const message = JSON.parse((event as MessageEvent<string>).data);
      if (message.id === id) {
        socket.removeEventListener("message", listen);
        resolve(message);
      }
    };
    socket.addEventListener("message", listen);
  });
  socket.send(JSON.stringify({ id, type: "lovelace/config", url_path: page }));
  const { result } = await answer;
  root.lovelace = {
    config: result,
    editMode: root.lovelace?.editMode,
    setEditMode: () => {},
  };
};

const settle = (time = 1000) => vi.advanceTimersByTimeAsync(time);
const ghost = () => {
  const { shadowRoot } = [...document.body.children].find((element) =>
    element.shadowRoot?.querySelector(".ghost"),
  )!;
  const cover = shadowRoot!.querySelector<HTMLElement>(".cover")!;
  return {
    face: shadowRoot!.querySelector<SVGElement>(".ghost svg")!.dataset.mood,
    status: shadowRoot!.querySelector(".status")!.textContent,
    cover: cover.hidden ? "" : cover.querySelector("p")!.textContent,
    press: () => cover.querySelector<HTMLElement>(".press")!.click(),
  };
};
const views = (...titles: string[]) => ({
  views: titles.map((title) => ({ title })),
});
const draft = async (version: number, config?: object, more = {}) => {
  hear({
    message: {
      draft: { version, held: false, ...(config && { config }), ...more },
    },
  });
  await settle();
};
const last = <Name extends keyof Message>(name: Name) =>
  sent.filter((message) => name in message).pop()?.[name];
const ask = (message: object) => {
  const answers: Message[] = [];
  socket.addEventListener("message", (event) =>
    answers.push(JSON.parse((event as MessageEvent<string>).data)),
  );
  socket.send(JSON.stringify(message));
  return answers;
};
const save = (config: object) =>
  ask({ id: 7, type: "lovelace/config/save", url_path: page, config });

const { fetch } = window;

const start = async ({ withRoot = true, lost = false } = {}) => {
  refuseUs = lost;
  hearing = [];
  // The pages of the tests before this one still listen to theirs.
  connection = new EventTarget();
  history.replaceState(null, "", `/${page}/0`);
  const app = Object.assign(document.createElement("home-assistant"), {
    hass: { localize: () => "Saved" },
  });
  app.attachShadow({ mode: "open" });
  app.addEventListener("hass-notification", (event) =>
    toasts.push((event as CustomEvent<{ message: string }>).detail.message),
  );
  document.body.append(app);
  root = document.createElement("hui-root");
  root.attachShadow({ mode: "open" }).innerHTML =
    '<div class="header"></div><div id="view"></div>';
  root.addEventListener("config-refresh", () => void drawn());
  if (withRoot) {
    app.shadowRoot!.append(root);
  }

  vi.stubGlobal("WebSocket", FakeSocket);
  Object.assign(window, {
    navigation: new EventTarget(),
    hassConnection: Promise.resolve({
      conn: Object.assign(connection, {
        subscribeMessage: async (listener: typeof hear, message: object) => {
          expect(message).toMatchObject({ session, side: "browser" });
          if (refuseUs) {
            throw { code: "not_subscribed" };
          }
          // The place goes to the last one that asks for it.
          hearing[hearing.length - 1]?.({ replaced: true });
          hearing.push(listener);
          hear = listener;
          return async () => {};
        },
        sendMessagePromise: async ({ message }: Message) => {
          if (message) {
            sent.push(message);
          }
        },
        close: () => {
          closed = true;
        },
      }),
    }),
  });
  vi.resetModules();
  const { startDraftPreview } = await import("../../src/draft-preview");
  startDraftPreview(session, {
    loadTranslations: (async () => (key: string) => key) as never,
    translationKey: (key) => key.replace("draft_preview.", ""),
  });
  socket = new FakeSocket();
  if (withRoot) {
    void drawn();
  }
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  went = [];
  toasts = [];
  closed = false;
});

const reset = () => {
  delete (window as unknown as Record<symbol, unknown>)[
    Symbol.for("spook.draft-preview")
  ];
  window.fetch = fetch;
  document.body.replaceChildren();
  document.head.replaceChildren();
};

afterEach(() => {
  reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("draws the draft, and every next one", async () => {
  await start();
  await draft(1, views("Hall"));
  expect(root.lovelace!.config).toEqual(views("Hall"));
  await draft(2, views("Porch"));
  expect(root.lovelace!.config).toEqual(views("Porch"));
  expect(last("shown")).toBeGreaterThanOrEqual(0);
  expect(ghost()).toMatchObject({ face: "content", status: "", cover: "" });
  expect(toasts).toEqual([]);
  expect(went).toEqual([]);
});

it("keeps the last version during a mistake, and says so", async () => {
  await start();
  await draft(1, views("Hall"));
  hear({ message: { note: "mistake" } });
  await settle(1500);
  expect(ghost()).toMatchObject({ face: "puzzled", status: "mistake" });
  expect(root.lovelace!.config).toEqual(views("Hall"));
  await draft(2);
  expect(ghost().status).toBe("");
});

it("says why there is nothing, when there was nothing before", async () => {
  await start();
  hear({ message: { note: "mistake" } });
  expect(ghost().cover).toBe("none_mistake");
  await draft(1, views("Hall"));
  expect(ghost().cover).toBe("");
  expect(root.lovelace!.config).toEqual(views("Hall"));
});

it("waits for VS Code, and never claims to show a draft it did not get", async () => {
  await start({ lost: true });
  expect(ghost().cover).toBe("none_away");
  refuseUs = false;
  await settle(3000);
  await draft(1, views("Hall"));
  expect(ghost().cover).toBe("");
});

it("leaves an open dialog alone, and catches up after it", async () => {
  await start();
  await draft(1, views("Hall"));
  const dialog = (type: string, detail: object) =>
    root.dispatchEvent(
      new CustomEvent(type, { detail, bubbles: true, composed: true }),
    );
  dialog("show-dialog", { dialogTag: "hui-dialog-edit-card" });
  await draft(2, views("Porch"));
  expect(root.lovelace!.config).toEqual(views("Hall"));
  expect(ghost().status).toBe("waiting");

  dialog("dialog-closed", { dialog: "hui-dialog-edit-card" });
  await settle();
  expect(root.lovelace!.config).toEqual(views("Porch"));
  expect(ghost().status).toBe("");
});

it("hands over a change, and is done once the YAML has it", async () => {
  await start();
  await draft(4, views("Hall"));
  const answers = save(views("Porch"));
  await settle();
  const change = last("change")!;
  expect(change).toMatchObject({ version: 4, config: views("Porch") });
  expect(answers).toEqual([]);

  const answer = { id: change.id, ok: true, version: 5, same: true };
  hear({ message: { answer } });
  await settle();
  expect(answers).toMatchObject([{ id: 7, success: true }]);

  // The next one counts from there.
  save(views("Attic"));
  await settle();
  expect(last("change")!.version).toBe(5);
  expect(went).toEqual([]);
});

it("a change on what is not the draft anymore does not count from it", async () => {
  await start();
  await draft(4, views("Hall"));
  save(views("Porch"));
  await settle();
  const { id } = last("change")!;
  // Somebody typed on in the YAML in the meantime.
  hear({ message: { answer: { id, ok: true, version: 5, same: false } } });
  await settle();
  save(views("Attic"));
  await settle();
  expect(last("change")!.version).not.toBe(5);
});

it("a change that is refused says why, and so does what came on top", async () => {
  await start();
  await draft(1, views("Hall"));
  const answers = save(views("Porch"));
  save(views("Attic"));
  await settle();
  const answer = { id: last("change")!.id, ok: false, reason: "unsafe" };
  hear({ message: { answer } });
  await settle();
  expect(answers.map((one) => one.error!.message)).toEqual([
    "refused_unsafe",
    "refused_moved_on",
  ]);
  expect(sent.filter((message) => "change" in message)).toHaveLength(1);
  // Once, and with the reason of the one that went wrong.
  expect(toasts).toEqual(["refused_unsafe"]);
  expect(ghost().face).toBe("spooked");
});

it("does not repeat what a dialog of Home Assistant says already", async () => {
  await start();
  await draft(1, views("Hall"));
  save(views("Porch"));
  await settle();
  const alert = document.createElement("ha-alert");
  alert.textContent = "Saving failed: refused_unsafe";
  root.shadowRoot!.append(alert);
  const answer = { id: last("change")!.id, ok: false, reason: "unsafe" };
  hear({ message: { answer } });
  await settle();
  expect(toasts).toEqual([]);
});

it("limits where it loads from, and only lets go on a new page", async () => {
  const reload = vi.fn();
  const { location: real } = window;
  vi.stubGlobal(
    "location",
    new Proxy(real, {
      get: (target, name) =>
        name === "reload" ? reload : Reflect.get(target, name),
    }),
  );
  await start();
  await draft(1, views("Hall"));
  expect(document.head.querySelector("meta")).toBeNull();
  await draft(2, views("Porch"), { origins: ["https://a.example"] });
  const { content } = document.head.querySelector("meta")!;
  expect(content).toContain("https://a.example");

  document.dispatchEvent(new Event("securitypolicyviolation"));
  await draft(3, views("Attic"), { origins: [] });
  expect(ghost().face).toBe("peek");
  expect(reload).not.toHaveBeenCalled();
  await draft(4, views("Attic"), { allowed: true });
  expect(reload).toHaveBeenCalledOnce();
});

it("a lost connection keeps the dashboard, and refuses changes", async () => {
  await start();
  await draft(1, views("Hall"));
  const waiting = save(views("Porch"));
  await settle();
  connection.dispatchEvent(new Event("disconnected"));
  await settle();
  expect(waiting[0].error!.message).toBe("refused_away");
  await settle(2000);
  expect(ghost()).toMatchObject({ face: "asleep", status: "away" });
  expect(root.lovelace!.config).toEqual(views("Hall"));

  connection.dispatchEvent(new Event("ready"));
  await draft(2, views("Porch"));
  expect(ghost()).toMatchObject({ status: "", cover: "" });
});

it("an end leaves nothing of the home on the page", async () => {
  for (const [message, reason] of [
    [{ message: { end: "home" } }, "end_home"],
    [{ message: { end: "closed" } }, "end_closed"],
    [{ ended: true }, "end_rights"],
    [{ replaced: true }, "elsewhere"],
  ] as const) {
    await start();
    await draft(1, views("Hall"));
    hear(message);
    await settle();
    expect(ghost().cover).toBe(reason);
    expect(document.querySelector("home-assistant")).toBeNull();
    expect(closed).toBe(true);

    // Not for who asks for it either, and nothing brings it back.
    const answers = ask({ id: 9, type: "lovelace/config", url_path: page });
    await draft(3, views("Attic"));
    expect(answers[0].success).toBe(false);
    expect(ghost().cover).toBe(reason);
    reset();
  }
});

it("tells VS Code when Home Assistant does not have what it needs", async () => {
  await start({ withRoot: false });
  await draft(1, views("Hall"));
  expect(last("missing")).toBeUndefined();
  await settle(20_000);
  expect(last("missing")).toBe(true);
});

it("stays on the page, whatever wants to leave it", async () => {
  await start();
  const leave = (url: string, more = {}) => {
    const event = new Event("navigate", { cancelable: true });
    Object.assign(event, {
      destination: { url: new URL(url, location.href).href },
      downloadRequest: null,
      ...more,
    });
    window.navigation!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leave("/config/areas")).toBe(true);
  expect(toasts).toEqual(["stays"]);
  expect(leave("https://elsewhere.example/")).toBe(true);
  expect(leave(`/${page}/kitchen?edit=1`)).toBe(false);
  expect(leave("/api/file", { downloadRequest: "file.txt" })).toBe(false);
});

it("subscribes once, also when both sides were away", async () => {
  await start();
  await draft(1, views("Hall"));
  // VS Code went, and right after that this page lost its connection as well.
  hear({ closed: true });
  hearing = [];
  await settle(500);
  connection.dispatchEvent(new Event("disconnected"));
  await settle(500);
  connection.dispatchEvent(new Event("ready"));
  await settle(10_000);
  expect(hearing).toHaveLength(1);
  await draft(2, views("Porch"));
  expect(ghost()).toMatchObject({ status: "", cover: "" });
  expect(root.lovelace!.config).toEqual(views("Porch"));

  // Another page is still another page.
  hear({ replaced: true });
  expect(ghost().cover).toBe("elsewhere");
});

it("what waited for a dialog does not undo what came from that dialog", async () => {
  await start();
  await draft(1, views("Hall"));
  const dialog = (type: string, detail: object) =>
    root.dispatchEvent(
      new CustomEvent(type, { detail, bubbles: true, composed: true }),
    );
  dialog("show-dialog", { dialogTag: "hui-dialog-edit-card" });
  // Something else in the YAML first, and then only a comment.
  await draft(2, views("Attic"));
  await draft(3);
  save(views("Porch"));
  await settle();
  const { id } = last("change")!;
  hear({ message: { answer: { id, ok: true, version: 4, same: true } } });
  dialog("dialog-closed", { dialog: "hui-dialog-edit-card" });
  await settle();
  expect(root.lovelace!.config).not.toEqual(views("Attic"));
  save(views("Cellar"));
  await settle();
  expect(last("change")!.version).toBe(4);
});

it("a newer draft that waited for a dialog is still drawn", async () => {
  await start();
  await draft(1, views("Hall"));
  save(views("Porch"));
  await settle();
  const { id } = last("change")!;
  await draft(3, views("Attic"));
  hear({ message: { answer: { id, ok: true, version: 2, same: true } } });
  await settle();
  expect(root.lovelace!.config).toEqual(views("Attic"));
});

it("goes on after a draft that could not be drawn", async () => {
  await start();
  await draft(1, views("Hall"));
  const scroll = vi.spyOn(window, "scrollTo").mockImplementationOnce(() => {
    throw new Error("unexpected");
  });
  await draft(2, views("Porch"));
  expect(scroll).toHaveBeenCalled();
  await settle(1500);
  expect(ghost().status).toBe("undrawn");

  await draft(3, views("Attic"));
  expect(root.lovelace!.config).toEqual(views("Attic"));
  expect(ghost().status).toBe("");
  expect(last("shown")).toBeGreaterThanOrEqual(0);
});

it("says so when not even the first draft could be drawn", async () => {
  await start();
  const { navigation } = window;
  Object.defineProperty(window, "navigation", {
    configurable: true,
    get: () => {
      throw new Error("unexpected");
    },
  });
  await draft(1, views("Hall"));
  expect(ghost().cover).toBe("none_undrawn");

  Object.defineProperty(window, "navigation", {
    configurable: true,
    value: navigation,
    writable: true,
  });
  await draft(2, views("Porch"));
  expect(ghost()).toMatchObject({ cover: "", status: "" });
});

it("a mistake that comes while it draws is still one after that", async () => {
  await start();
  const send = (version: number, title: string) => {
    hear({
      message: { draft: { version, held: false, config: views(title) } },
    });
    hear({ message: { note: "mistake" } });
  };
  // The first one takes the place of nothing.
  send(1, "Hall");
  expect(ghost().cover).toBe("none_mistake");
  await settle(1000);
  expect(ghost()).toMatchObject({ cover: "", status: "" });
  await settle(1500);
  expect(ghost()).toMatchObject({ cover: "", status: "mistake" });

  send(2, "Porch");
  await settle(1000);
  expect(root.lovelace!.config).toEqual(views("Porch"));
  await settle(1500);
  expect(ghost().status).toBe("mistake");
  await draft(3, views("Porch"));
  expect(ghost().status).toBe("");
});

it("only the last place of the cursor gets a line around it", async () => {
  const lined: string[] = [];
  const animate = vi.fn(function (this: Element) {
    lined.push(this.id);
    return { cancel: () => lined.splice(0) } as unknown as Animation;
  });
  Element.prototype.animate = animate;
  await start();
  const cards = [{ type: "a" }, { type: "b" }];
  const config = { views: [{ cards }] };
  await draft(1, config);
  const mount = (index: number) =>
    root.shadowRoot!.querySelector("#view")!.append(
      Object.assign(document.createElement("hui-card"), {
        id: cards[index].type,
        config: cards[index],
      }),
    );
  Object.assign(root, { config });
  mount(1);
  const point = (index: number) =>
    hear({
      message: {
        point: { version: 1, path: ["views", 0, "cards", index], moved: true },
      },
    });
  point(0);
  await settle(100);
  point(1);
  await settle(100);
  expect(lined).toEqual(["b"]);
  mount(0);
  await settle(1000);
  expect(lined).toEqual(["b"]);
});
