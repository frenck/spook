/**
 * Home Assistant's own dialog for one repair, on top of the panel: the fix
 * flow of one that has a fix, the explanation of one that has not.
 *
 * The panel runs in an iframe, and the dialogs live in the page around it.
 * Which dialog a repair gets is a list of rules in Home Assistant, kept in
 * the element that draws the rows of its Repairs page. So that element
 * draws one row, out of sight, and the row is pressed. Nothing of those
 * rules is copied here.
 *
 * Home Assistant loads that element only with its Repairs page. When no
 * page did yet, the routes of Home Assistant load it: the ones the panel is
 * in itself, and then the ones of Settings.
 *
 * None of this is a public API of Home Assistant. Every step that is not as
 * expected, or takes too long, ends on the Repairs page instead: a press
 * always leads somewhere. `scripts/check-code-editor.ts` checks daily that
 * all of it is still there.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import {
  fetchRepairsIssues,
  loadIssueTranslations,
  type RepairsIssue,
} from "@spook/shared/repairs";
import { navigateInHomeAssistant } from "./hass";

/** Which repair: the two that make one unique. */
export type RepairId = Pick<RepairsIssue, "domain" | "issue_id">;

/**
 * Home Assistant's Repairs page, for a new tab and for when the dialog does
 * not open. Back from there comes here, rather than to Settings.
 */
export const REPAIRS_PATH = "/config/repairs?historyBack=1";

const ROWS_TAG = "ha-config-repairs";

// How long Home Assistant gets to open the dialog, all steps together. A
// first time loads a part of its Settings, which is slow on a slow line.
const OPEN_TIMEOUT_IN_MS = 10_000;

/** An element of Home Assistant that shows one of several pages. */
interface RouterElement extends HTMLElement {
  routerOptions: {
    routes: Record<string, { load: () => Promise<unknown> }>;
  };
}

/**
 * The element that draws the rows of the Repairs page. Up to Home Assistant
 * 2026.12 it takes `hass`. Since 2027.1 it finds what it needs above it, on
 * the root element of Home Assistant, which the panel is in, and leaves
 * `hass` alone.
 */
interface RowsElement extends HTMLElement {
  hass: HomeAssistant;
  narrow: boolean;
  repairsIssues: RepairsIssue[];
  updateComplete: Promise<unknown>;
}

type ShowDialogEvent = CustomEvent<{ dialogImport?: () => Promise<unknown> }>;

/** Loads the element that draws the rows, unless a page already did. */
const loadRows = async (customPanel: HTMLElement): Promise<void> => {
  const main = window.parent as typeof window;
  if (main.customElements.get(ROWS_TAG)) {
    return;
  }

  const panels = customPanel.closest<RouterElement>("partial-panel-resolver")!;
  await panels.routerOptions.routes.config!.load();

  // Only made, never put on the page: its routes are all there is to it.
  const settings = main.document.createElement(
    "ha-panel-config",
  ) as RouterElement;
  await settings.routerOptions.routes.repairs!.load();
};

/**
 * Presses the row of one repair, and waits for the dialog it asks for.
 * Throws when any of it is not as expected.
 */
const pressRow = async (
  customPanel: HTMLElement,
  hass: HomeAssistant,
  repair: RepairId,
  signal: AbortSignal,
): Promise<void> => {
  const [issues] = await Promise.all([
    fetchRepairsIssues(hass),
    loadIssueTranslations(hass, repair.domain),
    // The dialogs speak with the words of Settings, and leave out what they
    // have no words for, like the text on a button.
    hass.loadFragmentTranslation("config"),
    loadRows(customPanel),
  ]);
  signal.throwIfAborted();

  const issue = issues.find(
    ({ domain, issue_id }) =>
      domain === repair.domain && issue_id === repair.issue_id,
  );
  if (!issue) {
    throw new Error("Home Assistant does not have this repair anymore");
  }

  // A dialog can ask for another one through the rows, so they stay until
  // the next repair is opened, or Home Assistant leaves the panel.
  customPanel.querySelector(ROWS_TAG)?.remove();
  const rows = window.parent.document.createElement(ROWS_TAG) as RowsElement;
  Object.assign(rows, { hass, narrow: true, repairsIssues: [issue] });
  rows.hidden = true;
  customPanel.append(rows);
  signal.addEventListener("abort", () => rows.remove());

  // Held until the dialog is loaded. Home Assistant waits for a dialog that
  // does not load before it goes to another page, the Repairs page too.
  const asked = new Promise<ShowDialogEvent>((resolve) => {
    rows.addEventListener(
      "show-dialog",
      (event) => {
        event.stopImmediatePropagation();
        resolve(event as ShowDialogEvent);
      },
      { once: true },
    );
  });

  await rows.updateComplete;
  const row = Array.from(
    rows.shadowRoot!.querySelectorAll<HTMLElement & { issue?: unknown }>("*"),
  ).find((element) => element.issue === issue);
  row!.click();

  const { detail } = await asked;
  await detail.dialogImport?.();
  signal.throwIfAborted();

  rows.dispatchEvent(
    new (window.parent as typeof window).CustomEvent("show-dialog", {
      bubbles: true,
      composed: true,
      detail,
    }),
  );
};

