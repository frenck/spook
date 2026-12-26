import {
  type QuickInputButton,
  type QuickPickItem,
  ThemeIcon,
  window,
} from "vscode";

import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can, type Capability } from "../../protocol/capabilities.ts";
import { domainName } from "../home/domain-names.ts";
import { reading } from "../watch/reading.ts";
import { entitySearch, pickerLimit } from "./entity-search.ts";
import { display } from "./inspection/attributes.ts";
import { pickerFeed } from "./picker-feed.ts";
import type { Leaf } from "./tree/inventory.ts";

type Action = "definition" | "references" | "localReferences" | "openEntity";
export type Button = QuickInputButton & { action: Action };
type Item = Omit<QuickPickItem, "buttons"> & { leaf: Leaf; buttons?: Button[] };
export type Choice = { leaf: Leaf; action?: Action };
type Find = { remote: Remote; local: boolean };

export function shortcuts({ remote, local }: Find) {
  const has = (name: Capability) => can(remote, name);
  const button = (action: Action, icon: string, tooltip: string): Button => ({
    action,
    iconPath: new ThemeIcon(icon),
    tooltip,
  });
  const definition = button("definition", "go-to-file", t("Open definition"));
  const references = has("editor.search")
    ? button("references", "references", t("Find all references…"))
    : local
      ? button("localReferences", "references", t("Find references in folder…"))
      : undefined;
  const external = button(
    "openEntity",
    "link-external",
    t("Find entity in Home Assistant"),
  );
  return (leaf: Leaf) => {
    const buttons: Button[] = [];
    const domain = leaf.id.split(".")[0];
    if (
      leaf.source === "managed"
        ? (domain === "automation" || domain === "script") &&
          has(`${domain}.open`)
        : local &&
          leaf.source &&
          (leaf.source !== "helper" || leaf.entity?.editable === false)
    )
      buttons.push(definition);
    if (references) buttons.push(references);
    if (validLinkId("entity", leaf.id)) buttons.push(external);
    return buttons;
  };
}

export async function pickEntity(
  home: string,
  entities: Iterable<Leaf>,
  title: string,
  signal: AbortSignal,
  find?: Find,
) {
  if (signal.aborted) return;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  function refresh() {
    refreshTimer ??= setTimeout(() => {
      refreshTimer = undefined;
      if (searchTimer === undefined) paint(true);
    }, 100);
  }
  const feed = find && pickerFeed(find.remote, refresh);
  const search = entitySearch(entities, (leaf) =>
    reading(feed?.current(leaf) ?? leaf),
  );
  let query = search("");
  if (!query.follow.length) {
    void window.showInformationMessage(
      t("No entities available on {0}.", home),
    );
    return;
  }
  const picker = window.createQuickPick<Item>();
  const buttons = find && shortcuts(find);

  picker.placeholder = t(
    "Filter by entity ID, name, alias, location, label or state",
  );
  // A state change should never move the selection under the user's cursor.
  function paint(refresh = false) {
    const active = refresh && picker.activeItems[0]?.leaf.id;
    const items = query.results().map((row): Item => {
      const leaf = feed?.current(row) ?? row;
      const domain = domainName(leaf.id.split(".")[0], leaf.domainTitles);
      return {
        leaf,
        label: display(leaf.name),
        description: [reading(leaf), display(domain)].join(" · "),
        detail: [leaf.id, leaf.detail && display(leaf.detail)]
          .filter(Boolean)
          .join(" · "),
        buttons: buttons?.(leaf),
        alwaysShow: true,
      };
    });
    picker.title = [
      title,
      home,
      query.more && t("First {0}. Type more.", pickerLimit),
    ]
      .filter(Boolean)
      .join(" · ");
    picker.keepScrollPosition = refresh;
    picker.items = items;
    const selected = active && items.find((item) => item.leaf.id === active);
    if (active) picker.activeItems = selected ? [selected] : [];
  }
  function update(value: string) {
    query = search(value);
    feed?.follow(query.follow);
    paint();
  }
  function filter(value: string) {
    if (!find || query.catalogSize < 1000) return update(value);
    // Coalesce bursts before scanning live readings across a large home.
    // Invalidate the previous rows immediately, including their shortcuts.
    if (searchTimer === undefined) {
      picker.items = [];
      picker.busy = true;
    }
    clearTimeout(searchTimer);
    searchTimer = setTimeout(flush, 75);
  }
  function flush() {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    picker.busy = false;
    update(picker.value);
  }
  const cancel = () => picker.hide();
  try {
    return await new Promise<Choice | undefined>((resolve) => {
      signal.addEventListener("abort", cancel, { once: true });
      picker.onDidChangeValue(filter);
      picker.onDidAccept(() => {
        if (searchTimer !== undefined) {
          flush();
          // The user hasn't seen these results yet. Never guess a selection.
          if (picker.items.length === 1)
            resolve({ leaf: picker.items[0].leaf });
          return;
        }
        const item = picker.activeItems[0];
        if (item && picker.items.includes(item)) resolve({ leaf: item.leaf });
        // The workbench can deliver Enter before it acknowledges the new
        // active row. Only an exact, unique ID identifies the intended row.
        else if (
          find &&
          picker.items.length === 1 &&
          picker.items[0].leaf.id === picker.value.trim()
        )
          resolve({ leaf: picker.items[0].leaf });
      });
      if (find)
        picker.onDidTriggerItemButton(({ item, button }) => {
          const action = item.buttons?.find(
            (candidate) => candidate === button,
          )?.action;
          if (action && picker.items.includes(item))
            resolve({ leaf: item.leaf, action });
        });
      picker.onDidHide(() => resolve(undefined));
      feed?.follow(query.follow);
      paint();
      picker.show();
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    clearTimeout(searchTimer);
    clearTimeout(refreshTimer);
    feed?.dispose();
    picker.dispose();
  }
}
