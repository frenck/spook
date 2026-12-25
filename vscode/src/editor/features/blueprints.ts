import { registerMakeBlueprint } from "../blueprints/make/command.ts";
import { registerOwnBlueprint } from "../blueprints/own/command.ts";
import { registerBlueprintPreview } from "../blueprints/preview/command.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerBlueprintLinks } from "../navigation/blueprint/links.ts";
import { studioFolder } from "../operations/home-folder.ts";
import type { registerConfigurationFiles } from "./configuration.ts";
import type { Shared } from "./shared.ts";

// Blueprints: finding one, looking at what it makes, and making one.
export function registerBlueprints(
  {
    context,
    home: { current, away, sameVisit },
    files: { lookup },
    projects,
    linked,
    sources: { resolveSource },
    inStudio,
  }: Shared,
  { folders }: ReturnType<typeof registerConfigurationFiles>,
) {
  registerBlueprintLinks(context, projects, linked.linked, lookup, current);
  const clearPreview = registerBlueprintPreview(context, resolveSource);
  const ownBlueprint = registerOwnBlueprint(context, {
    current,
    away,
    lookup,
    sameVisit,
  });
  const madeBlueprint = registerMakeBlueprint(context, {
    current,
    away,
    lookup,
    resolve: resolveSource,
    sameVisit,
    fileOf: folders.fileOf,
    linked: linked.linked,
    studioFolder: () => studioFolder(current(), !!inStudio),
  });

  const follower: HomeFollower = {
    leave() {
      madeBlueprint.refresh();
      clearPreview();
    },
  };

  return { follower, ownBlueprint };
}
