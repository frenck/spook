import { env, Uri, window } from "vscode";

import { t, withoutLinks } from "../i18n.ts";
import {
  firstWithEditor,
  isStepThere,
  type SetupIssue,
} from "../protocol/setup.ts";
import { browserHome } from "./browser.ts";
import { homeAddress, nameForSpook } from "./home-name.ts";

const integration = "config/integrations/integration?domain=spook";
const steps = {
  missing: {
    message:
      "Spook isn’t installed yet. Install it in the Marketplace of Home Assistant, then come back here.",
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
      "This extension needs Spook {0} or later in Home Assistant. Update Spook there and restart Home Assistant, then come back here.",
    action: "Open Update",
    path: "config/updates",
  },
  unavailable: {
    message:
      "Spook is running but the editor is unavailable. Check for an update or reload the integration.",
    action: "Check Integration",
    path: integration,
  },
};

// Says whether to connect again now, or to wait for what the person went to do
// in Home Assistant.
export async function offerSetup(
  home: string,
  issue: SetupIssue,
  current: () => boolean,
): Promise<"retry" | "wait" | undefined> {
  const { message, action: actionLabel, path } = steps[issue];
  const action = { title: t(actionLabel) };
  const retry = { title: t("Retry Connection") };
  const choice = await window.showInformationMessage(
    withoutLinks(`${nameForSpook(home)} · ${t(message, firstWithEditor)}`),
    action,
    retry,
  );
  if (!current()) return;
  if (choice !== action) return choice && "retry";
  let opened: boolean;
  try {
    const base = await browserHome(home);
    if (!base || !current()) return;
    opened = await env.openExternal(Uri.parse(new URL(path, base).href));
  } catch {
    if (current())
      void window.showErrorMessage(
        t(
          "Could not open Spook settings. Check the Home Assistant browser address.",
        ),
      );
    return;
  }
  if (!current()) return;
  if (!opened) {
    void window.showErrorMessage(
      t("Could not open Home Assistant at {0}.", homeAddress(home)),
    );
    return;
  }
  if (isStepThere(issue)) return "wait";
  return (
    (await window.showInformationMessage(
      t("Retry when Spook is ready on {0}.", nameForSpook(home)),
      retry,
    )) && "retry"
  );
}
