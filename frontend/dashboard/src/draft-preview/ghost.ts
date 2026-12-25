/**
 * What Spook says on the page of a draft: a small ghost in a corner, that only
 * speaks when somebody asks. Its face tells how things are.
 *
 * Once there is nothing to show anymore, the reason for that takes the page.
 */
import { ghostMarkup } from "../elements/common/ghost";

export type Translate = (key: string) => string;

/** Why the draft on screen is not the newest one. */
export type State = "away" | "mistake" | "undrawn" | "large" | "waiting";

type Face = "content" | "asleep" | "puzzled" | "spooked" | "peek" | "looking";

const faces: Partial<Record<State, Face>> = {
  away: "asleep",
  mistake: "puzzled",
  undrawn: "puzzled",
  large: "puzzled",
};

/** The ones without anything to show. */
const coverFaces: Record<string, Face> = {
  elsewhere: "looking",
  end_unsupported: "puzzled",
  none_large: "puzzled",
  none_mistake: "puzzled",
  none_undrawn: "puzzled",
};

// Everybody has a mistake in their YAML halfway a word.
const patience = 1500;
const startled = 2500;

const styles = `
  :host { position: fixed; z-index: 2; inset-block-end: 0; display: block;
    font: 14px/1.4 var(--ha-font-family-body, sans-serif);
    color: var(--primary-text-color, #212121); }
  svg, svg * { animation: none !important; }
  button { font: inherit; cursor: pointer; background: none; border: 0; }
  :focus-visible { outline: 2px solid var(--primary-color, #03a9f4);
    outline-offset: -2px; border-radius: 6px; }
  .ghost { display: block; width: 28px; height: 28px; padding: 0 0 4px;
    padding-inline-start: 4px; opacity: .5; }
  .ghost svg { display: block; }
  .ghost:is(:hover, :focus-visible, [aria-expanded=true]) { opacity: 1; }
  .status { position: absolute; width: 1px; height: 1px; overflow: hidden;
    clip-path: inset(50%); white-space: nowrap; }
  .bubble { position: absolute; inset-block-end: 32px; inset-inline-start: 8px;
    box-sizing: border-box; width: max-content; max-width: min(300px, 80vw);
    max-height: 60vh; overflow: auto; padding: 10px 14px;
    border: 1px solid var(--divider-color, #ccc);
    border-radius: 12px 12px 12px 2px;
    background: var(--card-background-color, #fff); }
  :host(:dir(rtl)) .bubble { border-radius: 12px 12px 2px; }
  p { margin: 0; }
  p + p { margin-top: 6px; }
  .press { margin-top: 8px; padding: 5px 12px; font-weight: 500;
    border: 1px solid; border-radius: 16px;
    color: var(--primary-color, #03a9f4); }
  [hidden] { display: none !important; }
  .cover { position: fixed; inset: 0; display: grid; place-content: center;
    justify-items: center; gap: 16px; padding: 24px; text-align: center;
    font-size: 18px; outline: none;
    background: var(--primary-background-color, #fafafa); }
  .cover p { max-width: 40em; }
  @media (prefers-reduced-motion: reduce) {
    svg, svg * { transition: none !important; }
  }
  @media (forced-colors: active) { .ghost { opacity: 1; } }
`;

const part = <Tag extends keyof HTMLElementTagNameMap>(
  parent: ParentNode & Node,
  tag: Tag,
  className = "",
  text = "",
) => {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
};

export class Ghost {
  private readonly _host = document.createElement("div");

  private readonly _button: HTMLButtonElement;

  private readonly _bubble: HTMLElement;

  /** For a screen reader: what the face says, and the bubble. */
  private readonly _status: HTMLElement;

  private readonly _cover: HTMLElement;

  private _state?: State;

  private _held = false;

  private _isStartled = false;

  private _calm?: ReturnType<typeof setTimeout>;

