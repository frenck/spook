/**
 * The page of one dashboard draft of Spook for VS Code: the dashboard page of
 * Home Assistant itself, with the draft in it.
 *
 * VS Code is the only one that writes. The page draws what it gets, and hands
 * over what somebody does in the edit mode of Home Assistant. Nothing of a
 * draft is stored here, and nothing on this page changes the home.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { loadTranslations } from "@spook/shared/localize";
import { pageConnection } from "../browser-tab";
import { descendants, type Path } from "../inspection-elements";
import {
  cutAnimations,
  findRoot,
  redraw,
  until,
  viewOf,
  type Root,
} from "./dashboard";
import { Gate, type Config } from "./gate";
import { Ghost, type Translate } from "./ghost";
import { Look } from "./look";
import { definePart } from "./part";
import { Policy } from "./policy";

/** What the bundle has already. Imported here, every page would load it. */
export interface Strings {
  loadTranslations: typeof loadTranslations;
  translationKey: (key: string) => string;
}

type Connection = HomeAssistant["connection"] & {
  close(): void;
};

interface Draft {
  version: number;
  held: boolean;
  /** Not there when it is the same dashboard as the one before. */
  config?: Config;
  /** Where the page can load from. Not there when it can load from anywhere. */
  origins?: string[];
  /** Somebody said yes to everything that waited. */
  allowed?: boolean;
}

interface Point {
  version: number;
  path: Path;
  /** Somebody put the cursor there. */
  moved: boolean;
}

interface Answer {
  id: number;
  ok: boolean;
  version?: number;
  /** Whether the YAML says exactly what is on the page. */
  same?: boolean;
  reason?: string;
}

interface FromEditor {
  draft?: Draft;
  point?: Point;
  answer?: Answer;
  note?: "mistake" | "large";
  end?: End;
}

type Trouble = "away" | "mistake" | "undrawn" | "large";

type End = "closed" | "home" | "unsupported" | "rights";

type Update =
  | { message: FromEditor }
  | { closed: true }
  | { ended: true }
  | { not_loaded: true }
  | { replaced: true };

interface Change {
  config: Config;
  done: () => void;
  fail: (error: Error) => void;
}

const app = () =>
  document.querySelector<
    HTMLElement & { hass?: HomeAssistant & { panels?: unknown } }
  >("home-assistant");

// Not the one of `page.ts`: imported here as well, that would go in a chunk of
// its own, one more file every page loads.
const home = () => app()?.hass;

/** Whether these words are somewhere on the page, like in a dialog. */
const isOnScreen = (text: string): boolean => {
  for (const element of descendants(document)) {
    for (const { nodeType, nodeValue } of element.childNodes) {
      if (nodeType === Node.TEXT_NODE && nodeValue?.includes(text)) {
        return true;
      }
    }
  }
  return false;
};

/** The way Home Assistant tells something in passing. Not twice at once. */
const toast = (message: string): void => {
  if (isOnScreen(message)) {
    return;
  }
  app()?.dispatchEvent(
    new CustomEvent("hass-notification", {
      detail: { message, duration: 10_000, dismissable: true },
    }),
  );
};

const retryAfter = 3000;
const answerWithin = 15_000;
const drawWithin = 20_000;
const sayWithin = 500;
const scrolled = "spook-scrolled";

class DraftPage {
  private readonly _gate: Gate;

  private readonly _look = new Look((path) => {
    // The cards on screen are of this version, whatever came in after it.
    void this._send({ select: { version: this._version, path } });
  });

  private readonly _policy = new Policy(() => {
    this._isBlocked = true;
    this._ghost?.held(true);
  });

  private _connection?: Connection;

  private _ghost?: Ghost;

  /** The browser kept something out that is not to be seen in the YAML. */
  private _isBlocked = false;

  private _ofView?: ResizeObserver;

  private _translate: Translate = () => "";

  private _unsubscribe?: () => Promise<void>;

  private _connected = false;

  /** Counts the subscriptions, so an earlier one has nothing more to say. */
  private _turn = 0;

  private _retry?: ReturnType<typeof setTimeout>;

  /** Why the draft on screen is not the newest one, or why there is none. */
  private _trouble?: Trouble;

  private _over = false;

  /** What is on screen. */
  private _version = 0;

  private _config?: Config;

  /** What came in, and is not on screen yet. */
  private _next?: Draft;

  private _drawing = false;

  private readonly _dialogs = new Set<string>();

  private _pressed = false;

  private readonly _changes: Change[] = [];

  private _asking?: { id: number; answer: (answer: Answer) => void };

  private _asked = 0;

  private _point?: Point;

  private _pointed: Path = [];

