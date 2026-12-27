import { t } from "../i18n.ts";
import type { EditorClient } from "../protocol/client.ts";
import { mapping } from "../protocol/values.ts";
import { linkBase, validLinkId } from "./entity-link.ts";

// Where Home Assistant shows Spook's panel. Hidden from the sidebar, it is
// still there.
const panelPath = "spook";

type PanelItem = { kind: "entity" | "device"; id: string };

// Where the person switches a rule off, and where they said what to leave out.
export type PanelPlace = { rule: string } | "skipped";

export function panelLink(base: string, place: PanelPlace) {
  const url = new URL(
    panelPath + (place === "skipped" ? "/settings" : "/repairs/checks"),
    linkBase(base),
  );
  if (place === "skipped") url.searchParams.set("section", place);
  else url.searchParams.set("rule", place.rule);
  return url.href;
}

// The page of X-ray in Spook's panel about one item. What an automation or a
// script does has a page of its own.
export function xrayLink(base: string, { kind, id }: PanelItem) {
  if (!validLinkId(kind, id))
    throw new Error(t("Invalid Home Assistant identifier."));
  const home = linkBase(base);
  const page =
    kind === "entity" && /^(automation|script)\./.test(id) ? "place" : kind;
  return new URL([panelPath, "xray", page, id].join("/"), home).href;
}

// Home Assistant only names the panels this user can open. Without an answer
// Spook does not know, and a link to a page that may not exist is no help.
export async function hasPanel(client: Pick<EditorClient, "request">) {
  const panels = await client.request("get_panels").catch(() => undefined);
  return mapping(panels) && mapping(panels[panelPath]);
}
