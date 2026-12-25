import { t } from "../i18n.ts";
import { homeURL, studioHome } from "./home.ts";

export type Destination = "entity" | "device" | "helper";

export function validLinkId(kind: Destination, id: unknown): id is string {
  if (typeof id !== "string") return false;
  return kind === "device"
    ? /^[0-9a-f]{32}$/.test(id)
    : id.length <= 255 && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id);
}

// Where a browser finds this home. The app has no address of its own.
export function linkBase(base: string) {
  const home = homeURL(base);
  if (home === studioHome)
    throw new Error(t("Set a Home Assistant browser address."));
  return home;
}

export function entityLink(base: string, kind: Destination, id: string) {
  if (!validLinkId(kind, id))
    throw new Error(t("Invalid Home Assistant identifier."));
  const home = linkBase(base);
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

// Home Assistant's own editor goes by the saved key, not by the entity ID.
export function editorLink(
  base: string,
  kind: "automation" | "script",
  key: string,
) {
  // A browser would take these two as a step through the path.
  if (!key.trim() || key === "." || key === "..")
    throw new Error(t("Invalid Home Assistant identifier."));
  return new URL(
    `config/${kind}/edit/${encodeURIComponent(key)}`,
    linkBase(base),
  ).href;
}