  constructor(
    private readonly _session: string,
    private readonly _strings: Strings,
  ) {
    // Before anything else: the page can ask for its dashboard any moment.
    this._gate = new Gate(`spook-draft-${_session}`, {
      save: (config) =>
        new Promise((done, fail) => {
          this._changes.push({ config, done, fail });
          if (this._changes.length === 1) {
            void this._handOver();
          }
        }),
      refusal: () => this._translate("only_looking"),
      name: () => this._translate("name"),
      panels: () => (this._config ? home()?.panels : undefined),
    });
    this._stayHere();
    this._listen();
    cutAnimations();
  }

  public async start(): Promise<void> {
    this._connection = (await pageConnection()).conn as Connection;
    const hass = await until(home, 60_000);
    if (!hass) {
      return;
    }
    const localize = await this._strings.loadTranslations(hass);
    this._translate = (key) =>
      localize(this._strings.translationKey(`draft_preview.${key}`));

    const allow = () => void this._send({ allow: true });
    definePart(this._translate, allow);
    this._ghost = new Ghost(
      this._translate,
      allow,
      () => !!home()?.themes?.darkMode,
    );
    this._connection.addEventListener("ready", () => void this._subscribe());
    this._connection.addEventListener("disconnected", () => {
      // From here on "ready" is what subscribes again.
      this._turn++;
      clearTimeout(this._retry);
      this._away();
    });
    await this._subscribe();
  }

  /** Finds VS Code. It can be away for a while, and come back. */
  private async _subscribe(): Promise<void> {
    if (this._over) {
      return;
    }
    clearTimeout(this._retry);
    const turn = ++this._turn;
    try {
      const unsubscribe = await this._connection!.subscribeMessage<Update>(
        (update) => {
          if (turn === this._turn) {
            this._heard(update);
          }
        },
        {
          type: "spook/editor/inspect",
          side: "browser",
          session: this._session,
          preview: true,
        },
        { resubscribe: false },
      );
      if (turn !== this._turn) {
        return;
      }
      this._unsubscribe = unsubscribe;
      this._connected = true;
      this._ghost?.state();
      this._trouble = undefined;
    } catch {
      if (turn === this._turn) {
        this._tryLater();
      }
    }
  }

  private _tryLater(): void {
    this._away();
    clearTimeout(this._retry);
    this._retry = setTimeout(() => void this._subscribe(), retryAfter);
  }

  private _away(): void {
    this._connected = false;
    this._asking?.answer({ id: this._asking.id, ok: false, reason: "away" });
    if (!this._over) {
      this._tell("away");
    }
  }

  private _tell(trouble: Trouble): void {
    this._trouble = trouble;
    if (this._config) {
      this._ghost?.state(trouble);
    } else {
      this._ghost?.cover(`none_${trouble}`);
    }
  }

  private _heard(update: Update): void {
    if (this._over) {
      return;
    }
    if ("message" in update) {
      this._receive(update.message);
    } else if ("replaced" in update) {
      this._leave("elsewhere", () => location.reload());
    } else if ("ended" in update) {
      this._leave("end_rights");
    } else {
      this._tryLater();
    }
  }

  private async _send(message: Record<string, unknown>): Promise<void> {
    if (!this._connected) {
      return;
    }
    try {
      await this._connection!.sendMessagePromise({
        type: "spook/editor/preview_send",
        side: "browser",
        session: this._session,
        message,
      });
    } catch {
      // VS Code left just now. The page hears so in a moment.
    }
  }

  private _receive({ draft, point, answer, note, end }: FromEditor): void {
    if (end) {
      this._leave(`end_${end}`);
      return;
    }
    if (note) {
      this._tell(note);
    }
    if (answer && answer.id === this._asking?.id) {
      this._asking.answer(answer);
    }
    if (point) {
      const moved = point.moved || (this._point?.moved ?? false);
      this._point = { ...point, moved };
      this._follow();
    }
    if (draft) {
      this._trouble = undefined;
      this._ghost?.uncover();
      this._ghost?.state();
      this._ghost?.held(draft.held || this._isBlocked);
      const config = draft.config ?? this._next?.config;
      this._next = { ...draft, ...(config && { config }) };
      void this._catchUp();
    }
  }

  /** The draft is over here, so nothing of it or of the home stays. */
  private _leave(why: string, back?: () => void): void {
    this._over = true;
    this._turn++;
    this._connected = false;
    this._next = undefined;
    this._config = undefined;
    this._gate.forget();
    this._ghost?.cover(why, back);
    app()?.remove();
    void Promise.resolve(this._unsubscribe?.())
      .catch(() => {
        // It ended on the other side already.
      })
      .then(() => this._connection?.close());
  }

  /** Not while somebody is in the middle of something. */
  private get _busy(): boolean {
    return (
      this._drawing ||
      this._pressed ||
      this._dialogs.size > 0 ||
      this._changes.length > 0
    );
  }

