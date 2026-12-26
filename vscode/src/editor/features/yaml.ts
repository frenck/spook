import { registerRecipes } from "../automations/recipe-editor.ts";
import type { HomeFollower } from "../live-home.ts";
import { forgetTokens } from "../yaml/tokens.ts";
import { registerYamlEditor } from "../yaml/yaml-editor.ts";
import type { Shared } from "./shared.ts";

// What happens in a home without making a template right or wrong.
const besideTemplates = new Set([
  "lovelace_updated",
  "panels_updated",
  "repairs_issue_registry_updated",
]);

// YAML itself: what is wrong with it, its colors and its icons, and a start for
// what is not written yet.
export function registerYaml({
  context,
  home: { dataFor },
  files: { lookup },
  projects,
  linked,
  filesChanged,
  sources: { resolveSource, scriptsChanged },
}: Shared) {
  registerRecipes(context, async (doc, forId) => {
    const draft = lookup(doc.uri);
    const source = draft ? undefined : await projects.get(doc);
    if (source && !source.current()) return;
    const kind = draft?.kind ?? source?.data.domain(source.path);
    if (kind === "automation" || kind === "script")
      return {
        type: kind,
        single: !!draft || source?.data.area(source.path) === "script:named",
      };
    if (source && (!kind || (forId && kind === "template"))) {
      const area = source.data.area(source.path);
      if (kind === "template" && area !== "template") return;
      if (!forId && area === "scene") return;
      return {
        type: "package",
        single: false,
        file: area ? { area, path: source.path } : undefined,
      };
    }
  });
  const yaml = registerYamlEditor(
    context,
    lookup,
    dataFor,
    resolveSource,
    linked.forValidation,
    projects,
    scriptsChanged,
  );
  filesChanged.event(yaml.refreshConfiguration);

  const follower: HomeFollower = {
    leave: () => forgetTokens(),
    homeChanged: ({ remote }) => yaml.changeHome(remote),
    homeStarted() {
      yaml.forgetTemplateAnswers();
      yaml.refreshActions();
    },
    heard(type) {
      if (!besideTemplates.has(type)) yaml.forgetTemplateAnswers();
      if (type === "service_registered" || type === "service_removed")
        yaml.refreshActions();
      if (type === "entity_registry_updated") yaml.refreshVisible();
    },
    saved(script) {
      yaml.forgetTemplateAnswers();
      if (script) yaml.refreshActions();
    },
  };

  return { follower, yaml };
}
