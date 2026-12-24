/**
 * Open in VS Code, as a line in the menus of Home Assistant: the ⋮ of an
 * automation, a script or a scene, on its page and in the list, and the one
 * of a dashboard somebody edits.
 *
 * Home Assistant offers no hook for that. Its menus announce themselves with
 * `wa-show`, right before they open, and that is when the line goes in. By
 * then everything has to be known already: a line that comes later would move
 * the others from under somebody's pointer. So `follow` asks ahead, once the
 * page is there. Not known in time? Then that menu goes without, and the next
 * one has it.
 *
 * Every menu is recognized by what is in it. Anything not as expected, and
 * there is no line, without a word in the console: the page is not ours.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import { codeEditorOn, subscribeSpookUserData } from "@spook/shared/user-data";
import {
  fetchSpookSavedDocuments,
  SAVED_DOCUMENTS_LIMIT,
  type SpookSavedDocument,
  type SpookSavedDocuments,
} from "@spook/shared/websocket/editor-saved-documents";
import {
  askWhereToOpen,
  savedDashboard,
  VSCODE_ICON,
  VSCODE_STRINGS,
} from "./dialog";

type Kind = "automation" | "script" | "scene";
type Documents = SpookSavedDocuments["documents"];

/** What this file reads of a page of Home Assistant. */
interface Page extends HTMLElement {
  automationId?: string | null;
  scriptId?: string | null;
  sceneId?: string | null;
  lovelace?: {
    editMode?: boolean;
    mode?: string;
    urlPath?: string | null;
    rawConfig?: unknown;
  };
}

/** What this file reads of a menu. */
interface Menu extends HTMLElement {
  // The ⋮ it opened from, in a list with one menu for all its rows. It
  // carries what its row is about, under the name of the kind.
  anchorElement?: Partial<Record<Kind, { entity_id?: string }>>;
}

/** Where the line goes in a menu, and what it opens. */
interface Place {
  before: Node | null;
  document: SpookSavedDocument;
  /** The string that says what comes along. */
  text: "saved" | "tooltip";
}

/** What Spook said it can open of a kind, and what it was asked about. */
interface Answer {
  /** The registry, or the configuration of a dashboard: new with a change. */
  version: unknown;
  path: string;
  documents?: Documents;
  failed?: boolean;
}

const DASHBOARD = "hui-root";

// The line of Home Assistant this one goes below, by its value. On a list
// there is none like it, and it goes last in the first group.
const EDIT_IN_YAML = [
  "toggle_yaml_mode",
  "toggle-yaml",
  "ui.panel.lovelace.editor.menu.raw_editor",
];

const answers: Partial<Record<Kind | "dashboard", Answer>> = {};

// Whether the user has Spook in the code editor, which this goes with.
// Unknown until Home Assistant answers, and there is no line before that.
let switchedOn: boolean | undefined;
let translate: LocalizeFunc | undefined;
let translating = false;
let following = false;
let lastPage: Page | undefined;

let shown: { line: HTMLElement; place: Place } | undefined;
let openDialog: HTMLDialogElement | undefined;

const getHass = () =>
  document.querySelector<HTMLElement & { hass?: HomeAssistant }>(
    "home-assistant",
  )?.hass;

const kindOf = (page: Page): Kind | undefined =>
  /^ha-(automation|script|scene)-(editor|picker|dashboard)$/.exec(
    page.localName,
  )?.[1] as Kind | undefined;

const hostOf = (element: Element): Element | undefined => {
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
};

/** Called after every update of such a page: cheap when nothing changed. */
export function follow(page: HTMLElement): void {
  try {
    lastPage = page;
    start();
    prepare();
  } catch {
    // Something of Home Assistant's was not what Spook expected: its menus
    // stay as they are.
  }
}

/** Listens for menus, and follows the switch of the user, once a page. */
function start(): void {
  const hass = getHass();
  if (following || !hass) {
    return;
  }
  following = true;

  // On the way down. The menus in the rows of a list keep `wa-show` to
  // themselves, and what somebody selects has to be ours before Home
  // Assistant looks at it.
  window.addEventListener("wa-show", onShow, true);
  window.addEventListener("wa-select", onSelect, true);

  subscribeSpookUserData(hass, (data) => flip(codeEditorOn(data))).catch(() => {
    // A Home Assistant without the store, or a connection that went: on is
    // the default.
    flip(true);
  });
}

function flip(on: boolean): void {
  switchedOn = on;
  if (on) {
    prepare();
    return;
  }

  // Also from the menu that is open right now.
  shown?.line.remove();
  shown = undefined;
  openDialog?.close();
}

/** Gets what the next menu needs. With `again`, also what failed before. */
function prepare(again = false): void {
  const hass = getHass();
  if (!hass || !lastPage || switchedOn === false) {
    return;
  }

  const kind = kindOf(lastPage);
  if (kind) {
    // A new one, a renamed one and a removed one all change the registry.
    const { entities } = hass;
    const ids = () =>
      Object.keys(entities).filter((id) => id.startsWith(`${kind}.`));
    void askFor(kind, ids, entities, hass, again);
  }

  // Home Assistant says "storage" of a dashboard nobody ever saved too.
  const { lovelace } = lastPage;
  const dashboard = lovelace?.editMode && savedDashboard(lovelace);
  if (dashboard) {
    const { rawConfig } = lovelace;
    void askFor("dashboard", () => [dashboard.key], rawConfig, hass, again);
  }

  if (switchedOn && !translate && !translating) {
    translating = true;
    hass
      .loadBackendTranslation("config_panel", "spook")
      .then((localize) => {
        translate = localize;
      })
      .catch(() => {
        // No line without a name. The next update of the page tries again.
      })
      .finally(() => {
        translating = false;
      });
  }
}

