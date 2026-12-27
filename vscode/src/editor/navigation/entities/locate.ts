import { Location, Position } from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { type EditorAPI, entityReference } from "../../drafts/draft.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { scriptAction } from "../../scripts/identities.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { documentOwnership } from "../../workspace/ownership.ts";
import type { entityNavigation } from "./navigation.ts";
import type { registerEntitySummary } from "./summary.ts";

type Host = {
  api: Pick<EditorAPI, "open">;
  files: Pick<DraftFiles, "attach">;
  definitions: Pick<ReturnType<typeof entityNavigation>, "find" | "findScript">;
  summary: Pick<ReturnType<typeof registerEntitySummary>, "location">;
};

// Where an entity is made, for a text that is no YAML: a linked folder, or the
// home itself. What cannot be edited has a page with what it is now.
export function entityLocator({ api, files, definitions, summary }: Host) {
  async function onHome(remote: Remote, id: string, valid: () => boolean) {
    if (!/^(?:automation|script)\./.test(id)) return;
    const owner = (await documentOwnership(remote)).get(id);
    if (owner?.source !== "managed" || !valid()) return;
    try {
      const ref = entityReference(id);
      const item = await api.open(remote.home, ref);
      if (!valid()) return;
      const uri = await files.attach(remote.home, ref, item);
      return new Location(uri, new Position(0, 0));
    } catch {
      // Deleted in the meantime, or nothing that Spook can edit.
      return;
    }
  }

  return async (
    remote: Remote,
    data: HomeData,
    entity: Entity,
    valid: () => boolean,
  ) => {
    const { id } = entity;
    const action = await scriptAction(data, id);
    const defined = action
      ? await definitions.findScript(remote, action, valid)
      : await definitions.find(remote, data, id, valid);
    if (!valid()) return;
    if (defined) return defined.current() ? defined.location : undefined;
    const managed = await onHome(remote, id, valid);
    if (valid()) return managed ?? summary.location(remote, entity);
  };
}
