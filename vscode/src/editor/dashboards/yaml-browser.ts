import { window, workspace } from "vscode";

import { browserHome } from "../../connection/browser.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mappings } from "../../protocol/values.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import type { configurationProjects } from "../configuration/workspace.ts";
import { visitDashboard } from "./dashboard-browser.ts";
import { isDashboardId } from "./dashboard-path.ts";
import { configuredViewPath } from "./dashboard-routes.ts";

export async function showYamlDashboard(
  destination: "beside" | "external" | "copy",
  projects: Pick<ReturnType<typeof configurationProjects>, "get">,
  linked: Pick<ReturnType<typeof registerLinkedEditor>, "source" | "linked">,
  current: () => Remote | undefined,
) {
  const editor = window.activeTextEditor;
  const remote = current();
  if (
    !editor ||
    !remote ||
    !workspace.isTrusted ||
    editor.document.uri.scheme === "spook"
  )
    return;
  const doc = editor.document;
  const { version, isDirty } = doc;
  const offset = doc.offsetAt(editor.selection.active);
  const source = await projects.get(doc);
  const valid = () =>
    current() === remote &&
    workspace.isTrusted &&
    window.activeTextEditor === editor &&
    !doc.isClosed &&
    doc.version === version &&
    doc.isDirty === isDirty &&
    !!source?.current() &&
    linked.linked(source.folder);
  if (!source || !valid()) return;
  const id = source.data.dashboardId(source.path);
  const location =
    id && isDashboardId(id)
      ? await linked.source(remote, { kind: "dashboard", id })
      : undefined;
  if (!valid()) return;
  if (!id || location?.uri.toString() !== doc.uri.toString())
    throw new Error(
      t(
        "This file needs one unambiguous YAML dashboard declaration in configuration.yaml.",
      ),
    );

  const list = await remote.client.request<unknown>("lovelace/dashboards/list");
  if (!valid()) return;
  const matches = mappings(list).filter(({ url_path }) => url_path === id);
  if (matches.length !== 1 || matches[0].mode !== "yaml")
    throw new Error(
      t("The connected home does not list this path as a YAML dashboard."),
    );
  const base = await browserHome(remote.home);
  if (!base || !valid()) return;
  const path = !isDirty && configuredViewPath(doc.getText(), offset, id);
  const url = new URL(path ? path.slice(1) : id, base).href;
  return visitDashboard(
    destination,
    url,
    path ? t("configured view") : t("YAML dashboard root"),
    valid,
  );
}
