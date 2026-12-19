import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import { domainName } from "../home/domain-names.ts";
import { entitySearch } from "./entity-search.ts";
import { pickerFeed } from "./picker-feed.ts";
import {
  window,
  ThemeIcon,
  type QuickInputButton,
  type QuickPickItem,
} from "vscode";
import { display } from "./inspection/attributes.ts";
import type { Leaf } from "./tree/inventory.ts";

export function reading(leaf: Leaf) {
  if (leaf.disabled) return "Disabled";
  const state = leaf.entity;
  if (!state) return "No current state";
  if (state.state === "unavailable" || state.state === "unknown")
    return state.state;
  return display(
    [state.state || "(empty)", state.unit].filter(Boolean).join(" "),
    60,
  );
}

type Action = "definition" | "references" | "localReferences" | "openEntity";
type Button = QuickInputButton & { action: Action };
type Item = Omit<QuickPickItem, "buttons"> & { leaf: Leaf; buttons?: Button[] };
type Choice = { leaf: Leaf; action?: Action };
type Find = { remote: Remote; local: boolean };

function shortcuts({ remote, local }: Find) {
  const has = (name: string) =>
    remote.client.result.capabilities.includes(name);
  const button = (action: Action, icon: string, tooltip: string): Button => ({
    action,
    iconPath: new ThemeIcon(icon),
    tooltip,
  });
  const definition = button("definition", "go-to-file", "Open definition");
  const references = has("editor.search")
    ? button("references", "references", "Find all references")
    : local
      ? button("localReferences", "references", "Find references in folder")
      : undefined;
  const external = button(
    "openEntity",
    "link-external",
    "Find entity in Home Assistant",
  );
  return (leaf: Leaf) => {
    const buttons: Button[] = [];
    const domain = leaf.id.split(".")[0];
    if (
      leaf.source === "managed"
        ? (domain === "automation" || domain === "script") &&
          has(domain + ".open")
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
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  function refresh() {
    refreshTimer ??= setTimeout(() => {
      refreshTimer = undefined;
      paint(true);
    }, 100);
  }
  const feed = find && pickerFeed(find.remote, refresh);
  const search = entitySearch(entities, (leaf) =>
    reading(feed?.current(leaf) ?? leaf),
  );
  let rows = search("");
  if (!rows.length) {
    void window.showInformationMessage(
      "No entities available on " + home + ".",
    );
    return;
  }
  const picker = window.createQuickPick<Item>();
  const buttons = find && shortcuts(find);

  picker.title = title + " · " + home;
  picker.placeholder =
    "Filter by entity ID, name, alias, location, label or state";
  // A state change should never move the selection under the user's cursor.
  function paint(refresh = false) {
    const active = refresh && picker.activeItems[0]?.leaf.id;
    const items = rows.map((row): Item => {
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
    picker.keepScrollPosition = refresh;
    picker.items = items;
    const selected = active && items.find((item) => item.leaf.id === active);
    if (selected) picker.activeItems = [selected];
  }
  function update(query: string) {
    rows = search(query);
    feed?.follow(rows);
    paint();
  }
  const cancel = () => picker.hide();
  try {
    return await new Promise<Choice | undefined>((resolve) => {
      signal.addEventListener("abort", cancel, { once: true });
      picker.onDidChangeValue(update);
      picker.onDidAccept(() => {
        const item = picker.activeItems[0];
        if (item) resolve({ leaf: item.leaf });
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
      feed?.follow(rows);
      paint();
      picker.show();
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    clearTimeout(refreshTimer);
    feed?.dispose();
    picker.dispose();
  }
}
