import { type Memento, window } from "vscode";

import { countText, t } from "../../../i18n.ts";
import type { Grouping } from "./inventory.ts";

const filterKey = "spook.entityFilters";
const filters = [
  {
    key: "hidden",
    label: t("Hidden"),
    description: t("Hidden in Home Assistant"),
  },
  {
    key: "disabled",
    label: t("Disabled"),
    description: t("Disabled in the entity registry"),
  },
  {
    key: "unavailable",
    label: t("Unavailable"),
    description: t("Current state is unavailable"),
  },
] as const;
export type Filter = (typeof filters)[number]["key"];

const groupingKey = "spook.entityGrouping";
const groupings = [
  {
    mode: "location",
    label: t("Location"),
    description: t("Floor, area and device"),
  },
  {
    mode: "domain",
    label: t("Domain"),
    description: t("light, sensor, switch and more"),
  },
  {
    mode: "label",
    label: t("Label"),
    description: t("Includes labels inherited from devices and areas"),
  },
] as const;

// How the tree is grouped and what it hides. VS Code keeps both.
export class TreeSettings {
  hidden: ReadonlySet<Filter>;
  grouping: Grouping;
  private readonly storage: Memento;

  constructor(storage: Memento) {
    this.storage = storage;
    const hidden = storage.get(filterKey);
    this.hidden = new Set(
      filters
        .map(({ key }) => key)
        .filter((key) => Array.isArray(hidden) && hidden.includes(key)),
    );
    const grouping = storage.get(groupingKey);
    this.grouping =
      groupings.find(({ mode }) => mode === grouping)?.mode ?? "location";
  }

  labels(matches: (filter: Filter) => boolean) {
    return filters
      .filter(({ key }) => this.hidden.has(key) && matches(key))
      .map(({ label }) => label);
  }

  async askHidden(count: (filter: Filter) => number | undefined) {
    const picked = await window.showQuickPick(
      filters.map(({ key, label, description }) => {
        const matching = count(key);
        return {
          key,
          label,
          description:
            matching === undefined
              ? undefined
              : countText(matching, "{0} entity", "{0} entities"),
          detail: description,
          picked: this.hidden.has(key),
        };
      }),
      {
        title: t("Hide in Entity Tree"),
        placeHolder: t(
          "Select which entities to hide. Clear all to show every entity. Watch is unchanged.",
        ),
        canPickMany: true,
      },
    );
    return picked && new Set(picked.map(({ key }) => key));
  }

  async askGrouping() {
    const picked = await window.showQuickPick(
      groupings.map((option) => ({
        ...option,
        description:
          option.mode === this.grouping
            ? t("Current · {0}", option.description)
            : option.description,
      })),
      { title: t("Group Entities By") },
    );
    return picked?.mode;
  }

  async storeHidden() {
    await this.storage.update(filterKey, [...this.hidden]);
  }

  async storeGrouping() {
    await this.storage.update(groupingKey, this.grouping);
  }
}
