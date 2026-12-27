import { window, workspace } from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { compareText, t } from "../../../i18n.ts";
import { errorCode } from "../../../protocol/values.ts";
import type { HomeData } from "../../home/home-data.ts";
import { chooseDocumentIcon } from "../../icons/icon-picker.ts";
import { display } from "../inspection/attributes.ts";
import type { Registry } from "./catalog-loader.ts";
import type { EntityTree } from "./entity-tree.ts";
import type { Branch, Leaf } from "./inventory.ts";

type Tree = Pick<EntityTree, "location" | "homeData" | "reload">;
type Item = Branch | Leaf;

// What a question needs, as long as `valid` says that it is still about the
// same home.
type Organizer = {
  data: HomeData;
  registry: NonNullable<Registry>;
  valid: () => boolean;
  save: (change: Change) => Promise<void>;
};
type Change = {
  type: string;
  fields: Record<string, unknown>;
  question: string;
  detail: string;
  choice: string;
};

export async function organizeHome(
  tree: Tree,
  current: () => Remote | undefined,
  action: "area" | "floor" | "move" | "rename",
  {
    source,
    destination,
    cancelled = () => false,
  }: {
    source?: unknown;
    destination?: unknown;
    cancelled?: () => boolean;
  } = {},
) {
  const remote = current();
  const data = tree.homeData();
  const from = tree.location(source, action === "rename");
  const to = tree.location(destination);
  if (
    !remote ||
    !data ||
    (source !== undefined && !from) ||
    (destination !== undefined && !to)
  )
    return;

  // The tree may reload while a prompt is open, which replaces its rows. That
  // says nothing about the item. Changes to it show up in the registry.
  const valid = () =>
    workspace.isTrusted &&
    current() === remote &&
    tree.homeData() === data &&
    !cancelled();
  if (!valid()) return;
  const registry = await data.targets();
  if (!valid()) return;
  if (!registry) {
    void window.showInformationMessage(
      t("Refresh Devices and Entities to load the home registry."),
    );
    return;
  }

  async function save({ type, fields, question, detail, choice }: Change) {
    if (!valid() || !remote || !data) return;
    const answer = await window.showWarningMessage(
      question,
      { modal: true, detail: homeName(remote) + "\n\n" + detail },
      choice,
    );
    if (!answer || !valid()) return;

    if ((await data.targets()) !== registry || !valid()) {
      if (current() === remote)
        void window.showInformationMessage(
          t("The home changed. Refresh Devices and Entities and try again."),
        );
      return;
    }

    try {
      await remote.client.request(type, fields);
    } catch (error) {
      if (current() === remote)
        void window.showErrorMessage(
          errorCode(error) === "unauthorized"
            ? t("An administrator account is required to organize this home.")
            : t(
                "Could not confirm the change. Check your permissions and refresh Devices and Entities before trying again.",
              ),
        );
      return;
    }

    if (current() === remote && workspace.isTrusted) {
      await tree.reload();
      window.setStatusBarMessage(
        "$(check) " + t("Updated Devices and Entities"),
        3000,
      );
    }
  }

  const organizer: Organizer = { data, registry, valid, save };
  switch (action) {
    case "rename":
      return rename(organizer, from);
    case "move":
      return move(organizer, from, to);
    default:
      return create(organizer, action, from);
  }
}

function choices(registry: Organizer["registry"], kind: "area" | "floor") {
  return registry
    .list(kind)
    .map(({ id, name }) => ({
      id,
      label: display(name ?? id),
      description: id,
    }))
    .sort((a, b) => compareText(a.label, b.label));
}

function nameProblem(value: string) {
  return value.trim() && !/\p{Cc}/u.test(value)
    ? undefined
    : t("Enter a name.");
}

async function rename({ registry, valid, save }: Organizer, from?: Item) {
  if (!from || from.kind === "group" || from.kind === "domain") return;
  const { kind, id } = from;
  if (!registry.lookup(kind, id)) {
    void window.showInformationMessage(
      t("Only items registered in Home Assistant can be renamed."),
    );
    return;
  }

  const nouns = {
    label: t("Label"),
    area: t("Area"),
    floor: t("Floor"),
    device: t("Device"),
    entity: t("Entity"),
  };
  const answer = await window.showInputBox({
    title: t("Rename {0}", nouns[kind]),
    prompt: t("New display name"),
    value: from.name,
    ignoreFocusOut: true,
    validateInput: nameProblem,
  });
  const name = answer?.trim();
  if (!name || name === from.name || !valid()) return;

  return save({
    type: "config/" + kind + "_registry/update",
    fields: {
      [kind + "_id"]: id,
      [kind === "device" ? "name_by_user" : "name"]: name,
    },
    question: t("Rename “{0}” to “{1}”?", display(from.name), display(name)),
    detail: t("The {0} ID stays {1}.", t(kind), id),
    choice: t("Rename"),
  });
}

