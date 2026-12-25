import { validLinkId } from "../../connection/entity-link.ts";
import type { HomeData } from "../home/home-data.ts";

// A command link must follow the pointer, not the editor selection. Its
// opaque handle belongs to the home session that supplied the hover.

export function attributeHandle(home: HomeData, id: string) {
  if (!validLinkId("entity", id)) return;
  const entries = home.attributeLinks;
  if (!entries) return;
  const handle = crypto.randomUUID();
  entries.set(handle, id);
  if (entries.size > 32) {
    const [oldest] = entries.keys();
    entries.delete(oldest);
  }
  return handle;
}

export function attributeTarget(handle: unknown, home: HomeData | undefined) {
  return typeof handle === "string"
    ? home?.attributeLinks.get(handle)
    : undefined;
}
