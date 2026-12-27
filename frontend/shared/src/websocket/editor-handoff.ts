/**
 * `spook/editor/handoff`: a ticket to open a saved document in VS Code.
 * Administrators only. It works once, for the same user, for a minute.
 *
 * The document, and where in it to land, stay with Spook. The ticket is all
 * that goes to VS Code, so an address never names a document or a home.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookSavedDocument } from "./editor-saved-documents";

/** What `spook/editor/handoff` answers. */
export interface SpookHandoffAnswer {
  ticket: string;
  /** The windows of VS Code for the Web that this user has connected. */
  sessions?: string[];
  /** The windows of Studio Code Server, when that app runs in this home. */
  studio?: string[];
  /** The slug of that app, which differs between its stable, beta and edge. */
  studio_app?: string;
}

/**
 * With `issueId`, one of Spook's issues about this document: it opens where
 * that finding is written, when Spook knows.
 */
export const requestSpookHandoff = (
  hass: Pick<HomeAssistant, "callWS">,
  { kind, key }: SpookSavedDocument,
  issueId?: string,
): Promise<SpookHandoffAnswer> =>
  callSpookCommand<SpookHandoffAnswer>(hass, "spook/editor/handoff", {
    kind,
    key,
    ...(issueId === undefined ? {} : { issue_id: issueId }),
  });