async function move(
  { registry, valid, save }: Organizer,
  from?: Item,
  to?: Item,
) {
  if (from?.kind !== "device" && from?.kind !== "entity") return;
  const { kind, id } = from;
  if (!registry.lookup(kind, id)) {
    void window.showInformationMessage(
      t("Only registered entities and devices can be moved."),
    );
    return;
  }

  const inherit = kind === "entity" && !!registry.membership(kind, id)?.device;
  const clear = {
    id: null,
    label: inherit ? t("Use device area") : t("Not in an area"),
  };
  let area: { id: string | null; label: string } | undefined;
  if (!to) {
    area = await window.showQuickPick([...choices(registry, "area"), clear], {
      ignoreFocusOut: true,
      title: t("Move {0} to Area", display(from.name)),
    });
  } else if (to.kind === "area" && registry.lookup("area", to.id)) {
    area = { id: to.id, label: display(to.name) };
  } else if (to.kind === "group" && to.id === "unassigned" && !inherit) {
    area = clear;
  } else {
    void window.showInformationMessage(
      t("Drop on an area, or choose Move to Area… to clear an assignment."),
    );
    return;
  }
  if (!area || !valid()) return;

  return save({
    type: "config/" + kind + "_registry/update",
    fields: { [kind + "_id"]: id, area_id: area.id },
    question: area.id
      ? t("Move {0} to {1}?", display(from.name), area.label)
      : t("Clear the area assignment for {0}?", display(from.name)),
    detail: id + "\n" + moveEffect(kind, inherit && area.id === null),
    choice: t("Move"),
  });
}

function moveEffect(kind: "device" | "entity", followsDevice: boolean) {
  if (kind === "device")
    return t(
      "Entities using the device area move with it. Individual area overrides stay in place.",
    );
  return followsDevice
    ? t("This entity will follow its device’s area.")
    : t("Only this entity changes.");
}

async function create(
  { data, registry, valid, save }: Organizer,
  kind: "area" | "floor",
  from?: Item,
) {
  if (from && from.kind !== "floor") return;
  const title = kind === "area" ? t("New Area") : t("New Floor");
  const answer = await window.showInputBox({
    title,
    ignoreFocusOut: true,
    prompt: t("Name"),
    validateInput: nameProblem,
  });
  const name = answer?.trim();
  if (!name || !valid()) return;

  const fields: Record<string, unknown> = { name };
  const details: string[] = [];
  if (kind === "floor") {
    const level = await askLevel(title);
    if (level === undefined || !valid()) return;
    if (level.trim()) {
      fields.level = Number(level);
      details.push(t("Level {0}", String(fields.level)));
    }
  } else {
    const floor = await askFloor(choices(registry, "floor"), from);
    if (!floor || !valid()) return;
    if (floor.id) fields.floor_id = floor.id;
    details.push(floor.label);
  }

  if (data.iconCatalog) {
    const option = await window.showQuickPick(
      [
        { label: t("Use default icon"), choose: false },
        { label: t("Choose icon…"), choose: true },
      ],
      { title, ignoreFocusOut: true },
    );
    if (!option || !valid()) return;
    if (option.choose) {
      const icon = await chooseDocumentIcon(
        data,
        title + " · " + display(name),
        undefined,
        valid,
      );
      if (!icon || !valid()) return;
      fields.icon = icon;
      details.push(icon);
    }
  }

  return save({
    type: "config/" + kind + "_registry/create",
    fields,
    question: t("Create {0} “{1}”?", t(kind), display(name)),
    detail: details.join(" · "),
    choice: t("Create"),
  });
}

function askLevel(title: string) {
  return window.showInputBox({
    title,
    ignoreFocusOut: true,
    prompt: t(
      "Floor level (optional). Use 0 for ground level or a negative number for a basement.",
    ),
    validateInput: (value) =>
      !value.trim() ||
      (/^-?\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)))
        ? undefined
        : t("Enter a whole number."),
  });
}

async function askFloor(floors: ReturnType<typeof choices>, from?: Item) {
  if (from) return floors.find(({ id }) => id === from.id);
  const none = { label: t("No floor"), id: "" };
  if (!floors.length) return none;
  return window.showQuickPick([...floors, none], {
    title: t("Choose a Floor"),
    ignoreFocusOut: true,
  });
}
