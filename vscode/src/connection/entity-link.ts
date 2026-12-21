import { t } from "../i18n.ts";
import { homeURL, studioHome } from "./home.ts";

export type Destination = "entity" | "device" | "helper";

export function validLinkId(kind: Destination, id: unknown): id is string {
  if (typeof id !== "string") return false;
  return kind === "device"
    ? /^[0-9a-f]{32}$/.test(id)
    : id.length <= 255 && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id);
}

export function entityLink(base: string, kind: Destination, id: string) {
  if (!validLinkId(kind, id))
    throw new Error(t("Invalid Home Assistant identifier."));
  const home = homeURL(base);
  if (home === studioHome)
    throw new Error(t("Set a Home Assistant browser address."));
  if (kind === "device")
    return new URL("config/devices/device/" + id, home).href;
  // The entity settings dialog has no route. Open the list with its search populated.
  const url = new URL(
    kind === "helper" ? "config/helpers" : "config/entities",
    home,
  );
  url.searchParams.set("search", id);
  return url.href;
}
