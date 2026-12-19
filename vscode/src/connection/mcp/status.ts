import { commands, env, Uri, window } from "vscode";
import { browserHome } from "../browser.ts";
import type { Remote } from "../session.ts";
import type { Skipped } from "./endpoint.ts";

export type McpStatus =
  | Skipped
  | "unsupported"
  | "untrusted"
  | "disabled"
  | "missing"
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
  missing:
    "Home Assistant’s Model Context Protocol Server is not running. Set it up or enable the integration, then choose which tools it may expose.",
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
    "Spook offered the Home Assistant server to VS Code. Start it in MCP: List Servers and sign in when prompted.",
  failed:
    "Could not check the MCP server registration. Reconnect and try again.",
};

export async function showMcpStatus(
  remote: Remote,
  status: McpStatus,
  current: () => Remote | undefined,
) {
  if (current() !== remote) return;
  const action =
    status === "missing"
      ? "Open Setup"
      : status === "studio"
        ? "Set Browser Address"
        : status === "disabled"
          ? "Open Settings"
          : status === "offered" || status === "duplicate"
            ? "List Servers"
            : undefined;
  const message = remote.name + " · " + messages[status];
  if (!action) {
    void window.showInformationMessage(message);
    return;
  }
  if (
    (await window.showInformationMessage(message, action)) !== action ||
    current() !== remote
  )
    return;
  try {
    if (status === "disabled")
      await commands.executeCommand(
        "workbench.action.openSettings",
        "spook.mcp.enabled",
      );
    else if (status === "missing" || status === "studio") {
      const base = await browserHome(remote.home);
      if (!base || current() !== remote || status === "studio") return;
      const link = new URL(
        "config/integrations/dashboard/add?domain=mcp_server",
        base,
      );
      if (!(await env.openExternal(Uri.parse(link.href)))) throw new Error();
    } else await commands.executeCommand("workbench.mcp.listServer");
  } catch {
    void window.showWarningMessage(
      "Could not open the MCP settings. Check the home address and VS Code’s MCP support.",
    );
  }
}