/** Asks Spook which of these VS Code can open, when that can be new. */
async function askFor(
  kind: Kind | "dashboard",
  idsOf: () => string[],
  version: unknown,
  hass: HomeAssistant,
  again: boolean,
): Promise<void> {
  // Also on another page: something may have been saved on the last one.
  const path = location.pathname;
  const last = answers[kind];
  if (
    last &&
    last.version === version &&
    last.path === path &&
    !(again && last.failed)
  ) {
    return;
  }

  // The answer from before holds until there is a new one.
  const answer: Answer = { version, path, documents: last?.documents };
  answers[kind] = answer;

  const ids = idsOf();
  const parts: string[][] = [];
  for (let from = 0; from < ids.length; from += SAVED_DOCUMENTS_LIMIT) {
    parts.push(ids.slice(from, from + SAVED_DOCUMENTS_LIMIT));
  }

  try {
    const found = await Promise.all(
      parts.map((part) => fetchSpookSavedDocuments(hass, part)),
    );
    answer.documents = Object.assign(
      {},
      ...found.map(({ documents }) => documents),
    );
    // A first save is still on its way when the page shows it.
    answer.failed = kind === "dashboard" && !answer.documents![ids[0]];
  } catch {
    // Spook reloads, or the connection went. The next menu asks again.
    answer.documents = undefined;
    answer.failed = true;
  }
}

/** The line in this menu that ours goes below, or the end of a group. */
function placeIn(menu: Menu, path: EventTarget[]): Place | undefined {
  const page = path.find(
    (element): element is Page =>
      element instanceof HTMLElement &&
      (element.localName === DASHBOARD || kindOf(element) !== undefined),
  );
  if (!page) {
    return;
  }

  const lines = [...menu.children] as (Element & { value?: unknown })[];
  const host = hostOf(menu);
  const editInYaml =
    host === page &&
    lines.find((line) => EDIT_IN_YAML.includes(line.value as string));

  if (page.localName === DASHBOARD) {
    const saved = page.lovelace?.editMode && savedDashboard(page.lovelace);
    const document = saved && answers.dashboard?.documents?.[saved.key];
    return editInYaml && document
      ? { before: editInYaml.nextSibling, document, text: "tooltip" }
      : undefined;
  }

  const kind = kindOf(page)!;
  const documents = answers[kind]?.documents ?? {};
  if (editInYaml) {
    // The page has the key as the address says it.
    const key = page[`${kind}Id`];
    const document = Object.values(documents).find(
      (saved) => saved.key === key || encodeURIComponent(saved.key) === key,
    );
    return document
      ? { before: editInYaml.nextSibling, document, text: "tooltip" }
      : undefined;
  }

  // A list. One menu for all rows, or one in every row.
  const entityId =
    host === page && menu.id === "overflow-menu"
      ? menu.anchorElement?.[kind]?.entity_id
      : host?.localName === "ha-icon-overflow-menu"
        ? host.closest<HTMLElement & { rowId?: string }>(".mdc-data-table__row")
            ?.rowId
        : undefined;
  const before = lines.find((line) => line.localName === "wa-divider");
  const document = entityId ? documents[entityId] : undefined;
  return before && document ? { before, document, text: "saved" } : undefined;
}

function onShow(event: Event): void {
  const path = event.composedPath();
  const menu = path[0];
  if (!(menu instanceof HTMLElement) || menu.localName !== "ha-dropdown") {
    return;
  }

  try {
    // One line for the whole page, put in again for every menu that opens. A
    // row of a list can be about something else than it was before.
    shown?.line.remove();
    shown = undefined;
    prepare(true);
    if (!switchedOn || !translate) {
      return;
    }

    const place = placeIn(menu, path);
    if (!place) {
      return;
    }

    const icon = document.createElement("ha-svg-icon") as HTMLElement & {
      path?: string;
    };
    icon.slot = "icon";
    icon.path = VSCODE_ICON;
    const line = document.createElement("ha-dropdown-item");
    line.dataset.spook = "open-in-vscode";
    line.append(icon, translate(VSCODE_STRINGS + "label"));
    menu.insertBefore(line, place.before);
    shown = { line, place };
  } catch {
    // Not a menu Spook knows.
  }
}

function onSelect(event: Event): void {
  const { item } = (event as CustomEvent<{ item?: unknown }>).detail ?? {};
  if (!shown || item !== shown.line) {
    return;
  }

  // Not a line of Home Assistant's, so nothing for its page. The menu closes
  // by itself, and hands the focus back to its button. After that, so the
  // dialog returns it there too.
  event.stopPropagation();
  const { place } = shown;
  const path = location.pathname;
  setTimeout(() => open(place, path));
}

function open({ document: saved, text }: Place, path: string): void {
  const hass = getHass();
  const current = () => switchedOn === true && location.pathname === path;
  if (!hass || !translate || openDialog || !current()) {
    return;
  }

  void askWhereToOpen({
    hass,
    target: saved,
    translate,
    text: translate(VSCODE_STRINGS + text),
    current,
    onChange: (dialog) => {
      openDialog = dialog;
    },
  });
}
