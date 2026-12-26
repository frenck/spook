import type { TextDocument } from "vscode";

import type { registerLinkedEditor } from "../../configuration/linked-editor.ts";
import type { configurationProjects } from "../../configuration/workspace.ts";
import type { Draft } from "../../drafts/draft.ts";
import { definitionAt } from "../../runs/debug/counterpart.ts";
import { draftTitle } from "../../workspace/changes/title.ts";
import type { Item } from "./ignored.ts";

export type NamedItem = Item & { name: () => string };

export function draftItem(draft: Draft): NamedItem | undefined {
  const { kind, key, ref } = draft;
  // What the home does not have yet, no rule has looked at.
  if (kind === "scene" || draft.isNew) return;
  return { kind, key, name: () => draftTitle(draft.text, kind) ?? ref.id };
}

type Host = {
  projects: Pick<ReturnType<typeof configurationProjects>, "get">;
  linked: ReturnType<typeof registerLinkedEditor>["resolve"];
};

// Which item of the home each place in a linked file is about. Only what has an
// ID that nothing else in the folder has, in a folder that was read whole. Of
// anything else there is no telling, and then its lines stay.
export async function fileItems(
  { projects, linked }: Host,
  doc: TextDocument,
): Promise<((offset: number) => NamedItem | undefined) | undefined> {
  const source = await linked(doc);
  const project = source && (await projects.get(doc));
  if (!project || !source.current() || !project.current()) return;
  const { data, path } = project;
  if (data.limited) return () => undefined;

  if (source.dashboard) {
    const key = data.dashboardId(path);
    return () =>
      key ? { kind: "dashboard", key, name: () => key } : undefined;
  }
  return (offset) => {
    const { line } = doc.positionAt(offset);
    const { found, problem } = definitionAt(data.symbols, path, offset, line);
    if (problem) return;
    const { kind, id, name } = found;
    return {
      kind,
      key: kind === "script" ? id.slice("script.".length) : id,
      name: () => name,
    };
  };
}
