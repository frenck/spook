import { localScriptFields, localScriptNames } from "./script-field.ts";
import { inBlueprintInput } from "./blueprints/input-hover.ts";
import { templateFlows } from "./template-flows.ts";
import { templateSource } from "../variables/template-scope.ts";
import { flowContext } from "./package-scope.ts";
import { linkedSource } from "./source/linked-source.ts";
import { workspace, type ExtensionContext, type TextDocument } from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  linkedReferences,
  showConfigurationReferences,
} from "../navigation/configuration-references.ts";
import { registerBindings } from "./binding.ts";
import { linkedData } from "./linked-data.ts";
import { documentSections } from "./sections.ts";
import type { configurationProjects } from "./workspace.ts";

export function registerLinkedEditor(
  context: ExtensionContext,
  projects: ReturnType<typeof configurationProjects>,
  current: () => Remote | undefined,
  select: () => Promise<Remote | undefined>,
  changed: () => void,
  connectLinked: (home: string) => Promise<Remote | undefined>,
) {
  let data: HomeData | undefined;
  const binding = registerBindings(
    context,
    projects,
    current,
    select,
    changed,
    connectLinked,
  );

  async function localSource(doc: TextDocument) {
    if (doc.uri.scheme === "spook") return;
    const source = await projects.get(doc);
    if (!source || !source.current()) return;
    const domain = source.data.domain(source.path);
    const home = data && binding.matches(source) ? data : undefined;
    return {
      data: home,
      inInput: (offset: number) => inBlueprintInput(source, offset),
      project: source,
      readBlueprint: source.data.readBlueprint,
      domain,
      dashboard: source.data.area(source.path) === "dashboard",
      dashboardThemes: source.data.dashboardThemes?.themes,
      dashboardRoutes: source.data.dashboardRoutes,
      dashboardOverrides: source.data.dashboardOverrides,
      documentEntities: () => source.data.documentEntities(source.path),
      blueprintEntities: () => source.data.blueprintEntities(source.path),
      sections: documentSections(doc, flowContext(source)),
      authoringArea: source.data.area(source.path),
      current: () =>
        source.current() &&
        (!home || (home === data && binding.matches(source))),
    };
  }
  async function resolve(doc: TextDocument) {
    if (!data) return;
    const source = await localSource(doc);
    if (source?.data && source.current())
      return {
        ...source,
        data: source.data,
        sections: [
          ...source.sections,
          ...templateFlows(doc, source.authoringArea),
        ],
      };
  }
  const at: ResolveSource = async (doc, offset) => {
    const result = await localSource(doc);
    if (!result || !result.current()) return;
    const { data, current, sections } = result;
    const section = sections.find(
      ({ start, end }) => offset >= start && offset <= end,
    );
    if (result.dashboard)
      return {
        kind: "dashboard",
        dashboardThemes: result.dashboardThemes,
        dashboardRoutes: result.dashboardRoutes,
        dashboardOverrides: result.dashboardOverrides,
        text: doc.getText(),
        start: 0,
        data,
        current,
      };
    if (
      !section &&
      !data &&
      !["package", "packages", "template", "root", "homeassistant"].includes(
        result.authoringArea ?? "",
      )
    )
      return;
    const project = result.project;
    const offline =
      section &&
      !data &&
      !project.data.limited &&
      project.data.parents(project.path).length <= 1;
    // Jinja is also useful outside automation and script sections.
    return {
      data,
      current,
      documentEntities: result.documentEntities,
      blueprintEntities: result.blueprintEntities,
      blueprintInput: result.inInput(offset),
      readBlueprint: result.readBlueprint,
      ...(offline && {
        localScripts: () => localScriptNames(project.data),
        readScript: (action: string) =>
          localScriptFields(project.data, project.path, doc.getText(), action),
      }),
      ...(section ?? templateSource(doc, result.authoringArea, offset)),
    };
  };
  return {
    at,
    linked: binding.linked,
    source: linkedSource(projects, binding.linked, current),
    resolve,
    hasFolders: () => !!workspace.workspaceFolders?.some(binding.linked),
    collectReferences: (remote: Remote, id: string, roles = false) =>
      linkedReferences(
        projects,
        binding.linked,
        id,
        () => current() === remote,
        roles,
      ),
    references: (remote: Remote, id: string) =>
      showConfigurationReferences(
        projects,
        binding.linked,
        id,
        () => current() === remote,
      ),
    refreshStatus: binding.refresh,
    configurationCreated: binding.configurationCreated,
    changeHome(home?: HomeData) {
      data = home && linkedData(home);
      void binding.refresh();
    },
  };
}
