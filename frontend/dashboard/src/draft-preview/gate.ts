/**
 * What stands between the page of a draft and the home. The page asks for its
 * dashboard and saves it like any other: the first is answered with the draft,
 * the second goes to VS Code. Whatever changes something in the home stays
 * here.
 *
 * It sits below everything on the page, so it holds for a card of somebody
 * else just as well. It is no wall against code that sets out to get around
 * it: that runs with the rights of whoever is signed in, here and on every
 * other dashboard.
 */
import commands from "./commands.json";

export type Config = Record<string, unknown>;

export interface Gatekeeper {
  /** Hands a changed dashboard to VS Code. Rejects with what to tell. */
  save(config: Config): Promise<void>;
  /** The text for what is not done from here. */
  refusal(): string;
  /** The pages Home Assistant has, once this page knows them. */
  panels(): unknown;
  /** What this dashboard is called where Home Assistant lists them. */
  name(): string;
}

interface Message {
  id: number;
  type: string;
  url_path?: string | null;
  config?: Config;
  domain?: string;
  service?: string;
  method?: string;
}

// The last word of a command says what it does, like `todo/item/move` and
// `config/entity_registry/remove`. That holds for the integration of somebody
// else as well. The ones that act without saying so are listed by name. A test
// of the integration knows every command, and fails on one that is new.
const verbs = new Set(commands.verbs);
const asking = new Set(commands.asking);
const blocked = new Set(commands.blocked);

// Actions that only answer. Cards use these to get what they show.
const reads = new Set([
  "calendar.get_events",
  "recorder.get_statistics",
  "todo.get_items",
  "weather.get_forecasts",
]);

const writes = ({ type, domain, service, method }: Message): boolean => {
  if (typeof type !== "string") {
    return true;
  }
  if (type === "call_service") {
    return !reads.has(`${domain}.${service}`);
  }
  if (type === "supervisor/api") {
    return method !== undefined && method.toLowerCase() !== "get";
  }
  const words = type.slice(type.lastIndexOf("/") + 1).split("_");
  return (
    blocked.has(type) ||
    (!asking.has(words[0]) && words.some((word) => verbs.has(word)))
  );
};

export class Gate {
  /** Whether the page asked for its dashboard, so it got the draft. */
  public asked = 0;

  private _draft?: Config;

  private readonly _waiting: (() => void)[] = [];

  private _isOver = false;

  constructor(
    private readonly _urlPath: string,
    private readonly _keeper: Gatekeeper,
  ) {
    this._closeSocket();
    this._closeRequests();
  }

  /** What the page gets from now on when it asks. */
  public show(draft: Config): void {
    this._draft = draft;
    for (const answer of this._waiting.splice(0)) {
      answer();
    }
  }

  /** Nothing of the draft stays once it is over. */
  public forget(): void {
    this._isOver = true;
    this._draft = undefined;
    this._waiting.length = 0;
  }

  private _closeSocket(): void {
    const passes = (socket: WebSocket, message: Message) =>
      !this._take(socket, message);
    const send = WebSocket.prototype.send;

    WebSocket.prototype.send = function (data) {
      const messages = ofHomeAssistant(this) ? read(data) : undefined;
      if (!messages) {
        send.call(this, data);
        return;
      }
      // Home Assistant takes more than one at a time as well.
      const left = messages.filter((message) => passes(this, message));
      if (left.length === messages.length) {
        send.call(this, data);
      } else if (left.length) {
        send.call(this, JSON.stringify(left));
      }
    };
  }

  /** Returns whether Home Assistant is not to hear about this one. */
  private _take(socket: WebSocket, message: Message): boolean {
    const { id, type } = message;
    const succeed = (result: unknown) =>
      answer(socket, { id, type: "result", success: true, result });
    const refuse = (text = this._keeper.refusal()) =>
      answer(socket, {
        id,
        type: "result",
        success: false,
        error: { code: "spook_preview", message: text },
      });
    const isDraft = message.url_path === this._urlPath;

    if (type === "lovelace/config") {
      if (!isDraft || this._isOver) {
        // The other dashboards are not in this draft.
        refuse();
        return true;
      }
      this.asked++;
      const hand = () => succeed(this._draft);
      if (this._draft) {
        hand();
      } else {
        this._waiting.push(hand);
      }
      return true;
    }

    if (type === "lovelace/config/save" && isDraft && message.config) {
      this._keeper.save(message.config).then(
        () => succeed(null),
        (error: Error) => refuse(error.message),
      );
      return true;
    }

    // Home Assistant offers to move a card to any of these, so this is the
    // only one there is.
    if (type === "lovelace/dashboards/list") {
      succeed([
        {
          id: this._urlPath,
          url_path: this._urlPath,
          title: this._keeper.name(),
          mode: "storage",
          require_admin: true,
          show_in_sidebar: false,
        },
      ]);
      return true;
    }

    // VS Code can be away for a moment, and this page with it. With the list
    // of pages that it has, the one on screen stays.
    const panels = type === "get_panels" && this._keeper.panels();
    if (panels) {
      succeed(panels);
      return true;
    }

    // The page reports an error of its own this way. That is no news here.
    if (
      type === "call_service" &&
      message.domain === "system_log" &&
      message.service === "write"
    ) {
      succeed(null);
      return true;
    }

    if (writes(message)) {
      refuse();
      return true;
    }
    return false;
  }

  /** The other roads: what goes over HTTP only gets to read. */
  private _closeRequests(): void {
    const refusal = () => this._keeper.refusal();
    const { fetch } = window;

    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : undefined;
      const method = init?.method ?? request?.method ?? "GET";
      if (onlyReads(method, request?.url ?? String(input))) {
        return fetch.call(window, input, init);
      }
      return new Response(JSON.stringify({ message: refusal() }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    };

    const { open } = XMLHttpRequest.prototype;
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ) {
      if (!onlyReads(method, String(url))) {
        throw new Error(refusal());
      }
      return Reflect.apply(open, this, [method, url, ...rest]);
    };

    navigator.sendBeacon = () => false;
  }
}

const ofHomeAssistant = (socket: WebSocket): boolean => {
  const { host, pathname } = new URL(socket.url);
  return host === location.host && pathname === "/api/websocket";
};

const read = (data: unknown): Message[] | undefined =>
  typeof data === "string"
    ? [JSON.parse(data) as Message | Message[]].flat()
    : undefined;

// Home Assistant answers after the message went out, never during.
const answer = (socket: WebSocket, data: unknown): void => {
  setTimeout(() =>
    socket.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(data) }),
    ),
  );
};

const decoded = (path: string): string =>
  path.replace(/%[0-9a-f]{2}/gi, (code) =>
    String.fromCharCode(parseInt(code.slice(1), 16)),
  );

const onlyReads = (method: string, address: string): boolean => {
  const { origin, pathname } = new URL(address, location.href);
  const isHome = origin === location.origin;
  if (/^(?:get|head)$/i.test(method)) {
    // A webhook starts something, however it is called.
    return !isHome || !/^\/api\/webhook\//.test(decoded(pathname));
  }
  // A new token for the session that is there already.
  return isHome && /^post$/i.test(method) && pathname === "/auth/token";
};
