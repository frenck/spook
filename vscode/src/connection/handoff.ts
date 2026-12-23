import { t } from "../i18n.ts";
import { window, type ExtensionContext } from "vscode";
import type { Remote } from "./session.ts";
import type { DocumentRef } from "../editor/drafts/draft.ts";
import { mapping } from "../protocol/values.ts";

// Where in the saved configuration something is written, and how.
export type SavedPlace = { path: (string | number)[]; text: string };
export type OpenSaved = (
  remote: Remote,
  ref: DocumentRef,
  key: string,
  place?: SavedPlace,
) => Promise<unknown>;
export type HandoffConnection = {
  // Settles when connecting by itself has worked or stopped making sense.
  startup?: () => Promise<unknown>;
  connect: () => Promise<Remote | undefined>;
};
export type RegisterHandoff = (
  context: ExtensionContext,
  current: () => Remote | undefined,
  open: OpenSaved,
  connection: HandoffConnection,
) => void | ((remote?: Remote) => void);

// A place that makes no sense is no reason not to open the document.
function savedPlace(value: unknown): SavedPlace | undefined {
  if (!mapping(value)) return;
  const { path, text } = value;
  if (
    typeof text !== "string" ||
    !text ||
    text.length > 255 ||
    !Array.isArray(path) ||
    path.length > 64 ||
    !path.every(
      (part) =>
        typeof part === "string" ||
        (Number.isSafeInteger(part) && Number(part) >= 0),
    )
  )
    return;
  return { path, text };
}

function destination(value: unknown) {
  if (!mapping(value)) return;
  const { kind, id, key, place } = value;
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    !key.trim() ||
    key.length > 255 ||
    /[\p{Cc}\p{Cf}]/u.test(key)
  )
    return;
  if (kind === "dashboard") {
    if (!/^[a-z0-9_-]{1,255}$/.test(id)) return;
  } else if (kind === "automation" || kind === "script") {
    if (
      id.length > 255 ||
      !id.startsWith(kind + ".") ||
      !/^(automation|script)\.[a-z0-9_]+$/.test(id)
    )
      return;
  } else return;
  const ref: DocumentRef = { kind, id };
  return { ref, key, place: savedPlace(place) };
}

export async function redeem(
  remote: Remote,
  ticket: string,
  current: () => boolean,
  open: OpenSaved,
) {
  if (!current() || !/^[a-f0-9]{48}$/.test(ticket)) return;
  try {
    const result = await remote.client.request("spook/editor/redeem", {
      ticket,
    });
    if (!current()) return;
    const item = destination(result);
    if (item) {
      await open(remote, item.ref, item.key, item.place);
      return;
    }
  } catch {
    // An expired link and one meant for another user or home look alike.
  }
  if (current())
    void window.showWarningMessage(
      t(
        "Could not open this saved item. The link may have run out, or you’re connected to another home or as another user. Check that, then select Open in VS Code in Home Assistant again.",
      ),
    );
}
