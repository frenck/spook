import { type ExtensionContext, window } from "vscode";

import type { DocumentRef } from "../editor/drafts/draft.ts";
import { documentReference } from "../editor/drafts/kinds.ts";
import { t } from "../i18n.ts";
import { mapping } from "../protocol/values.ts";
import type { Remote } from "./session.ts";

// Where in the saved configuration something is written, and how.
export type SavedPlace = { path: (string | number)[]; text: string };
export type OpenSaved = (
  remote: Remote,
  ref: DocumentRef,
  key: string,
  place?: SavedPlace,
) => Promise<unknown>;
// A template that is saved nowhere: the text of Home Assistant's template tool.
export type OpenTemplate = (text: string) => Promise<unknown>;
export type HandoffConnection = {
  // Settles when connecting by itself has worked or stopped making sense.
  startup?: () => Promise<unknown>;
  connect: () => Promise<Remote | undefined>;
};
export type RegisterHandoff = (
  context: ExtensionContext,
  current: () => Remote | undefined,
  open: OpenSaved,
  openTemplate: OpenTemplate,
  connection: HandoffConnection,
) => void | ((remote?: Remote) => void);

const isStep = (part: unknown): part is string | number =>
  typeof part === "string" || (Number.isSafeInteger(part) && Number(part) >= 0);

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
    !path.every(isStep)
  )
    return;
  return { path, text };
}

function destination(value: unknown) {
  if (!mapping(value)) return;
  const { key, place } = value;
  const ref = documentReference(value);
  if (
    !ref ||
    ref.id.length > 255 ||
    typeof key !== "string" ||
    !key.trim() ||
    key.length > 255 ||
    /[\p{Cc}\p{Cf}]/u.test(key)
  )
    return;
  return { ref, key, place: savedPlace(place) };
}

// As long as Home Assistant hands over. Empty is fine: nothing was typed yet.
function templateText(value: unknown) {
  if (!mapping(value) || value.kind !== "template") return;
  const { template } = value;
  if (typeof template === "string" && template.length <= 100_000)
    return template;
}

export async function redeem(
  remote: Remote,
  ticket: string,
  current: () => boolean,
  open: OpenSaved,
  openTemplate: OpenTemplate,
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
    const template = templateText(result);
    if (template !== undefined) {
      await openTemplate(template);
      return;
    }
  } catch {
    // An expired link and one meant for another user or home look alike.
  }
  if (current())
    void window.showWarningMessage(
      t(
        "Could not open this. The link may have run out, or you’re connected to another home or as another user. Check that, then select Open in VS Code in Home Assistant again.",
      ),
    );
}
