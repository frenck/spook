import { t } from "../../i18n.ts";
import { commands, window, workspace, type ExtensionContext } from "vscode";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { blueprints, type BlueprintInput } from "./catalog.ts";

function inputRow(input: BlueprintInput) {
  const selector = displayName(Object.keys(input.selector ?? {})[0], "");
  const requirement = input.required
    ? "Required"
    : input.visible && !Object.hasOwn(input, "default")
      ? "Required when visible"
      : "Optional";
  return {
    label: input.name,
    description: [
      input.id !== input.name && input.id,
      input.visible === false ? "Hidden" : requirement,
      selector,
      input.section,
    ]
      .filter(Boolean)
      .join(" · "),
    detail: displayName(input.description, "") || undefined,
  };
}

export function registerBlueprintBrowser(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  async function browse() {
    if (!workspace.isTrusted) return;
    const remote = current();
    if (!remote)
      return window.showInformationMessage(
        t("Connect to Home Assistant to browse installed blueprints."),
      );
    const active = () => workspace.isTrusted && current() === remote;
    const domains = ["automation", "script"] as const;
    const catalogs = await Promise.all(
      domains.map(async (kind) => {
        const list = await blueprints(remote.client, kind).catch(
          () => undefined,
        );
        return list?.map((blueprint) => ({ kind, blueprint }));
      }),
    );
    if (!active()) return;
    const installed = catalogs.flatMap((list) => list ?? []);
    const partial = catalogs.some((list) => !list);
    if (!installed.length) {
      if (partial)
        return window.showWarningMessage(
          t("Could not load installed blueprints."),
        );
      return window.showInformationMessage(
        t("No usable blueprints were found on {0}.", remote.name),
      );
    }
    const rows = installed.map(({ kind, blueprint }) => ({
      label: blueprint.name,
      description: kind + " · " + blueprint.path,
      detail: displayName(blueprint.description, "") || undefined,
    }));
    const search = { matchOnDescription: true, matchOnDetail: true };
    const picked = await window.showQuickPick(rows, {
      ...search,
      title: `${t("Blueprints")} · ${remote.name} (${homeHost(remote.home)})${partial ? " · " + t("Partial") : ""}`,
      placeHolder: t(
        "Find a blueprint by name, domain or path to inspect its inputs",
      ),
    });
    if (!picked || !active()) return;
    const { blueprint } = installed[rows.indexOf(picked)];
    if (!blueprint.inputs.length)
      return window.showInformationMessage(
        t("{0} has no inputs.", blueprint.name),
      );
    await window.showQuickPick(blueprint.inputs.map(inputRow), {
      ...search,
      title: `${blueprint.name} · ${blueprint.path}`,
      placeHolder: t("Filter blueprint inputs (read-only)"),
    });
  }
  context.subscriptions.push(
    commands.registerCommand("spook.browseBlueprints", browse),
  );
}
