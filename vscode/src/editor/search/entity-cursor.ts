import { type Position, type TextDocument, type Uri, workspace } from "vscode";

import { completionPosition } from "../completion/action-position.ts";
import type { ResolveSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import { dashboardCursor } from "../dashboards/dashboard-position.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { directScript } from "../scripts/identities.ts";
import { entityAt } from "./search-matches.ts";

// Finds the entity under the cursor. Not always the ID that is written there:
// a script is called by its key, and a blueprint decides what an input means.
export function entityCursor(
  lookup: (uri: Uri) => Draft | undefined,
  sources: {
    homeData?: () => HomeData | undefined;
    resolve?: ResolveSource;
    inputEntity?: ResolveInput;
  },
) {
  async function cursorEntity(
    id: string | undefined,
    text: string,
    offset: number,
    dashboard: boolean,
  ) {
    if (!id?.startsWith("script.")) return id;
    const position = (dashboard ? dashboardCursor : completionPosition)(
      text,
      offset,
    );
    if (position?.kind !== "action") return id;
    if (!directScript(id)) return;
    const home = sources.homeData?.();
    if (!home?.supportsScriptIdentities) return id;
    // Without an answer, the entity behind this action is not sure.
    return (await home.scripts().catch(() => undefined))?.entity(id);
  }

  async function managedCursor(
    doc: TextDocument,
    position: Position,
    active: () => boolean,
  ) {
    const text = doc.getText();
    const offset = doc.offsetAt(position);
    if (text.includes("use_blueprint")) {
      const use = instance(text);
      // An unfinished instance cannot safely distinguish text from entities.
      if (!use && /["']?use_blueprint["']?\s*:/.test(text)) return;
      if (
        use?.inputStart !== undefined &&
        use.inputEnd !== undefined &&
        offset >= use.inputStart &&
        offset <= use.inputEnd
      ) {
        if (!sources.resolve || !sources.inputEntity || !workspace.isTrusted)
          return;
        // Without the blueprint, nothing tells whether an input holds an entity.
        const source = await sources
          .resolve(doc, offset)
          .catch(() => undefined);
        if (!source?.data) return;
        const valid = () => active() && workspace.isTrusted && source.current();
        if (!valid()) return;
        const id = await sources
          .inputEntity(doc, position, source, valid)
          .catch(() => undefined);
        return { id, valid };
      }
    }
    return {
      id: await cursorEntity(
        entityAt(text, offset),
        text,
        offset,
        lookup(doc.uri)?.kind === "dashboard",
      ),
      valid: active,
    };
  }

  return { cursorEntity, managedCursor };
}
