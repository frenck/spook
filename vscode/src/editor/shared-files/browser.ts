import { t } from "../../i18n.ts";
import {
  commands,
  Disposable,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { homeHost } from "../../connection/home.ts";
import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { fileChoices } from "./model.ts";
import { listShared } from "./protocol.ts";
import { registerSharedFiles } from "./provider.ts";

export function registerSharedBrowser(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  const files = registerSharedFiles(context, current);
  async function browse() {
    const remote = current();
    if (!remote || !workspace.isTrusted) return;
    const active = () => current() === remote && workspace.isTrusted;
    const home = remote.name + " (" + homeHost(remote.home) + ")";
    try {
      const paths = await listShared(remote);
      if (!active()) return;
      if (!paths?.length) {
        const how = t("How to Share Files");
        const picked = await window.showInformationMessage(
          paths === null
            ? t("File sharing is off or unavailable on {0}.", home)
            : t("No YAML files are shared on {0}.", home),
          how,
        );
        if (picked && active())
          void window.showInformationMessage(
            t("Share selected YAML files with Home Assistant administrators"),
            {
              modal: true,
              detail: [
                t(
                  "Review each file for sensitive information. Other extensions in a trusted workspace may also read open files.",
                ),
                t(
                  "Create spook-editor.json beside configuration.yaml on the home. List exact file paths, for example",
                ),
                '{"files":["themes/evening.yaml","blueprints/automation/example/motion.yaml"]}',
                t(
                  "Only themes, dashboards and automation, script or template blueprints are supported. Remove the file to stop sharing.",
                ),
              ].join("\n\n"),
            },
          );
        return;
      }
      const picked = await window.showQuickPick(fileChoices(paths), {
        title: t("Shared YAML · {0}", home),
        placeHolder: t(
          "Search shared files by name or folder to open read-only",
        ),
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (picked && active()) await files.open(remote, picked.path);
    } catch (error) {
      if (active())
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : t("Could not open shared YAML."),
        );
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancelRefresh() {
    clearTimeout(timer);
    timer = undefined;
  }
  context.subscriptions.push(
    new Disposable(cancelRefresh),
    commands.registerCommand("spook.openSharedYaml", browse),
    commands.registerCommand("spook.refreshSharedYaml", () => {
      cancelRefresh();
      files.refresh();
    }),
    window.onDidChangeWindowState((state) => {
      cancelRefresh();
      if (state.focused) timer = setTimeout(files.refresh, 300);
    }),
  );
  return (remote?: Remote, away?: Away) => {
    cancelRefresh();
    files.update(remote, away);
  };
}
