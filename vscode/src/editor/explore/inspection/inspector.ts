import { env, type QuickPickItem, window } from "vscode";

import { validLinkId } from "../../../connection/entity-link.ts";
import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { locale, t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { domainName } from "../../home/domain-names.ts";
import { type HoverCard, targetCard } from "../../hover/hover-card.ts";
import { pickFrom, type Spot } from "../spot-picker.ts";
import type { Leaf } from "../tree/inventory.ts";
import { attributes, attributeTemplate, display } from "./attributes.ts";
import { historyHours, recentStates } from "./history.ts";

type Action =
  | "explain"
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

type InspectOptions = {
  current: () => boolean;
  // It is on the watch list.
  pinned: boolean;
  // A folder is open to look for references in.
  local?: boolean;
  // Its definition can be found in that folder.
  canOpen?: boolean;
  copilot?: boolean;
};

function choices(
  remote: Remote,
  leaf: Leaf,
  card: HoverCard,
  { pinned, local, canOpen, copilot }: InspectOptions,
): Choice[] {
  const integrations = leaf.integrations?.map(
    (id) => `${domainName(id, leaf.domainTitles)} (${id})`,
  );
  const location = [
    leaf.deviceName && t("Device") + " · " + leaf.deviceName,
    leaf.areaName && t("Area") + " · " + leaf.areaName,
    leaf.floorName && t("Floor") + " · " + leaf.floorName,
  ]
    .filter(Boolean)
    .join("   ·   ");
  const details = [
    integrations?.length &&
      (integrations.length === 1
        ? t("Integration") + " · "
        : t("Integrations") + " · ") + integrations.join(", "),
    location || card.location,
    card.limits,
    ...(card.facts ?? []).map(({ label, value }) => label + " · " + value),
  ];
  const times = [
    card.changed &&
      t("Changed {0}", new Date(card.changed).toLocaleString(locale)),
    card.updated &&
      t("Updated {0}", new Date(card.updated).toLocaleString(locale)),
  ];
  const items: Choice[] = [
    {
      action: "copy",
      label: "$(copy) " + t("Copy entity ID"),
      description: leaf.id,
      detail: display(details.filter(Boolean).join("   ·   "), 180),
    },
  ];
  if (leaf.entity && !leaf.disabled)
    items.push({
      action: "attributes",
      label: "$(list-tree) " + t("Inspect attributes…"),
      description: t("Search current values and copy templates"),
      detail: times.filter(Boolean).join("   ·   "),
    });
  items.push({
    action: "history",
    label: "$(history) " + t("State history…"),
    description: t("Last {0} hours", historyHours),
  });
  if (canOpen || /^(automation|script)\./.test(leaf.id))
    items.push({
      action: "definition",
      label: "$(go-to-file) " + t("Open definition"),
    });
  items.push(
    {
      action: "watch",
      label: pinned
        ? "$(eye-closed) " + t("Remove from watch list")
        : "$(eye) " + t("Add to watch list"),
    },
    { action: "reveal", label: "$(list-tree) " + t("Reveal in entity tree") },
  );
  if (validLinkId("entity", leaf.id))
    items.push({
      action: "openEntity",
      label: "$(link-external) " + t("Find entity in Home Assistant"),
      description: leaf.id,
    });
  if (validLinkId("device", leaf.device))
    items.push({
      action: "openDevice",
      label: "$(link-external) " + t("Open device in Home Assistant"),
      description: leaf.deviceName && display(leaf.deviceName),
    });
  if (local)
    items.push({
      action: "localReferences",
      label: "$(references) " + t("Find references in folder…"),
    });
  if (can(remote, "xray.browse"))
    items.push(
      {
        action: "graph",
        label: "$(type-hierarchy) " + t("Open X-ray graph beside editor"),
      },
      {
        action: "xray",
        label: "$(type-hierarchy) " + t("Explore dependencies with X-ray…"),
      },
    );
  if (can(remote, "editor.search"))
    items.push({
      action: "references",
      label: "$(references) " + t("Find all references…"),
    });
  if (can(remote, "entity.runs") && leaf.entity)
    items.push({
      action: "runs",
      label: "$(debug-alt) " + t("Find runs that used this entity…"),
    });
  if (leaf.entity && !leaf.disabled)
    items.push({
      action: "copyState",
      label: "$(copy) " + t("Copy raw state"),
    });
  items.push({
    action: "copyTemplate",
    label: "$(symbol-snippet) " + t("Copy state template"),
  });
  if (copilot)
    items.push({ action: "explain", label: "$(sparkle) " + t("Ask Copilot…") });
  return items;
}

async function copyText(text: string) {
  await env.clipboard.writeText(text);
  window.setStatusBarMessage("$(check) " + t("Copied to clipboard"), 2500);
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
    void window.showInformationMessage(t("No current attributes for {0}.", id));
    return;
  }
  let spot: Spot | undefined;
  while (true) {
    const picked = await pickFrom(
      items,
      {
        title: t("Attributes") + " · " + id,
        placeholder: t("Search by name or value, then choose what to copy"),
        matchOnDescription: true,
      },
      ({ name }) => name,
      spot,
    );
    if (!current()) return;
    if (!picked) return "back" as const;
    spot = picked.spot;
    const { label, name } = picked.item;
    const template = attributeTemplate(id, name);
    const choice = await window.showQuickPick(
      [
        {
          label: "$(copy) " + t("Copy attribute name"),
          detail: label,
          text: name,
        },
        {
          label: "$(symbol-snippet) " + t("Copy template"),
          detail: display(template, 180),
          text: template,
        },
      ],
      { title: id + " · " + label },
    );
    if (!current()) return;
    if (!choice) continue;
    return copyText(choice.text);
  }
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
      t(
        "Could not read state history from {0}. Check the connection and the Home Assistant History integration.",
        homeName(remote),
      ),
    );
    return;
  }
  const period = t("Last {0} hours", historyHours);
  if (!result.items.length) {
    void window.showInformationMessage(
      t(
        "No recorded state changes for {0} in the last {1} hours.",
        id,
        historyHours,
      ),
    );
    return;
  }
  const formatter = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "medium",
  });
  const picked = await window.showQuickPick(
    result.items.map(({ state, timestamp }) => ({
      label: display(state) || t("(empty)"),
      description: formatter.format(timestamp),
      state,
    })),
    {
      title: [
        id,
        period,
        result.limited
          ? t("Latest {0} changes", result.items.length)
          : t("State changes"),
      ].join(" · "),
      placeHolder: t(
        "Search by time or state and select to copy the recorded value",
      ),
      matchOnDescription: true,
    },
  );
  if (!current()) return;
  if (!picked) return "back" as const;
  await env.clipboard.writeText(picked.state);
  window.setStatusBarMessage("$(check) " + t("Copied recorded state"), 2500);
}

export async function inspectEntity(
  remote: Remote,
  leaf: Leaf,
  options: InspectOptions,
): Promise<Action | undefined> {
  const { current } = options;
  if (!current()) return;
  const card = targetCard("entity", leaf, leaf.entity);
  const items = choices(remote, leaf, card, options);
  const title = [
    display(card.title, 64),
    display(card.value ?? "", 48),
    homeName(remote, 48),
  ].join(" · ");
  let spot: Spot | undefined;
  while (current()) {
    const picked = await pickFrom(
      items,
      {
        title,
        placeholder: t("Choose an entity action"),
        matchOnDescription: true,
        matchOnDetail: true,
      },
      ({ action }) => action,
      spot,
    );
    if (!picked || !current()) return;
    const { item: choice } = picked;
    spot = picked.spot;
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
      if (text !== undefined) await copyText(text);
      return;
    }
    return choice.action;
  }
}
