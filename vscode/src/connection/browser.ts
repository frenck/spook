import * as vscode from "vscode";

import { t } from "../i18n.ts";
import { manualAddress } from "./address.ts";
import { homeURL, IngressAddressError, studioHome } from "./home.ts";
import { whereIs } from "./home-name.ts";

// Browser navigation and Supervisor authentication have separate destinations.
// Only a user setting may provide the app's public browser address.
export async function browserHome(home: string) {
  if (home !== studioHome) return whereIs(home);
  const settings = vscode.workspace.getConfiguration("spook.studio");
  const saved = settings.get<string>("browserUrl");
  const address =
    saved ||
    (await manualAddress(
      "",
      "desktop",
      t(
        "Enter the Home Assistant address you use in your browser. Spook saves it in your user settings for Studio Code Server links.",
      ),
    ));
  if (!address) return;
  let url: string;
  try {
    url = homeURL(address);
  } catch (error) {
    if (saved && error instanceof IngressAddressError)
      throw new Error(
        t(
          "Replace the ingress link in spook.studio.browserUrl with your Home Assistant base address.",
        ),
      );
    if (saved)
      throw new Error(
        t(
          "Replace the invalid address in spook.studio.browserUrl with your Home Assistant base address.",
        ),
      );
    throw error;
  }
  const host = new URL(url).hostname.replace(/\.$/, "");
  if (host === "supervisor" || host.endsWith(".invalid"))
    throw new Error(
      saved
        ? t(
            "Set spook.studio.browserUrl to the Home Assistant address you visit in your browser.",
          )
        : t("Use the Home Assistant address you visit in your browser."),
    );
  if (!saved) await settings.update("browserUrl", url, true);
  return url;
}

export async function openHome(home: string) {
  const base = await browserHome(home);
  if (!base) return;
  if (!(await vscode.env.openExternal(vscode.Uri.parse(base))))
    throw new Error(t("Could not open Home Assistant in your browser."));
}