/** Why an attempt ended that nobody waits for anymore. */
const NO_LONGER_WANTED = "Somebody went on to something else";

/** The attempt under way. */
let pending:
  | { repair: RepairId; attempt: AbortController; done: Promise<boolean> }
  | undefined;

/**
 * Opens the dialog of a repair, or the Repairs page when that fails. Says
 * whether it is the dialog. Neither for somebody who went to another page,
 * or on to another repair, while it loaded: that is what they want to see.
 */
const openRepair = async (
  customPanel: HTMLElement,
  hass: HomeAssistant,
  repair: RepairId,
  attempt: AbortController,
): Promise<boolean> => {
  const { signal } = attempt;
  const ended = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });

  const timer = setTimeout(
    () => attempt.abort(new Error("Home Assistant took too long")),
    OPEN_TIMEOUT_IN_MS,
  );

  // How the panel follows the main window too: see src/history.ts.
  const main = window.parent;
  const pressedOn = main.location.href;
  const onMoved = () => {
    if (main.location.href !== pressedOn) {
      attempt.abort(NO_LONGER_WANTED);
    }
  };
  main.addEventListener("popstate", onMoved);
  main.addEventListener("location-changed", onMoved);

  try {
    await Promise.race([pressRow(customPanel, hass, repair, signal), ended]);
    return true;
  } catch (error) {
    // Takes the rows away, also when it was one of the steps that failed.
    attempt.abort(error);
    if (signal.reason === NO_LONGER_WANTED) {
      return false;
    }

    console.warn("Spook could not open the repair, only the page", error);
    navigateInHomeAssistant(REPAIRS_PATH);
    return false;
  } finally {
    clearTimeout(timer);
    main.removeEventListener("popstate", onMoved);
    main.removeEventListener("location-changed", onMoved);
  }
};

/**
 * Follows a link about one repair: its dialog, on top of the panel. A press
 * with a modifier is somebody opening a new tab: that one is left to the
 * browser, like a panel outside Home Assistant. Resolves once the dialog,
 * or the Repairs page, is asked for.
 */
export const followRepair = async (
  event: MouseEvent,
  hass: HomeAssistant,
  repair: RepairId,
): Promise<void> => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }

  const customPanel =
    window.parent === window ? undefined : window.parent.customPanel;
  if (!customPanel) {
    return;
  }
  event.preventDefault();
  const pressed = event.currentTarget as HTMLElement;

  // Another press on the same repair waits along: one dialog, one flow. One
  // on another repair takes over: the newest press is the one that counts.
  if (
    pending?.repair.domain === repair.domain &&
    pending.repair.issue_id === repair.issue_id
  ) {
    await pending.done;
    return;
  }
  pending?.attempt.abort(NO_LONGER_WANTED);

  const attempt = new AbortController();
  const done = openRepair(customPanel, hass, repair, attempt);
  const mine = { repair, attempt, done };
  pending = mine;
  const opened = await done;
  if (pending === mine) {
    pending = undefined;
  }

  if (opened) {
    // A closed dialog gives the focus back to the iframe, not to what had
    // it in there.
    window.addEventListener(
      "focus",
      () => pressed.focus({ preventScroll: true }),
      { once: true },
    );
  }
};
