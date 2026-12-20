import { validLinkId } from "../../connection/entity-link.ts";
import {
  window,
  ThemeIcon,
  type QuickInputButton,
  type QuickPickItem,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { domainName } from "../home/domain-names.ts";
import { reading } from "../watch/reading.ts";
import {
  type Button,
  type Choice,
  pickEntity,
  shortcuts,
} from "./entity-picker.ts";
import { homeMatches, type HomeMatch, members } from "./home-matches.ts";
import { display } from "./inspection/attributes.ts";
import { pickerFeed } from "./picker-feed.ts";
import type { Leaf } from "./tree/inventory.ts";

type DeviceChoice = { action: "openDevice"; device: string };
type DeviceButton = QuickInputButton & { action: "openDevice" };
type Item = Omit<QuickPickItem, "buttons"> & {
  match: HomeMatch;
  leaf?: Leaf;
  buttons?: (Button | DeviceButton)[];
};
const kinds = {
  area: "Area",
  floor: "Floor",
  label: "Label",
  device: "Device",
};

export async function searchHome(
  remote: Remote,
  entities: ReadonlyMap<string, Leaf>,
  local: boolean,
  signal: AbortSignal,
): Promise<Choice | DeviceChoice | undefined> {
  if (
    signal.aborted ||
    !remote.client.result.capabilities.includes("editor.find")
  )
    return;
  const picker = window.createQuickPick<Item>();
  const find = { remote, local };
  const buttons = shortcuts(find);
  const openDevice: DeviceButton = {
    action: "openDevice",
    iconPath: new ThemeIcon("link-external"),
    tooltip: "Open device in Home Assistant",
  };
  picker.title = "Search Home Assistant · " + display(remote.name);
  picker.placeholder =
    "Enter a phrase to send to this home, such as hallway lamp";
  let results: HomeMatch[] | undefined;
  const feed = pickerFeed(remote, () => paint(true));
  function paint(refresh = false) {
    if (!results || signal.aborted) return;
    const active = refresh && picker.activeItems[0]?.match;
    const items: Item[] = results.map((match) => {
      const leaf = match.kind === "entity" && entities.get(match.id);
      const current = leaf ? feed.current(leaf) : undefined;
      const kind =
        match.kind === "entity"
          ? domainName(match.id.split(".")[0], current?.domainTitles)
          : kinds[match.kind];
      return {
        match,
        leaf: current,
        label: display(current?.name ?? match.name),
        description: [
          display(kind),
          current && reading(current),
          match.partial && "Partial match",
        ]
          .filter(Boolean)
          .join(" · "),
        detail: [display(match.id), current?.detail && display(current.detail)]
          .filter(Boolean)
          .join(" · "),
        buttons: current
          ? buttons(current)
          : match.kind === "device" && validLinkId("device", match.id)
            ? [openDevice]
            : undefined,
      };
    });
    picker.keepScrollPosition = refresh;
    picker.items = items;
    if (active)
      picker.activeItems = items.filter((item) => item.match === active);
  }

  const cancel = () => picker.hide();
  let selected: Choice | DeviceChoice | HomeMatch | undefined;
  try {
    selected = await new Promise<Choice | DeviceChoice | HomeMatch | undefined>(
      (resolve, reject) => {
        let closed = false;
        signal.addEventListener("abort", cancel, { once: true });
        picker.onDidHide(() => {
          closed = true;
          resolve(undefined);
        });
        picker.onDidTriggerItemButton(({ item, button }) => {
          if (
            closed ||
            signal.aborted ||
            picker.busy ||
            !picker.items.includes(item)
          )
            return;
          const action = item.buttons?.find(
            (candidate) => candidate === button,
          )?.action;
          if (action === "openDevice") {
            if (
              item.match.kind === "device" &&
              validLinkId("device", item.match.id)
            )
              resolve({ action, device: item.match.id });
            return;
          }
          if (action && item.leaf) resolve({ leaf: item.leaf, action });
        });
        picker.onDidAccept(async () => {
          if (closed || picker.busy || signal.aborted) return;
          if (results) {
            const item = picker.activeItems[0];
            if (item && picker.items.includes(item))
              resolve(item.leaf ? { leaf: item.leaf } : item.match);
            return;
          }
          const query = picker.value.trim();
          if (!query || Array.from(query).length > 120) {
            picker.title =
              "Enter 1 to 120 characters · " + display(remote.name);
            return;
          }
          picker.busy = true;
          picker.enabled = false;
          try {
            const response = await remote.client.request("spook/editor/find", {
              query,
            });
            if (closed || signal.aborted) return;
            const found = homeMatches(response);
            if (!found) throw new Error();
            const matches = found.matches.filter(
              (m) => m.kind !== "entity" || entities.has(m.id),
            );
            if (!matches.length) {
              picker.title = "No matches · Try another phrase";
              return;
            }
            results = matches;
            picker.value = "";
            picker.title =
              display(query) +
              " · " +
              (found.more ? "First 100 results" : display(remote.name));
            picker.placeholder =
              "Filter results or select a group to browse its entities";
            picker.matchOnDescription = picker.matchOnDetail = true;

            feed.follow(
              matches.flatMap((m) =>
                m.kind === "entity" ? entities.get(m.id)! : [],
              ),
            );
            paint();
          } catch {
            if (!closed && !signal.aborted)
              reject(
                new Error(
                  "Could not search Home Assistant. Try Find Entity for local results.",
                ),
              );
          } finally {
            if (!closed && !signal.aborted) {
              picker.enabled = true;
              picker.busy = false;
            }
          }
        });
        picker.show();
      },
    );
  } finally {
    signal.removeEventListener("abort", cancel);
    feed.dispose();
    picker.dispose();
  }
  if (!selected || signal.aborted) return;
  if ("leaf" in selected || "device" in selected) return selected;
  const group = members(selected, entities.values());
  const name = display(selected.name);
  if (group.length) return pickEntity(remote.name, group, name, signal, find);
  const message = `No visible entities for “${name}” on ${display(remote.name)}.`;
  if (selected.kind !== "device" || !validLinkId("device", selected.id)) {
    void window.showInformationMessage(message);
    return;
  }
  const open = "Open Device in Home Assistant";
  const choice = await window.showInformationMessage(
    message,
    { modal: true },
    open,
  );
  if (choice === open && !signal.aborted)
    return { action: "openDevice", device: selected.id };
}
