import { homeHost } from "./home.ts";
import { browserHome } from "./browser.ts";
import { env, Uri, window } from "vscode";
import type { SetupIssue } from "../protocol/setup.ts";

const integration = "config/integrations/integration?domain=spook";
const steps = {
  missing: {
    message:
      "Install Spook in the Marketplace, then finish setup in Home Assistant.",
    action: "Open Marketplace",
    path: "marketplace/_my_redirect/marketplace_repository?owner=frenck&repository=spook&category=integration",
  },
  unconfigured: {
    message: "Spook is installed. Finish setup in Home Assistant to connect.",
    action: "Set Up Spook",
    path: "config/integrations/dashboard/add?domain=spook",
  },
  disabled: {
    message:
      "Spook is disabled. Enable it in Home Assistant, then retry the connection.",
    action: "Check Integration",
    path: integration,
  },
  inactive: {
    message:
      "Spook isn’t running. Check its status in Home Assistant and enable it or resolve the setup error.",
    action: "Check Integration",
    path: integration,
  },
  outdated: {
    message:
      "Spook is running but the editor is unavailable. Check for an update or reload the integration.",
    action: "Check Integration",
    path: integration,
  },
};

export async function offerSetup(
  home: string,
  issue: SetupIssue,
  current: () => boolean,
) {
  const { message, action, path } = steps[issue];
  const host = homeHost(home);
  const retry = "Retry Connection";
  const choice = await window.showInformationMessage(
    `${host} · ${message}`,
    action,
    retry,
  );
  if (!current()) return false;
  if (choice !== action) return choice === retry;
  const base = await browserHome(home);
  if (!base || !current()) return false;
  const opened = await env.openExternal(Uri.parse(new URL(path, base).href));
  if (!current()) return false;
  if (!opened) {
    void window.showErrorMessage(`Could not open Home Assistant at ${host}.`);
    return false;
  }
  return (
    (await window.showInformationMessage(
      `Retry when Spook is ready on ${host}.`,
      retry,
    )) === retry
  );
}
