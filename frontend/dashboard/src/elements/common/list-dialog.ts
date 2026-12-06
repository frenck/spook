/**
 * The list a badge opens: what it counts, one row each, every row a way to
 * what it is about. Like Home Assistant's more info dialog, small.
 *
 * A badge with only a number says nothing on a phone, where there is no
 * hover. Selected, with a finger or a keyboard, it shows which ones.
 *
 * The dialog itself is in `list-dialog-view.ts`, loaded with `import()` the
 * first time a list opens: the bundle every page loads has no room for
 * what most people never open.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type { ShownList } from "./list-dialog-view";

/** The icon of a row: an `mdi:` name, an SVG path, or an entity's own. */
export type ListIcon = { colour?: string } & (
  { icon: string } | { path: string } | { stateObj: HassEntity }
);

/** One thing in the list. */
export interface ListRow {
  /** What it is, like its entity ID: the same row, from one update to the next. */
  key: string;
  icon: ListIcon;
  name: string;
  /** What is going on with it, on the right. */
  state?: string;
  /**
   * What selecting it does: opens its more info, or its page. Without it,
   * the row only says what it is, like a device page for a user who is not
   * an administrator.
   */
  select?: () => void;
}

export interface ListContent {
  title: string;
  rows: ListRow[];
  /** Shown when the list is empty. */
  empty?: string;
  /** A button under the list, like the count badge's "Details". */
  footer?: { label: string; select: () => void };
}

/** What the view needs on top: words of Home Assistant, and `hass`. */
export interface ListView extends ListContent {
  hass: HomeAssistant;
  closeLabel: string;
}

type Host = ReactiveControllerHost &
  HTMLElement & {
    renderRoot: HTMLElement | DocumentFragment;
    hass?: HomeAssistant;
  };

export class ListDialog implements ReactiveController {
  private _shown?: ShownList;

  /** Asked for and not closed since: loading, or shown. */
  private _wanted = false;

  /** `content` is asked again on every update of the badge, while open. */
  constructor(
    private readonly _host: Host,
    private readonly _content: () => ListContent,
  ) {
    _host.addController(this);
  }

  get open(): boolean {
    return this._wanted;
  }

  show(): void {
    if (this._wanted) {
      return;
    }

    this._wanted = true;
    import("./list-dialog-view")
      .then(({ showList }) => {
        // Closed while it loaded, or shown by an earlier load already.
        if (!this._wanted || this._shown) {
          return;
        }

        const view = this._view();
        if (!view || !this._host.isConnected) {
          this._wanted = false;
          return;
        }

        this._shown = showList(this._host.renderRoot, view, () => {
          this._shown = undefined;
          this._wanted = false;
        });
      })
      .catch((error: unknown) => {
        this._wanted = false;
        console.error("Spook could not open the list", error);
      });
  }

  close(): void {
    this._wanted = false;
    this._shown?.close();
  }

  hostUpdated(): void {
    const view = this._shown && this._view();
    if (view) {
      this._shown!.update(view);
    }
  }

  hostDisconnected(): void {
    this.close();
  }

  private _view(): ListView | undefined {
    const hass = this._host.hass;
    if (!hass) {
      return undefined;
    }

    return {
      ...this._content(),
      hass,
      closeLabel: hass.localize("ui.common.close") || "Close",
    };
  }
}

/** Opens the list with Enter or Space, like a button does. */
export const pressByKey =
  (press: () => void) =>
  (event: KeyboardEvent): void => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();
    press();
  };