  private _patience?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly _translate: Translate,
    private readonly _allow: () => void,
    private readonly _isDark: () => boolean,
  ) {
    const root = this._host.attachShadow({ mode: "open" });
    part(root, "style", "", styles);

    this._button = part(root, "button", "ghost");
    this._button.innerHTML = ghostMarkup("content", 24, !_isDark(), true);
    this._button.setAttribute("aria-label", _translate("name"));
    this._button.setAttribute("aria-expanded", "false");
    this._button.onclick = () => this._open(!!this._bubble.hidden);

    this._bubble = part(root, "div", "bubble");
    this._bubble.hidden = true;
    // It is there before anything is in it, or a screen reader misses that.
    this._status = part(root, "p", "status");
    this._status.setAttribute("role", "status");

    this._cover = part(root, "div", "cover");
    this._cover.hidden = true;
    this._cover.tabIndex = -1;

    root.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape" && !this._bubble.hidden) {
        event.stopPropagation();
        this._open(false);
      }
    });
    document.body.append(this._host);
  }

  /** In the corner of the view, next to the sidebar when that is there. */
  public place(view?: Element): void {
    const { left = 0, right = 0 } = view?.getBoundingClientRect() ?? {};
    // Home Assistant only tells the document. Its body stays left to right.
    this._host.dir = document.dir;
    const isRtl = document.dir === "rtl";
    const start = isRtl && view ? document.body.clientWidth - right : left;
    this._host.style.insetInlineStart = `${Math.max(0, start)}px`;
    this._drawing.dataset.theme = this._isDark() ? "dark" : "light";
  }

  /** What is going on, or nothing for all is well. */
  public state(state?: State): void {
    if (state === "mistake" && this._state !== "mistake") {
      this._patience ??= setTimeout(() => this._become("mistake"), patience);
      return;
    }
    this._become(state);
  }

  private _become(state?: State): void {
    clearTimeout(this._patience);
    this._patience = undefined;
    if (this._state !== state) {
      this._state = state;
      this._status.textContent = state ? this._translate(state) : "";
    }
    this._update();
  }

  /** Something waits for a yes. */
  public held(held: boolean): void {
    this._held = held;
    this._update();
  }

  /** For a moment, when something did not go into the YAML. */
  public startle(): void {
    this._isStartled = true;
    clearTimeout(this._calm);
    this._calm = setTimeout(() => {
      this._isStartled = false;
      this._update();
    }, startled);
    this._update();
  }

  private get _drawing(): SVGElement {
    return this._button.querySelector("svg")!;
  }

  private _update(): void {
    let face: Face = this._held ? "peek" : "content";
    if (this._isStartled) {
      face = "spooked";
    } else if (this._state) {
      face = faces[this._state] ?? face;
    }
    this._drawing.dataset.mood = face;
    this._speak();
  }

  private _open(open: boolean): void {
    this._bubble.hidden = !open;
    this._button.setAttribute("aria-expanded", String(open));
    this._speak();
    // A press of the mouse does not do this everywhere, and Escape needs it.
    this._button.focus();
  }

  private _speak(): void {
    const keys = this._bubble.hidden
      ? []
      : [this._state, this._held && "held", "about"].filter((key) => !!key);
    // The same words again would be read out again, and take the focus along.
    if (this._bubble.dataset.says === String(keys)) {
      return;
    }
    this._bubble.dataset.says = String(keys);
    this._bubble.replaceChildren();
    if (!keys.length) {
      return;
    }
    const texts = (keys as string[]).map(this._translate);
    for (const text of texts) {
      part(this._bubble, "p", "", text);
    }
    this._status.textContent = texts.join(" ");
    if (keys.includes("held")) {
      this._press(this._bubble, "show", () => {
        this._open(false);
        this._allow();
      });
    }
  }

  private _press(parent: HTMLElement, key: string, press: () => void): void {
    part(parent, "button", "press", this._translate(key)).onclick = press;
  }

  /** Hides the dashboard behind the reason that it is not there. */
  public cover(key: string, back?: () => void): void {
    this._bubble.hidden = true;
    this._button.hidden = true;
    this._cover.innerHTML = ghostMarkup(
      coverFaces[key] ?? "asleep",
      96,
      !this._isDark(),
    );
    part(this._cover, "p", "", this._translate(key));
    if (back) {
      this._press(this._cover, "back", back);
    }
    this._cover.hidden = false;
    this._cover.setAttribute("role", "alert");
    // An open dialog would show on top of anything else.
    showDashboard("none");
  }

  public uncover(): void {
    this._cover.hidden = true;
    this._button.hidden = false;
    showDashboard("");
  }
}

const showDashboard = (display: string): void =>
  document
    .querySelector<HTMLElement>("home-assistant")
    ?.style.setProperty("display", display);
