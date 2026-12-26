import { instance } from "../../configuration/blueprints/inputs.ts";
import { blueprintDomain } from "../../configuration/paths.ts";
import type { DocumentKind } from "../../drafts/draft.ts";

type Project = {
  current(): boolean;
  data: { isBlueprint(path: string): Promise<boolean> };
};

// The same home may have several linked checkouts. Never choose between
// identical blueprint paths by workspace order.
export async function blueprintSource<T>(
  kind: DocumentKind,
  text: string,
  folders: readonly T[],
  load: (folder: T) => Promise<Project | undefined>,
) {
  if (
    kind === "dashboard" ||
    !folders.length ||
    !text.includes("use_blueprint")
  )
    return;
  const use = instance(text);
  if (!use) return;
  const path = `blueprints/${kind}/${use.path}`;
  if (blueprintDomain(path) !== kind) return;
  // With one folder that cannot be read, it is not sure which one has the file.
  const candidates = await Promise.all(
    folders.map(async (folder) => {
      const project = await load(folder);
      if (!project) return;
      return { folder, project, found: await project.data.isBlueprint(path) };
    }),
  ).catch(() => undefined);
  if (!candidates) return;
  const current = () => candidates.every((item) => item?.project.current());
  const matches = candidates.filter((item) => item?.found);
  if (!current() || matches.length !== 1 || !matches[0]) return;
  return {
    folder: matches[0].folder,
    path,
    start: use.start,
    end: use.end,
    current,
  };
}
