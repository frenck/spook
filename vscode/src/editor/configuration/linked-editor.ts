import { localScriptFields } from "./script-field.ts";
import { inBlueprintInput } from "./blueprints/input-hover.ts";
import { templateFlows } from "./template-flows.ts";
import { templateSource } from "../variables/template-scope.ts";
import { flowContext } from "./package-scope.ts";
import { workspaceHome } from "../workspace/home-workspace.ts";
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
    workspaceHome(context, "spook-config"),
  );

  async function localSource(doc: TextDocument) {
    if (doc.uri.scheme === "spook") return;
    const source = await projects.get(doc);
    if (!source || !source.current()) return;
    const domain = source.data.domain(source.path);
    const home = data && binding.matches(source) ? data : undefined;
    const dashboard = source.data.area(source.path) === "dashboard";
    const offline =
      !home &&
      !dashboard &&
      !source.data.limited &&
      source.data.parents(source.path).length <= 1;
    return {
      data: home,
      readScript: offline
        ? (action: string) =>
            localScriptFields(source.data, source.path, doc.getText(), action)
        : undefined,
      inInput: (offset: number) => inBlueprintInput(source, offset),
      readBlueprint: source.data.readBlueprint,
      domain,
      dashboard,
      dashboardThemes: source.data.dashboardThemes?.themes,
      dashboardRoutes: source.data.dashboardRoutes,
      dashboardOverrides: source.data.dashboardOverrides,
      documentEntities: () => source.data.documentEntities(source.path),
      blueprintEntities: () => source.data.blueprintEntities(source.path),
      sections: documentSections(doc, flowContext(source)),
      authoringArea: source.data.area(source.path),
      current: () =>
        source.current() &&
        home === (data && binding.matches(source) ? data : undefined),
    };
  }
  async function forValidation(doc: TextDocument) {
    const source = await localSource(doc);
    if (!source?.current()) return;
    if (!source.data) return source;
    return {
      ...source,
      sections: [
        ...source.sections,
        ...templateFlows(doc, source.authoringArea),
      ],
    };
  }
  async function resolve(doc: TextDocument) {
    if (!data) return;
    const source = await forValidation(doc);
    if (source?.data && source.current())
      return { ...source, data: source.data };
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
    // Jinja is also useful outside automation and script sections.
    return {
      data,
      current,
      documentEntities: result.documentEntities,
      blueprintEntities: result.blueprintEntities,
      blueprintInput: result.inInput(offset),
      readBlueprint: result.readBlueprint,
      ...(section && result.readScript && { readScript: result.readScript }),
      ...(section ?? templateSource(doc, result.authoringArea, offset)),
    };
  };
  // A file with macros is about whatever home its folder is linked to.
  function template(doc: TextDocument) {
    const folder = workspace.getWorkspaceFolder(doc.uri);
    const { version } = doc;
    const home = folder && binding.linked(folder) ? data : undefined;
    return {
      jinja: true,
      text: doc.getText(),
      start: 0,
      data: home,
      current: () =>
        !doc.isClosed &&
        version === doc.version &&
        home === (folder && binding.linked(folder) ? data : undefined),
    };
  }
  return {
    at,
    template,
    linked: binding.linked,
    source: linkedSource(projects, binding.linked, current),
    resolve,
    forValidation,
    hasFolders: () => !!workspace.workspaceFolders?.some(binding.linked),
    collectReferences: (remote: Remote, id: string, roles = false) =>
      linkedReferences(
        projects,
        binding.linked,
        id,
        () => current() === remote,
        roles,
        async () => data,
      ),
    references: (remote: Remote, id: string) =>
      showConfigurationReferences(
        projects,
        binding.linked,
        id,
        () => current() === remote,
        async () => data,
      ),
    refreshStatus: binding.refresh,
    configurationCreated: binding.configurationCreated,
    activeConfiguration: binding.activeConfiguration,
    activeDashboard: binding.activeDashboard,
    updateTopics: binding.updateTopics,
    activeTopics: binding.activeTopics,
    changeHome(home?: HomeData) {
      data = home && linkedData(home);
      void binding.refresh();
    },
  };
}
