import type { EditorClient } from "../protocol/client.ts";
import { mapping } from "../protocol/values.ts";
import { t } from "../i18n.ts";
import { validLinkId } from "./entity-link.ts";
import { homeURL, studioHome } from "./home.ts";

// Where Home Assistant shows Spook's panel. Hidden from the sidebar, it is
// still there.
const panelPath = "spook";

export type PanelItem = { kind: "entity" | "device"; id: string };

// The page of X-ray in Spook's panel about one item. What an automation or a
// script does has a page of its own.
export function xrayLink(base: string, { kind, id }: PanelItem) {
  if (!validLinkId(kind, id))
    throw new Error(t("Invalid Home Assistant identifier."));
  const home = homeURL(base);
  if (home === studioHome)
    throw new Error(t("Set a Home Assistant browser address."));
  const page =
    kind === "entity" && /^(automation|script)\./.test(id) ? "place" : kind;
  return new URL([panelPath, "xray", page, id].join("/"), home).href;
}

// Home Assistant only names the panels this user can open. Without an answer
// nobody knows, and a link to a page that may not exist helps nobody.
export async function hasPanel(client: Pick<EditorClient, "request">) {
  const panels = await client.request("get_panels").catch(() => undefined);
  return mapping(panels) && mapping(panels[panelPath]);
}
