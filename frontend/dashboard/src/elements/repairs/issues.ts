/**
 * The open issues, for the repairs card and the repairs badge.
 *
 * A dashboard can have the card and a badge on every view, and a wall
 * tablet keeps it open all day. So they share one follower per connection
 * to Home Assistant: the first one on the page starts it, the last one to
 * go ends it. Following costs one event subscription, and one
 * `repairs/list_issues` per change of the issue registry. Nothing is
 * polled.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, translationKey } from "@spook/shared/localize";
import {
  followRepairsIssues,
  sortIssues,
  type RepairsIssuesFollower,
  type RepairsIssue,
} from "@spook/shared/repairs";

type Connection = HomeAssistant["connection"];

/** Which issues a card or badge shows. */
export type IssuesOption = "all" | "spook";

export const ISSUES_OPTIONS: IssuesOption[] = ["all", "spook"];

/**
 * The `issues` field of an editor form, the card's and the badge's alike.
 *
 * The labels of a select are fixed when the form is made, so they need
 * Spook's strings loaded by then. With the `localize` the load hands back:
 * the one of `hass` is from before the load.
 */
export const issuesField = async (hass: HomeAssistant | undefined) => {
  const translate = hass
    ? await loadTranslations(hass).catch(() => hass.localize)
    : undefined;

  return {
    name: "issues",
    selector: {
      select: {
        mode: "list",
        options: ISSUES_OPTIONS.map((value) => ({
          value,
          label:
            translate?.(translationKey(`repairs_card.issues.${value}`)) ||
            value,
        })),
      },
    },
  };
};

/** What the card and the badge get: the list, once it is read. */
export interface RepairsSnapshot {
  /** Every issue Home Assistant lists, ignored ones too. Not read yet: undefined. */
  issues?: RepairsIssue[];
  /** The last read failed. */
  failed: boolean;
}

type Listener = (snapshot: RepairsSnapshot) => void;

/**
 * How long the follower outlives the last card. Switching views or editing
 * a dashboard takes every card away and brings them right back, and that is
 * no reason to unsubscribe and subscribe again.
 */
export const LINGER = 5_000;

/** Home Assistant's own Repairs, where an issue is fixed. Admins only. */
export const REPAIRS_PATH = "/config/repairs";

class SharedRepairs {
  private _snapshot: RepairsSnapshot = { failed: false };

  private readonly _listeners = new Set<Listener>();

  private _follower?: RepairsIssuesFollower;

  private _lingerTimer?: ReturnType<typeof setTimeout>;

  public constructor(
    private _hass: HomeAssistant,
    private readonly _forget: () => void,
  ) {}

  public add(hass: HomeAssistant, listener: Listener): void {
    this._hass = hass;
    clearTimeout(this._lingerTimer);
    this._lingerTimer = undefined;

    this._listeners.add(listener);
    listener(this._snapshot);

    this._follower ??= followRepairsIssues(
      () => this._hass,
      (issues) => this._publish({ issues, failed: false }),
      (error) => {
        console.error("Spook could not read the repairs", error);
        this._publish({ ...this._snapshot, failed: true });
      },
    );
  }

  public update(hass: HomeAssistant): void {
    this._hass = hass;
  }

  public refresh(): void {
    void this._follower?.refresh();
  }

  public remove(listener: Listener): void {
    if (!this._listeners.delete(listener) || this._listeners.size) {
      return;
    }

    this._lingerTimer = setTimeout(() => this._stop(), LINGER);
  }

  private _publish(snapshot: RepairsSnapshot): void {
    this._snapshot = snapshot;
    for (const listener of this._listeners) {
      listener(snapshot);
    }
  }

  private _stop(): void {
    this._follower?.stop();
    this._follower = undefined;
    this._forget();
  }
}

const shared = new WeakMap<Connection, SharedRepairs>();

export interface RepairsWatch {
  /** Hand over a newer `hass`, so the next read asks with it. */
  update(hass: HomeAssistant): void;
  /** Read again now, like right after an ignore. */
  refresh(): void;
  stop(): void;
}

/**
 * Calls back with the issues, right away and on every change. Returns what
 * keeps it going and what stops it.
 */
export const watchRepairsIssues = (
  hass: HomeAssistant,
  listener: Listener,
): RepairsWatch => {
  const { connection } = hass;
  let repairs = shared.get(connection);

  if (!repairs) {
    repairs = new SharedRepairs(hass, () => shared.delete(connection));
    shared.set(connection, repairs);
  }

  repairs.add(hass, listener);

  const watching = repairs;
  return {
    update: (newer) => watching.update(newer),
    refresh: () => watching.refresh(),
    stop: () => watching.remove(listener),
  };
};

/** The open issues to show, worst first. Ignored ones never count. */
export const openIssues = (
  issues: RepairsIssue[],
  which: IssuesOption | undefined,
): RepairsIssue[] =>
  sortIssues(
    issues.filter(
      (issue) =>
        !issue.ignored && (which !== "spook" || issue.domain === "spook"),
    ),
  );

/**
 * Opens Home Assistant's own Repairs, the way a card opens anything: with a
 * `hass-action`, so Home Assistant navigates itself.
 */
export const openRepairs = (element: HTMLElement): void => {
  element.dispatchEvent(
    new CustomEvent("hass-action", {
      bubbles: true,
      composed: true,
      detail: {
        config: {
          tap_action: { action: "navigate", navigation_path: REPAIRS_PATH },
        },
        action: "tap",
      },
    }),
  );
};

/**
 * Whether a click is a plain one. One with a modifier, or the middle
 * button, is somebody opening a new tab: the link does that by itself.
 */
export const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/**
 * Hides a card or a badge, or shows it again, so it takes no room at all.
 *
 * The way Home Assistant's own cards and badges do it, like its repairs
 * card: the element sets `hidden`, and tells the card or badge around it,
 * which then hides itself. The section closes the gap.
 */
export const setShown = (
  element: HTMLElement,
  kind: "card" | "badge",
  shown: boolean,
): void => {
  if (element.hidden === !shown) {
    return;
  }

  element.hidden = !shown;
  element.dispatchEvent(
    new CustomEvent(`${kind}-visibility-changed`, {
      bubbles: true,
      composed: true,
      detail: { value: shown },
    }),
  );
};
