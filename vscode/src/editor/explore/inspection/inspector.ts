import { env, window, type QuickPickItem } from "vscode";
import { validLinkId } from "../../../connection/entity-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { domainName } from "../../home/domain-names.ts";
import { targetCard, type HoverCard } from "../../hover/hover-card.ts";
import { attributes, attributeTemplate, display } from "./attributes.ts";
import { recentStates, historyHours } from "./history.ts";
import type { Leaf } from "../tree/inventory.ts";

type Action =
  | "graph"
  | "xray"
  | "openEntity"
  | "openDevice"
  | "copy"
  | "watch"
  | "references"
  | "runs"
  | "definition"
  | "localReferences"
  | "reveal";
type Choice = QuickPickItem & {
  action: Action | "attributes" | "history" | "copyState" | "copyTemplate";
};

function choices(
  remote: Remote,
  leaf: Leaf,
  pinned: boolean,
  card: HoverCard,
  local: boolean,
  canOpen: boolean,
): Choice[] {
  const integrations = leaf.integrations?.map(
    (id) => `${domainName(id, leaf.domainTitles)} (${id})`,
  );
  const location = [
    leaf.deviceName && "Device · " + leaf.deviceName,
    leaf.areaName && "Area · " + leaf.areaName,
    leaf.floorName && "Floor · " + leaf.floorName,
  ]
    .filter(Boolean)
    .join("   ·   ");
  const details = [
    integrations?.length &&
      (integrations.length === 1 ? "Integration · " : "Integrations · ") +
        integrations.join(", "),
    location || card.location,
    card.limits,
    ...(card.facts ?? []).map(({ label, value }) => label + " · " + value),
  ];
  const times = [
    card.changed && "Changed " + new Date(card.changed).toLocaleString(),
    card.updated && "Updated " + new Date(card.updated).toLocaleString(),
  ];
  const items: Choice[] = [
    {
      action: "copy",
      label: "$(copy) Copy entity ID",
      description: leaf.id,
      detail: display(details.filter(Boolean).join("   ·   "), 180),
    },
  ];
  if (leaf.entity && !leaf.disabled)
    items.push({
      action: "attributes",
      label: "$(list-tree) Inspect attributes…",
      description: "Search current values and copy templates",
      detail: times.filter(Boolean).join("   ·   "),
    });
  items.push({
    action: "history",
    label: "$(history) State history…",
    description: "Last " + historyHours + " hours",
  });
  if (canOpen || /^(automation|script)\./.test(leaf.id))
    items.push({
      action: "definition",
      label: "$(go-to-file) Open definition",
    });
  items.push(
    {
      action: "watch",
      label: pinned
        ? "$(pinned) Remove from watch list"
        : "$(pin) Add to watch list",
    },
    { action: "reveal", label: "$(list-tree) Reveal in entity tree" },
  );
  if (validLinkId("entity", leaf.id))
    items.push({
      action: "openEntity",
      label: "$(link-external) Find entity in Home Assistant",
      description: leaf.id,
    });
  if (validLinkId("device", leaf.device))
    items.push({
      action: "openDevice",
      label: "$(link-external) Open device in Home Assistant",
      description: leaf.deviceName && display(leaf.deviceName),
    });
  if (local)
    items.push({
      action: "localReferences",
      label: "$(references) Find references in folder…",
    });
  const { capabilities } = remote.client.result;
  if (capabilities.includes("xray.browse"))
    items.push(
      {
        action: "graph",
        label: "$(type-hierarchy) Open X-ray graph beside editor",
      },
      {
        action: "xray",
        label: "$(type-hierarchy) Explore dependencies with X-ray…",
      },
    );
  if (capabilities.includes("editor.search"))
    items.push({
      action: "references",
      label: "$(references) Find all references…",
    });
  if (capabilities.includes("entity.runs") && leaf.entity)
    items.push({ action: "runs", label: "$(debug-alt) Find recorded runs…" });
  if (leaf.entity && !leaf.disabled)
    items.push({ action: "copyState", label: "$(copy) Copy raw state" });
  items.push({
    action: "copyTemplate",
    label: "$(symbol-snippet) Copy state template",
  });
  return items;
}

