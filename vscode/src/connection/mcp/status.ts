import {
  commands,
  env,
  type ExtensionContext,
  extensions,
  Uri,
  window,
  workspace,
} from "vscode";

import { t, withoutLinks } from "../../i18n.ts";
import { browserHome } from "../browser.ts";
import { studioHome } from "../home.ts";
import { homeName } from "../home-name.ts";
import { asking } from "../open-questions.ts";
import type { Remote } from "../session.ts";
import type { SkipReason } from "./endpoint.ts";

export type McpStatus =
  | SkipReason
  | "unsupported"
  | "untrusted"
  | "disabled"
  | "inactive"
  | "missing"
  | "signin"
  | "studio"
  | "duplicate"
  | "offered"
  | "failed";

const messages: Record<McpStatus, string> = {
  unsupported:
    "This editor could not register an MCP server provider. Use a VS Code version with MCP support.",
  untrusted:
    "Trust this workspace before connecting Copilot to Home Assistant.",
  disabled: "Automatic MCP registration is turned off in Spook settings.",
  inactive:
    "Home Assistant’s MCP server is installed but not running. Enable it or check its setup error.",
  missing:
    "To let Copilot query this home, set up the MCP server and select Spook’s API. Local editing works without it.",
  signin:
    "Copilot needs a verified saved sign-in. If your sign-in could not be saved, reconnect to Home Assistant.",
  studio:
    "Set the address you use to visit Home Assistant. Copilot cannot use the internal Studio Code Server connection.",
  address: "Check the Home Assistant address used for MCP.",
  internal:
    "Copilot needs a reachable Home Assistant address outside the app network.",
  insecure: "Use HTTPS or a loopback address to protect Copilot’s sign-in.",
  synthetic: "Set a reachable Home Assistant browser address for MCP.",
  outdated: "Update Home Assistant to use its MCP server with Spook.",
  duplicate: "This workspace already defines the Home Assistant MCP server.",
  offered:
    "Spook offered the Home Assistant server to VS Code. Start it in MCP: List Servers. Direct desktop connections use your Spook sign-in.",
  failed:
    "Could not check the MCP server registration. Reconnect and try again.",
};

export function mcpMessage(status: McpStatus) {
  return t(messages[status]);
}

export async function showMcpStatus(
  remote: Remote,
  status: McpStatus,
  current: () => Remote | undefined,
  inspectTools?: () => Promise<void>,
  refresh?: () => Promise<McpStatus>,
) {
  if (current() !== remote) return;
  const labels = {
    settings: t("Open Settings"),
    integration: t("Check Integration"),
    tools: t("Spook agent tools"),
    list: t("List Servers"),
    reconnect: t("Reconnect"),
    trust: t("Workspace Trust"),
    setup: t("Open Setup"),
    studio: t("Set Browser Address"),
    connect: t("Connect to Home Assistant"),
  };
  type Action = keyof typeof labels;
  const actions: Action[] = [];
  switch (status) {
    case "missing":
      actions.push("setup");
      break;
    case "inactive":
      actions.push("integration");
      break;
    case "studio":
      actions.push("studio");
      break;
    case "disabled":
      actions.push("settings");
      break;
    case "signin":
    case "failed":
      actions.push("reconnect");
      break;
    case "untrusted":
      actions.push("trust");
      break;
    case "address":
    case "internal":
    case "insecure":
    case "synthetic":
      actions.push(remote.home === studioHome ? "settings" : "connect");
      break;
    case "offered":
    case "duplicate":
      actions.push("list", "integration");
      if (inspectTools) actions.push("tools");
      break;
    case "outdated":
    case "unsupported":
      break;
  }
  const message =
    withoutLinks(homeName(remote)) +
    " · " +
    mcpMessage(status) +
    (status === "offered" || status === "duplicate"
      ? " " +
        t(
          "Missing tools? Check that the server includes Spook’s API and allows the requested operation.",
        )
      : "");
  const choice = (
    await asking(
      window.showInformationMessage(
        message,
        ...actions.map((id) => ({ id, title: labels[id] })),
      ),
    )
  )?.id;
  if (
    !choice ||
    current() !== remote ||
    (choice !== "trust" && !workspace.isTrusted)
  )
    return;
  try {
    // A setup notice can outlive a repair made in another window.
    if (refresh && (await refresh()) !== status) {
      if (current() === remote)
        await commands.executeCommand("spook.mcpStatus");
      return;
    }
    if (current() !== remote) return;
    if (choice === "trust")
      await commands.executeCommand("workbench.trust.manage");
    else if (choice === "tools") await inspectTools?.();
    else if (choice === "settings")
      await commands.executeCommand(
        "workbench.action.openSettings",
        status === "disabled" ? "spook.mcp.enabled" : "spook.studio.browserUrl",
      );
    else if (choice === "reconnect")
      await commands.executeCommand("spook.reconnect");
    else if (choice === "list")
      await commands.executeCommand("workbench.mcp.listServer");
    else if (choice === "connect")
      await commands.executeCommand("spook.connect");
    else {
      const base = await browserHome(remote.home);
      if (
        !base ||
        current() !== remote ||
        !workspace.isTrusted ||
        status === "studio"
      )
        return;
      const link = new URL(
        choice === "integration"
          ? "config/integrations/integration/mcp_server"
          : "config/integrations/dashboard/add?domain=mcp_server",
        base,
      );
      if (!(await env.openExternal(Uri.parse(link.href)))) throw new Error();
    }
  } catch {
    void window.showWarningMessage(
      t(
        "Could not open the MCP settings. Check the home address and VS Code’s MCP support.",
      ),
    );
  }
}

// Allow the config-entry subscription and saved sign-in to settle, and let
// an initial workspace mount replace this extension host before prompting.
export function firstMcpSetup(
  context: ExtensionContext,
  current: () => Remote | undefined,
  status: () => Promise<McpStatus>,
) {
  const key = "spook.mcp.setupShown";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let shown = false;
  context.subscriptions.push({
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  });
  const enabled = () =>
    !disposed &&
    workspace.isTrusted &&
    !workspace.getConfiguration("chat").get("disableAIFeatures", false) &&
    workspace.getConfiguration("spook.mcp").get("enabled", true) &&
    !!extensions.getExtension("GitHub.copilot-chat");
  const allowed = () => !shown && enabled() && !context.globalState.get(key);
  return (remote?: Remote) => {
    clearTimeout(timer);
    if (!remote || !allowed()) return;
    timer = setTimeout(() => {
      if (current() !== remote || !allowed()) return;
      void status()
        .then(async (value) => {
          if (
            ![
              "missing",
              "inactive",
              "studio",
              "signin",
              "insecure",
              "address",
              "internal",
              "synthetic",
            ].includes(value) ||
            current() !== remote ||
            !allowed()
          )
            return;
          shown = true;
          void Promise.resolve(context.globalState.update(key, true)).catch(
            () => {},
          );
          await showMcpStatus(
            remote,
            value,
            () => (enabled() ? current() : undefined),
            undefined,
            status,
          );
        })
        .catch(() => {
          /* Optional assistance must never interrupt a connection. */
        });
    }, 3000);
  };
}
