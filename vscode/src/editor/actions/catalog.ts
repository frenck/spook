import { t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import {
  type Action,
  actionDetails,
  actionGroups,
  type Domain,
} from "./action-model.ts";
import { platformDetails } from "./platform-insertion.ts";
import { platformGroups } from "./platform-model.ts";

export type Kind = Scope | "action";
export type Entry = Action & { scope: Kind };
export type Group = Omit<Domain, "actions"> & { scope: Kind; actions: Entry[] };
export type Section = { scope: Kind; domains: Group[]; count: number };
export const labels = {
  trigger: "Trigger",
  condition: "Condition",
  action: "Action",
};

export function unavailableEntry(scope: Kind) {
  switch (scope) {
    case "trigger":
      return t("This trigger is unavailable. Refresh the Catalog.");
    case "condition":
      return t("This condition is unavailable. Refresh the Catalog.");
    case "action":
      return t("This action is unavailable. Refresh the Catalog.");
  }
}

export function key(node: Entry) {
  return node.scope + ":" + node.id;
}

export async function detailsFor(data: HomeData, node: Entry) {
  return node.scope === "action"
    ? actionDetails(data, node.id)
    : platformDetails(data, node.scope, node.id);
}

async function section(
  data: HomeData,
  scope: Kind,
  filter: string,
): Promise<Section> {
  const groups =
    scope === "action"
      ? actionGroups(
          (await data.actions()).actions,
          filter,
          await data.domainTitles(),
        )
      : await platformGroups(data, scope, filter);
  const domains = groups.map((group) => ({
    ...group,
    scope,
    actions: group.actions.map((action) => ({ ...action, scope })),
  }));
  return {
    scope,
    domains,
    count: domains.reduce((sum, group) => sum + group.actions.length, 0),
  };
}

export async function catalog(data: HomeData, filter: string) {
  const plurals = {
    trigger: t("Triggers"),
    condition: t("Conditions"),
    action: t("Actions"),
  };
  const scopes: Kind[] = ["trigger", "condition", "action"];
  const results = await Promise.allSettled(
    scopes.map((scope) => section(data, scope, filter)),
  );
  const sections: Section[] = [];
  const unavailable: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "rejected") unavailable.push(plurals[scopes[index]]);
    else if (result.value.count) sections.push(result.value);
  });
  return { sections, unavailable };
}
