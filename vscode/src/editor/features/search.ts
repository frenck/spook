import type { Remote } from "../../connection/session.ts";
import { managedInputTarget } from "../blueprints/input-target.ts";
import { draftRoutes } from "../dashboards/dashboard-navigation.ts";
import { sourceEntity } from "../explore/entity-at.ts";
import type { HomeFollower } from "../live-home.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { impactLocations } from "../search/impact-locations.ts";
import { registerSearch } from "../search/search-editor.ts";
import { registerReplacement } from "../targets/refactor/command.ts";
import type { registerConfigurationFiles } from "./configuration.ts";
import type { registerExplore } from "./explore.ts";
import type { Shared } from "./shared.ts";
import type { registerTargets } from "./targets.ts";

type Groups = {
  targets: ReturnType<typeof registerTargets>;
  configuration: ReturnType<typeof registerConfigurationFiles>;
};

// The entity that an input of a blueprint is filled in with.
const inputEntity: ResolveInput = async (doc, position, source, valid) => {
  if (doc.uri.scheme === "spook") {
    const target = await managedInputTarget(doc, position, source, valid);
    return target?.kind === "entity" ? target.id : undefined;
  }
  if (source.blueprintInput && valid())
    return sourceEntity(source, doc.offsetAt(position) - source.start);
};

// Where something is used, in the home and in the files, and replacing it there.
export function registerSearching(
  {
    context,
    home: { current, data },
    files,
    projects,
    linked,
    opening: { openReference },
    sources: { resolveSource },
  }: Shared,
  { targets, configuration }: Groups,
  explore: () => ReturnType<typeof registerExplore>,
) {
  async function inspectConsumer(
    remote: Remote,
    id: string,
    kind: "dashboard" | "entity",
  ) {
    if (kind === "dashboard") await openReference(remote, { kind, id });
    else await explore().entities.inspectReference(remote, id);
  }

  const routes = draftRoutes(files);
  const impact = impactLocations(context, current, inspectConsumer);
  const search = registerSearch(
    context,
    current,
    files.lookup,
    () => data()?.entities(),
    files.referenceUri,
    {
      files,
      linked,
      homeData: data,
      resolve: resolveSource,
      inputEntity,
      blueprints: async (kind) => data()?.blueprints(kind) ?? [],
      selected: (node) => explore().selectedEntity(node),
      inspect: inspectConsumer,
      impact: impact.locations,
      fileOf: configuration.folders.fileOf,
    },
  );
  const clearReplacements = registerReplacement(context, {
    current,
    targets: targets.targets,
    projects,
    linked: linked.linked,
    openFiles: search.openFiles,
    files,
  });
  context.subscriptions.push(routes);

  const follower: HomeFollower = {
    leave: () => impact.clear(),
    changeHome: () => clearReplacements(),
  };

  return { follower, search, routes, inputEntity };
}
