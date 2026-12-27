/**
 * `spook/editor/saved_documents`: which automations, scripts, scenes and
 * dashboards VS Code can open. Administrators only.
 *
 * Those are the ones made in Home Assistant's own editor, and dashboards it
 * stores. What is written in YAML files is not in the answer.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** A document as `spook/editor/handoff` takes it. */
export interface SpookSavedDocument {
  kind: "automation" | "script" | "scene" | "dashboard";
  key: string;
}

/** What `spook/editor/saved_documents` answers. */
export interface SpookSavedDocuments {
  /** By entity ID, or the path of a dashboard. */
  documents: Record<string, SpookSavedDocument>;
}

/** The most Spook takes in one go. */
const LIMIT = 1000;

/** Asks about all of these, in as many parts as that takes. */
export const fetchSpookSavedDocuments = async (
  hass: Pick<HomeAssistant, "callWS">,
  ids: readonly string[],
): Promise<SpookSavedDocuments> => {
  const documents: SpookSavedDocuments["documents"] = {};

  for (let from = 0; from < ids.length; from += LIMIT) {
    const part = await callSpookCommand<SpookSavedDocuments>(
      hass,
      "spook/editor/saved_documents",
      { ids: ids.slice(from, from + LIMIT) },
    );
    Object.assign(documents, part.documents);
  }

  return { documents };
};
