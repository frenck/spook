import { compareText, t } from "../../../i18n.ts";
import { window, workspace } from "vscode";
import type { Remote } from "../../../connection/session.ts";
import { confirmationAddress } from "../../../connection/home.ts";
import { mapping } from "../../../protocol/values.ts";
import { chooseDocumentIcon } from "../../icons/icon-picker.ts";
import { display } from "../inspection/attributes.ts";
import type { entityTree } from "./entity-tree.ts";

type Tree = Pick<
  ReturnType<typeof entityTree>,
  "location" | "homeData" | "reload"
>;

export async function organizeHome(
  tree: Tree,
  current: () => Remote | undefined,
  action: "area" | "floor" | "move" | "rename",
  source?: unknown,
  destination?: unknown,
  cancelled = () => false,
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
  async function save(
    type: string,
    fields: Record<string, unknown>,
    message: string,
    detail: string,
    choice: string,
  ) {
    if (!valid() || !remote || !data) return;
    if (
      !(await window.showWarningMessage(
        message,
        {
          modal: true,
          detail:
            display(remote.name) +
            " · " +
            confirmationAddress(remote.home) +
            "\n\n" +
            detail,
        },
        choice,
      )) ||
      !valid()
    )
      return;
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
          mapping(error) && error.code === "unauthorized"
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
  function choices(kind: "area" | "floor") {
    return registry!
      .list(kind)
      .map(({ id, name }) => ({
        id,
        label: display(name ?? id),
        description: id,
      }))
      .sort((a, b) => compareText(a.label, b.label));
  }
  if (action === "rename") {
    if (!from || from.kind === "group" || from.kind === "domain") return;
    const { kind, id } = from;
    if (!registry.lookup(kind, id)) {
      void window.showInformationMessage(
        t("Only items registered in Home Assistant can be renamed."),
      );
      return;
    }
    const name = (
      await window.showInputBox({
        title: t(
          "Rename {0}",
          {
            label: t("Label"),
            area: t("Area"),
            floor: t("Floor"),
            device: t("Device"),
            entity: t("Entity"),
          }[kind],
        ),
        prompt: t("New display name"),
        value: from.name,
        ignoreFocusOut: true,
        validateInput: (value) =>
          value.trim() && !/\p{Cc}/u.test(value)
            ? undefined
            : t("Enter a name."),
      })
    )?.trim();
    if (!name || name === from.name || !valid()) return;
    return save(
      "config/" + kind + "_registry/update",
      {
        [kind + "_id"]: id,
        [kind === "device" ? "name_by_user" : "name"]: name,
      },
      t("Rename “{0}” to “{1}”?", display(from.name), display(name)),
      t("The {0} ID stays {1}.", t(kind), id),
      t("Rename"),
    );
  }
  if (action === "move") {
    if (from?.kind !== "device" && from?.kind !== "entity") return;
    const { kind, id } = from;
    if (!registry.lookup(kind, id)) {
      void window.showInformationMessage(
        t("Only registered entities and devices can be moved."),
      );
      return;
    }
    const inherit = kind === "entity" && registry.membership(kind, id)?.device;
    const clear = {
      id: null,
      label: inherit ? t("Use device area") : t("Not in an area"),
    };
    let area;
    if (to) {
      if (to.kind === "area" && registry.lookup("area", to.id))
        area = { id: to.id, label: display(to.name) };
      else if (to.kind === "group" && to.id === "unassigned" && !inherit)
        area = clear;
      else {
        void window.showInformationMessage(
          t("Drop on an area, or choose Move to Area… to clear an assignment."),
        );
        return;
      }
    } else
      area = await window.showQuickPick([...choices("area"), clear], {
        ignoreFocusOut: true,
        title: t("Move {0} to Area", display(from.name)),
      });
    if (!area || !valid()) return;
    const title = area.id
      ? t("Move {0} to {1}?", display(from.name), area.label)
      : t("Clear the area assignment for {0}?", display(from.name));
    return save(
      "config/" + kind + "_registry/update",
      { [kind + "_id"]: id, area_id: area.id },
      title,
      id +
        "\n" +
        (kind === "device"
          ? t(
              "Entities using the device area move with it. Individual area overrides stay in place.",
            )
          : inherit && area.id === null
            ? t("This entity will follow its device’s area.")
            : t("Only this entity changes.")),
      t("Move"),
    );
  }
  if (from && from.kind !== "floor") return;
  const title = action === "area" ? t("New Area") : t("New Floor");
  const name = (
    await window.showInputBox({
      title,
      ignoreFocusOut: true,
      prompt: t("Name"),
      validateInput: (value) =>
        value.trim() && !/\p{Cc}/u.test(value) ? undefined : t("Enter a name."),
    })
  )?.trim();
  if (!name || !valid()) return;
  const fields: Record<string, unknown> = { name };
  const details = [];
  if (action === "floor") {
    const value = await window.showInputBox({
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
    if (value === undefined || !valid()) return;
    if (value.trim()) {
      fields.level = Number(value);
      details.push(t("Level {0}", String(fields.level)));
    }
  } else {
    const floors = choices("floor");
    const floor = from
      ? floors.find((item) => item.id === from.id)
      : floors.length
        ? await window.showQuickPick(
            [...floors, { label: t("No floor"), id: "" }],
            { title: t("Choose a Floor"), ignoreFocusOut: true },
          )
        : { label: t("No floor"), id: "" };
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
  return save(
    "config/" + action + "_registry/create",
    fields,
    t("Create {0} “{1}”?", t(action), display(name)),
    details.join(" · "),
    t("Create"),
  );
}
