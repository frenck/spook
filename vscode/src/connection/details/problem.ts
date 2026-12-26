import {
  commands,
  env,
  type ExtensionContext,
  Uri,
  version as editor,
  type WebviewPanel,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { type EntryFields, lastLines, line } from "../../log.ts";
import { capabilityNames } from "../../protocol/capabilities.ts";
import type { Remote } from "../session.ts";
import { problemPage } from "./problem-page.ts";

type Surroundings = EntryFields<"started">;

const issueForm =
  "https://github.com/frenck/spook/issues/new?template=bug_report.yml";

const remotes: Record<string, string> = {
  wsl: "WSL",
  "ssh-remote": "SSH",
  "dev-container": "container",
  "attached-container": "container",
  codespaces: "Codespaces",
};
const systems: Record<string, string> = {
  win32: "Windows",
  darwin: "macOS",
  linux: "Linux",
};

function place() {
  if (env.remoteName) return remotes[env.remoteName];
  return env.appHost === "desktop" ? "desktop" : "browser";
}

// The log checks each of these against its own list, so a name it does not
// know, like that of a remote machine, never gets any further.
export function whereItRuns(extension: string, studio: boolean): Surroundings {
  const platform = (globalThis as { process?: { platform?: string } }).process
    ?.platform;
  return {
    extension,
    editor,
    app: env.appName,
    place: studio ? "Studio Code Server" : place(),
    system: platform && systems[platform],
  };
}

export function connectionFacts({ client }: Remote): EntryFields<"connected"> {
  return {
    homeassistant: client.homeassistant,
    spook: client.result.version,
    protocol: client.result.protocol,
  };
}

export function problemReport(
  surroundings: Surroundings,
  remote: Remote | undefined,
) {
  const lines = [line("started", surroundings)];
  if (remote) {
    const { capabilities } = remote.client.result;
    lines.push(
      line("connected", connectionFacts(remote)),
      line("capabilities", { capabilities }),
      line("incapable", {
        capabilities: capabilityNames.filter(
          (name) => !capabilities.includes(name),
        ),
      }),
    );
  } else lines.push(line("notConnected", {}));
  return [...lines, "", ...lastLines()].join("\n");
}

export function registerProblemReport(
  context: ExtensionContext,
  current: () => Remote | undefined,
  surroundings: Surroundings,
) {
  let active: { panel: WebviewPanel; report: string } | undefined;

  function show() {
    const report = problemReport(surroundings, current());
    if (active) {
      active.report = report;
      active.panel.reveal();
    } else active = { panel: open(), report };
    active.panel.webview.html = problemPage(report);
  }

  function open() {
    const panel = window.createWebviewPanel(
      "spook.reportProblem",
      t("Report a Problem"),
      window.activeTextEditor?.viewColumn ?? 1,
      {
        enableScripts: true,
        localResourceRoots: [],
        enableCommandUris: false,
      },
    );
    panel.onDidDispose(() => {
      active = undefined;
    });
    panel.webview.onDidReceiveMessage(async (action: unknown) => {
      if (!active || (action !== "copy" && action !== "report")) return;
      try {
        await env.clipboard.writeText(active.report);
      } catch {
        void window.showErrorMessage(t("Could not copy the report."));
        return;
      }
      if (action === "copy")
        void window.showInformationMessage(t("Report copied."));
      // The form opens empty. What was copied is only in it when it is pasted.
      else if (!(await env.openExternal(Uri.parse(issueForm))))
        void window.showErrorMessage(
          t("Could not open the issue form. The report is copied."),
        );
    });
    return panel;
  }

  context.subscriptions.push(
    {
      dispose() {
        active?.panel.dispose();
      },
    },
    commands.registerCommand("spook.reportProblem", show),
  );
}