  /** Brings the screen up to what came in, once that disturbs nobody. */
  private async _catchUp(): Promise<void> {
    const next = this._next;
    if (!next || this._busy || this._over) {
      if (next?.config && this._dialogs.size) {
        this._ghost?.state("waiting");
      }
      return;
    }
    if (next.allowed && this._policy.isOn) {
      this._startOver();
      return;
    }
    if (!next.config) {
      this._next = undefined;
      this._version = next.version;
      this._follow();
      return;
    }

    const isFirst = !this._config;
    if (!isFirst && !findRoot()) {
      // The YAML editor of Home Assistant is open. It saves what it has, so
      // that is still the version on screen.
      this._ghost?.state("waiting");
      setTimeout(() => void this._catchUp(), 1000);
      return;
    }

    this._next = undefined;
    this._drawing = true;
    let started = 0;
    let shown = false;
    let failed = false;
    try {
      if (next.origins) {
        await this._limit(next.origins);
      }
      started = performance.now();
      shown = await this._draw(next.config);
    } catch {
      failed = true;
    }
    this._drawing = false;
    if (this._over) {
      return;
    }
    if (failed) {
      // Nobody knows what is on screen, so no change can count from it.
      this._version = 0;
      this._tell("undrawn");
      void this._catchUp();
      return;
    }
    if (!shown) {
      return;
    }
    this._version = next.version;
    this._config = next.config;
    // What went wrong while it was drawing still counts.
    this._ghost?.uncover();
    this._ghost?.state(this._trouble);
    this._place();
    if (isFirst) {
      this._scrollBack();
    }
    this._follow();
    if (!isFirst) {
      void this._send({ shown: Math.round(performance.now() - started) });
    }
    void this._catchUp();
  }

  /** From now on this page only loads from places this home knows. */
  private async _limit(origins: string[]): Promise<void> {
    const resources = await this._connection!.sendMessagePromise({
      type: "lovelace/resources",
    }).catch(() => []);
    this._policy.start(origins, home(), resources);
  }

  /** The browser only lets go of its limits on a new page. */
  private _startOver(): void {
    this._over = true;
    const state = { ...history.state, [scrolled]: window.scrollY };
    history.replaceState(state, "");
    location.reload();
  }

  private _scrollBack(): void {
    const { [scrolled]: top, ...state } = history.state ?? {};
    if (top !== undefined) {
      history.replaceState(state, "");
      window.scrollTo({ top, behavior: "instant" });
    }
  }

  /** Puts what lies over the dashboard where the cards are. */
  private _place(): void {
    const view = viewOf(findRoot());
    this._look.place();
    this._ghost?.place(view ?? undefined);

    // The sidebar can open and close next to it.
    this._ofView?.disconnect();
    if (view) {
      this._ofView = new ResizeObserver(() => {
        this._look.place();
        this._ghost?.place(view);
      });
      this._ofView.observe(view);
    }
  }

  private async _draw(config: Config): Promise<boolean> {
    const isFirst = !this._config;
    this._gate.show(config);
    if (isFirst && !(await this._isThere())) {
      return this._unsupported();
    }

    const root = findRoot();
    if (root && (!isFirst || !this._gate.asked)) {
      // Home Assistant can have asked before this code was here. Then it got
      // an empty dashboard, and it starts to edit in one of those.
      const isLate = isFirst && root.lovelace?.editMode;
      if (!(await redraw(root))) {
        return this._unsupported();
      }
      if (isLate) {
        root.lovelace?.setEditMode?.(false);
      }
    }
    return true;
  }

  /** Whether the page has everything that a draft leans on. */
  private async _isThere(): Promise<boolean> {
    const root = await until<Root>(() => {
      const root = findRoot();
      const { config, setEditMode } = root?.lovelace ?? {};
      return config?.views && setEditMode && viewOf(root) ? root : undefined;
    }, drawWithin);
    return !!root && !!window.navigation;
  }

  /** VS Code shows a sketch in its place, and says why. */
  private _unsupported(): boolean {
    void this._send({ missing: true });
    return false;
  }

  /** Hands over what somebody did, one after the other. */
  private async _handOver(): Promise<void> {
    // Something done on cards that are just there counts from those.
    await until(() => !this._drawing, drawWithin);
    for (let change = this._changes[0]; change; change = this._changes[0]) {
      const answer = await this._ask(change.config);
      if (answer.ok) {
        this._trouble = undefined;
        this._ghost?.state();
        // With more in the YAML by now, this is no version that VS Code knows.
        this._version = (answer.same && answer.version) || 0;
        this._config = change.config;
        this._passBy();
        this._gate.show(change.config);
        change.done();
      } else {
        this._tellWhy(this._refuse(change, answer.reason));
      }
      this._changes.shift();

      // What came after it was made on top of this one, and that is not what
      // the YAML says.
      if (!answer.ok || !answer.same) {
        for (const later of this._changes.splice(0)) {
          this._refuse(later, "moved_on");
        }
      }
    }
    void this._catchUp();
  }

