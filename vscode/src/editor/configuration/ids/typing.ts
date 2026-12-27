import { workspace } from "vscode";
import { isMap } from "yaml";

import type { EnterHelp } from "../../yaml/typing/after-enter.ts";
import type { OwnChanges } from "../../yaml/typing/own-changes.ts";
import type { ConfigurationProjects } from "../workspace.ts";
import { isWithoutId } from "./missing.ts";
import { newId } from "./new-id.ts";
import { newAutomation, ownPlace } from "./places.ts";
import { provenPlaces } from "./proof.ts";

// Gives an automation its ID once its first line is there. What has more lines
// already, somebody wrote earlier, and that stays as it is.
export function givesIds(
  projects: Pick<ConfigurationProjects, "get">,
  own: OwnChanges,
): EnterHelp {
  return ({ doc, line }) => {
    if (doc.uri.scheme === "spook" || !/^ *- +\w+:/.test(doc.lineAt(line).text))
      return;
    if (
      !workspace.getConfiguration("spook.typing", doc.uri).get("newLines", true)
    )
      return;

    return async () => {
      const source = await projects.get(doc);
      if (!source?.current()) return;

      const area = source.data.area(source.path);
      const start = doc.offsetAt(doc.lineAt(line).range.start);
      const owner = area && newAutomation(doc, start, area);
      if (!owner || !isMap(owner.node) || owner.node.has(owner.key)) return;
      const place = ownPlace(doc, owner, newId());
      if (!place || own.undone(doc, place.edit)) return;
      if (!provenPlaces(doc, [place]).length) return;
      if (!(await isWithoutId(source, owner.node))) return;
      return { help: "id", edits: [place.edit] };
    };
  };
}
