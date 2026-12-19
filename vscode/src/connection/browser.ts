import { env, Uri, workspace } from "vscode";
import { homeURL, studioHome } from "./home.ts";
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
  const url = homeURL(address);
  if (
    new URL(url).hostname === "supervisor" ||
    new URL(url).hostname.endsWith(".invalid")
  )
    throw new Error(
      "Use the Home Assistant address you visit in your browser.",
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
