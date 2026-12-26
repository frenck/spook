import { env, Uri, window } from "vscode";

import { t, withoutLinks } from "../i18n.ts";
import type { SetupIssue } from "../protocol/setup.ts";
import { browserHome } from "./browser.ts";
import { homeAddress, homeName } from "./home-name.ts";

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
  const { message, action: actionLabel, path } = steps[issue];
  const action = { title: t(actionLabel) };
  const retry = { title: t("Retry Connection") };
  const choice = await window.showInformationMessage(
    withoutLinks(`${homeName(home)} · ${t(message)}`),
    action,
    retry,
  );
  if (!current()) return false;
  if (choice !== action) return choice === retry;
  let opened: boolean;
  try {
    const base = await browserHome(home);
    if (!base || !current()) return false;
    opened = await env.openExternal(Uri.parse(new URL(path, base).href));
  } catch {
    if (current())
      void window.showErrorMessage(
        t(
          "Could not open Spook settings. Check the Home Assistant browser address.",
        ),
      );
    return false;
  }
  if (!current()) return false;
  if (!opened) {
    void window.showErrorMessage(
      t("Could not open Home Assistant at {0}.", homeAddress(home)),
    );
    return false;
  }
  return (
    (await window.showInformationMessage(
      t("Retry when Spook is ready on {0}.", homeName(home)),
      retry,
    )) === retry
  );
}
