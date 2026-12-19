import type { ExtensionContext, TextDocument } from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { HomeData } from "../home/home-data.ts";
import { registerBindings } from "./binding.ts";
import { linkedData } from "./linked-data.ts";
import { sections } from "./sections.ts";
import { registerConfigurationChecks } from "./target-checks.ts";
import type { configurationProjects } from "./workspace.ts";

export function registerLinkedEditor(
  context: ExtensionContext,
  projects: ReturnType<typeof configurationProjects>,
  current: () => Remote | undefined,
  select: () => Promise<Remote | undefined>,
) {
  let data: HomeData | undefined;
  const linked = registerBindings(context, projects, current, select, () =>
    refresh(),
  );
  const parsed = new WeakMap<
    TextDocument,
    {
      version: number;
      domain?: string;
      sections: ReturnType<typeof sections>;
    }
  >();

  async function resolve(doc: TextDocument) {
    const home = data;
    if (!home || doc.uri.scheme === "spook") return;
    const source = await projects.get(doc);
    if (!source || home !== data || !linked(source)) return;
    const domain = source.data.domain(source.path);
    let entry = parsed.get(doc);
    if (!entry || entry.version !== doc.version || entry.domain !== domain) {
      entry = {
        version: doc.version,
        domain,
        sections: sections(doc.getText(), domain),
      };
      parsed.set(doc, entry);
    }
    return {
      data: home,
      sections: entry.sections,
      current: () => home === data && linked(source),
    };
  }
  const refresh = registerConfigurationChecks(context, resolve);
  const at: ResolveSource = async (doc, offset) => {
    const result = await resolve(doc);
    if (!result || !result.current()) return;
    const { data, current, sections } = result;
    const section = sections.find(
      ({ start, end }) => offset >= start && offset <= end,
    );
    // Jinja is also useful outside automation and script sections.
    return { data, current, ...(section ?? { text: doc.getText(), start: 0 }) };
  };
  return {
    at,
    refresh,
    changeHome(home?: HomeData) {
      data = home && linkedData(home);
      refresh();
    },
  };
}
