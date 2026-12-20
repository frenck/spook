import { env, Uri, workspace } from "vscode";
import { homeURL, IngressAddressError, studioHome } from "./home.ts";
import { manualAddress } from "./address.ts";

// Browser navigation and Supervisor authentication have separate destinations.
// Only a user setting may provide the app's public browser address.
export async function browserHome(home: string) {
  if (home !== studioHome) return homeURL(home);
  const settings = workspace.getConfiguration("spook.studio");
  const saved = settings.get<string>("browserUrl");
  const address =
    saved ||
    (await manualAddress(
      "",
      true,
      "Enter the Home Assistant address you use in your browser. Spook saves it in your user settings for Studio Code Server links.",
    ));
  if (!address) return;
  let url: string;
  try {
    url = homeURL(address);
  } catch (error) {
    if (saved && error instanceof IngressAddressError)
      throw new Error(
        "Replace the ingress link in spook.studio.browserUrl with your Home Assistant base address.",
      );
    if (saved)
      throw new Error(
        "Replace the invalid address in spook.studio.browserUrl with your Home Assistant base address.",
      );
    throw error;
  }
  const host = new URL(url).hostname.replace(/\.$/, "");
  if (host === "supervisor" || host.endsWith(".invalid"))
    throw new Error(
      saved
        ? "Set spook.studio.browserUrl to the Home Assistant address you visit in your browser."
        : "Use the Home Assistant address you visit in your browser.",
    );
  if (!saved) await settings.update("browserUrl", url, true);
  return url;
}

export async function openHome(home: string) {
  const base = await browserHome(home);
  if (!base) return;
  if (!(await env.openExternal(Uri.parse(base))))
    throw new Error("Could not open Home Assistant in your browser.");
}