  /** What waited from before this version is part of it by now. */
  private _passBy(): void {
    const next = this._next;
    if (next && next.version < this._version) {
      this._next = {
        ...next,
        version: this._version,
        // Drawn once more, because where it can load from comes along with it.
        ...(next.config && { config: this._config }),
      };
    }
  }

  private _refuse(change: Change, reason = "unsafe"): string {
    const text = this._translate(`refused_${reason}`);
    change.fail(new Error(text));
    return text;
  }

  /**
   * Home Assistant shows why in some of its dialogs. After dragging a card it
   * says nothing at all, so then it gets asked to.
   */
  private _tellWhy(text: string): void {
    this._ghost?.startle();
    setTimeout(() => toast(text), sayWithin);
  }

  private _ask(config: Config): Promise<Answer> {
    const id = ++this._asked;
    if (!this._connected) {
      return Promise.resolve({ id, ok: false, reason: "away" });
    }
    return new Promise((resolve) => {
      const answer = (given: Answer) => {
        clearTimeout(timer);
        this._asking = undefined;
        resolve(given);
      };
      const timer = setTimeout(
        () => answer({ id, ok: false, reason: "away" }),
        answerWithin,
      );
      this._asking = { id, answer };
      void this._send({ change: { id, version: this._version, config } });
    });
  }

  /** Shows where the cursor is in the YAML. */
  private _follow(): void {
    const point = this._point;
    if (!point || point.version !== this._version || this._drawing) {
      return;
    }
    const { path, moved } = point;
    // A change can move a card to another place in the list. The cursor is
    // still on it, so there is nothing to go to.
    const goes = moved && String(path) !== String(this._pointed);
    const view = path[0] === "views" ? path[1] : undefined;
    this._point = { ...point, moved: false };

    if (goes && view !== undefined && view !== this._pointed[1]) {
      this._goTo(view);
    }
    this._pointed = path;
    // A card can take a moment to show up. Only wait for the last one.
    const isOver = () => this._pointed !== path || this._drawing || this._over;
    void until(() => isOver() || this._look.outline(path, goes), 1000);
  }

  private _goTo(view: string | number): void {
    if (this._dialogs.size) {
      return;
    }
    const [, page] = location.pathname.split("/");
    history.replaceState(
      history.state,
      "",
      `/${page}/${view}${location.search}`,
    );
    window.dispatchEvent(
      new CustomEvent("location-changed", { detail: { replace: true } }),
    );
  }

  /** Every way off this page, also the one of a card that somebody made. */
  private _stayHere(): void {
    const page = location.pathname.split("/")[1];
    window.navigation?.addEventListener("navigate", (event) => {
      const to = new URL(event.destination.url);
      const stays =
        to.origin === location.origin && to.pathname.split("/")[1] === page;
      if (stays || !event.cancelable || event.downloadRequest !== null) {
        return;
      }
      event.preventDefault();
      this._ghost?.startle();
      toast(this._translate("stays"));
    });
    window.navigation?.addEventListener("currententrychange", () =>
      // Another view, or in and out of editing.
      requestAnimationFrame(() => this._place()),
    );
  }

  private _listen(): void {
    window.addEventListener("show-dialog", (event) => {
      const { dialogTag } = (event as CustomEvent<{ dialogTag: string }>)
        .detail;
      this._dialogs.add(dialogTag);
    });
    window.addEventListener("dialog-closed", (event) => {
      this._dialogs.delete(
        (event as CustomEvent<{ dialog: string }>).detail.dialog,
      );
      if (!this._dialogs.size && this._next) {
        this._ghost?.state(this._trouble);
      }
      void this._catchUp();
    });

    const press = (pressed: boolean) => () => {
      this._pressed = pressed;
      if (!pressed) {
        // The drop comes first, and what it changed.
        setTimeout(() => void this._catchUp());
      }
    };
    window.addEventListener("pointerdown", press(true), true);
    for (const name of ["pointerup", "pointercancel", "blur", "dragend"]) {
      window.addEventListener(name, press(false), true);
    }

    // Nothing is saved here, so nothing says that it is.
    window.addEventListener(
      "hass-notification",
      (event) => {
        const { message } = (event as CustomEvent<{ message?: unknown }>)
          .detail;
        if (message === home()?.localize("ui.common.successfully_saved")) {
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  }
}

const started = Symbol.for("spook.draft-preview");

export const startDraftPreview = (session: string, strings: Strings): void => {
  // The bundle can be on a page twice. One gate is enough.
  const page = window as unknown as Record<symbol, boolean | undefined>;
  if (page[started]) {
    return;
  }
  page[started] = true;
  void new DraftPage(session, strings).start();
};