export async function inspectAttributes(
  remote: Remote,
  id: string,
  current: () => boolean,
) {
  // Retrieve the raw state only on demand. Keep only the selected entity's
  // attribute names and short previews while the picker is open.
  const items = await remote.client
    .request("get_states")
    .then((states) => attributes(states, id));
  if (!current()) return;
  if (!items.length) {
    void window.showInformationMessage("No current attributes for " + id + ".");
    return;
  }
  const picked = await window.showQuickPick(items, {
    title: "Attributes · " + id,
    placeHolder: "Search by name or value, then choose what to copy",
    matchOnDescription: true,
  });
  if (!current()) return;
  if (!picked) return "back" as const;
  const template = attributeTemplate(id, picked.name);
  const choice = await window.showQuickPick(
    [
      {
        label: "$(copy) Copy attribute name",
        detail: picked.label,
        text: picked.name,
      },
      {
        label: "$(symbol-snippet) Copy template",
        detail: display(template, 180),
        text: template,
      },
    ],
    { title: id + " · " + picked.label },
  );
  if (!current()) return;
  if (!choice) return "back" as const;
  await env.clipboard.writeText(choice.text);
  window.setStatusBarMessage("$(check) Copied to clipboard", 2500);
}

async function inspectHistory(
  remote: Remote,
  id: string,
  current: () => boolean,
) {
  const result = await recentStates(remote.client, id).catch(() => undefined);
  if (!current()) return;
  if (!result) {
    void window.showInformationMessage(
      "Could not read state history from " +
        remote.name +
        ". Check the connection and the Home Assistant History integration.",
    );
    return;
  }
  const period = "Last " + historyHours + " hours";
  if (!result.items.length) {
    void window.showInformationMessage(
      `No recorded state changes for ${id} in the last ${historyHours} hours.`,
    );
    return;
  }
  const formatter = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  });
  const picked = await window.showQuickPick(
    result.items.map(({ state, timestamp }) => ({
      label: display(state) || "(empty)",
      description: formatter.format(timestamp),
      state,
    })),
    {
      title: [
        id,
        period,
        result.limited
          ? "Latest " + result.items.length + " changes"
          : "State changes",
      ].join(" · "),
      placeHolder:
        "Search by time or state and select to copy the recorded value",
      matchOnDescription: true,
    },
  );
  if (!current()) return;
  if (!picked) return "back" as const;
  await env.clipboard.writeText(picked.state);
  window.setStatusBarMessage("$(check) Copied recorded state", 2500);
}

export async function inspectEntity(
  remote: Remote,
  leaf: Leaf,
  current: () => boolean,
  pinned: boolean,
  local = false,
  canOpen = false,
): Promise<Action | undefined> {
  if (!current()) return;
  const card = targetCard("entity", leaf, leaf.entity);
  const items = choices(remote, leaf, pinned, card, local, canOpen);
  const title = [
    display(card.title, 64),
    display(card.value ?? "", 48),
    display(remote.name, 48),
  ].join(" · ");
  while (current()) {
    const choice = await window.showQuickPick(items, {
      title,
      placeHolder: "Choose an entity action",
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!choice || !current()) return;
    if (choice.action === "history" || choice.action === "attributes") {
      const inspect =
        choice.action === "history" ? inspectHistory : inspectAttributes;
      if ((await inspect(remote, leaf.id, current)) === "back") continue;
      return;
    }
    if (choice.action === "copyState" || choice.action === "copyTemplate") {
      const text =
        choice.action === "copyState"
          ? leaf.entity?.state
          : `{{ states('${leaf.id}') }}`;
      if (text !== undefined) {
        await env.clipboard.writeText(text);
        window.setStatusBarMessage("$(check) Copied to clipboard", 2500);
      }
      return;
    }
    return choice.action;
  }
}
