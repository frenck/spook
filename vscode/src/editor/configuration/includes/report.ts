import { countText, t } from "../../../i18n.ts";
import {
  commands,
  Diagnostic,
  DiagnosticSeverity,
  Location,
  Range,
  window,
  workspace,
  type TextDocument,
  type QuickPickItem,
} from "vscode";
import type { Link, Project } from "../project.ts";
import {
  projectUri,
  type ConfigurationSource,
  type configurationProjects,
} from "../workspace.ts";
import { firstOf } from "../../first-of.ts";
import { affectedFiles } from "./affected.ts";
import type { Finding } from "./audit.ts";

type Site = Finding["locations"][number];

function origin(issue: Finding): Site {
  return { path: issue.source, start: issue.link.start, end: issue.link.end };
}

function related(source: ConfigurationSource, site: Site) {
  const start = source.data.linePos(site.path, site.start);
  const end = source.data.linePos(site.path, site.end);
  if (!start?.line || !end?.line) return [];
  return [
    {
      location: new Location(
        projectUri(source.folder, site.path),
        new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1),
      ),
      message: site.path,
    },
  ];
}

export function includeDiagnostics(
  doc: TextDocument,
  source: ConfigurationSource,
) {
  const result: Diagnostic[] = [];
  for (const link of source.links) {
    const errors = source.data.includeProblems.nested.get(link);
    if (!errors?.length) continue;
    const first = errors[0];
    const diagnostic = new Diagnostic(
      new Range(doc.positionAt(link.start), doc.positionAt(link.end)),
      t("{0} in {1}. {2}", first.label, first.path, first.message),
      DiagnosticSeverity.Error,
    );
    diagnostic.code = "include.invalid";
    diagnostic.relatedInformation = errors.flatMap((error) =>
      related(source, error).map((item) => ({
        ...item,
        message: error.path + " · " + error.message,
      })),
    );
    result.push(diagnostic);
  }
  for (const issue of source.data.findings) {
    const parent = origin(issue);
    const sites = [parent, ...issue.locations];
    for (const site of sites) {
      if (site.path !== source.path) continue;
      const diagnostic = new Diagnostic(
        new Range(doc.positionAt(site.start), doc.positionAt(site.end)),
        site === parent
          ? issue.message +
              " " +
              issue.locations
                .slice(0, 2)
                .map((item) => item.path)
                .join(", ")
          : issue.message,
        DiagnosticSeverity.Warning,
      );
      diagnostic.code = issue.code;
      diagnostic.relatedInformation = sites
        .slice(0, 13)
        .filter((other) => other !== site)
        .slice(0, 12)
        .flatMap((other) => related(source, other));
      result.push(diagnostic);
    }
  }
  return result;
}

export function includeSummary(link: Link, findings: Finding[]) {
  const messages = new Set<string>();
  for (const issue of findings) {
    if (issue.link !== link) continue;
    const files = issue.locations.slice(0, 3).map((site) => site.path);
    if (issue.locations.length > 3) files.push("…");
    messages.add(issue.message + " " + files.join(", "));
  }
  return firstOf([...messages], 3);
}

type Choice = QuickPickItem & { site: Site };
const choiceLimit = 1000;

function choices(data: Project) {
  const items: Choice[] = [];
  const affected = affectedFiles(data);
  let partial = false;
  let limited = false;
  function add(site: Site, message: string, label: string, owner?: string) {
    if (items.length === choiceLimit) {
      limited = true;
      return;
    }
    const context = affected(owner ?? site.path, owner !== undefined);
    partial ||= context.partial;
    const line = data.linePos(site.path, site.start)?.line;
    items.push({
      label,
      description: site.path + (line ? " · " + t("Line {0}", line) : ""),
      detail: message + context.detail,
      site,
    });
  }
  for (const issue of data.includeProblems.local) {
    add(issue, issue.message, "$(error) " + issue.label);
  }
  for (const [path, links] of data.links) {
    for (const link of links)
      if (link.problem)
        add(
          { path, start: link.start, end: link.end },
          link.problem,
          "$(warning) " + link.tag,
        );
  }
  for (const issue of data.findings) {
    const label =
      issue.code === "include.shape"
        ? t("Ignored file")
        : t("Overlapping definitions");
    for (const site of issue.locations)
      add(site, issue.message, "$(warning) " + label, issue.source);
  }
  // The project stops collecting at the same number.
  limited ||= items.length === choiceLimit && data.includeProblems.partial;
  return { items, partial, limited };
}

export function registerIncludeCheck(
  projects: ReturnType<typeof configurationProjects>,
) {
  return commands.registerCommand("spook.checkIncludes", async () => {
    const editor = window.activeTextEditor;
    const source = editor && (await projects.get(editor.document));
    if (!source) {
      void window.showInformationMessage(
        t(
          "Open a Home Assistant configuration file in a trusted folder first.",
        ),
      );
      return;
    }
    if (!source.current() || editor !== window.activeTextEditor) return;
    const { data, folder } = source;
    const { items, partial, limited } = choices(data);
    if (!items.length) {
      if (data.limited)
        void window.showWarningMessage(
          t(
            "Spook reached the scan limit. No include problems found in the files checked.",
          ),
        );
      else
        void window.showInformationMessage(
          countText(
            data.links.size,
            "No include problems found in {1} ({0} YAML file checked).",
            "No include problems found in {1} ({0} YAML files checked).",
            folder.name,
          ),
        );
      return;
    }
    const choice = await window.showQuickPick(items, {
      title: [
        t("Configuration includes"),
        folder.name,
        limited && t("First {0}. There are more.", items.length),
        (data.limited || data.includeProblems.partial || partial) &&
          t("Partial results"),
      ]
        .filter(Boolean)
        .join(" · "),
      placeHolder: t("Choose a problem to open its source"),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!choice || window.activeTextEditor !== editor) return;
    if (!source.current()) {
      void window.showInformationMessage(
        t("The configuration changed. Check includes again."),
      );
      return;
    }
    const { path, start, end } = choice.site;
    try {
      const doc = await workspace.openTextDocument(projectUri(folder, path));
      if (!source.current() || window.activeTextEditor !== editor) return;
      await window.showTextDocument(doc, {
        selection: new Range(doc.positionAt(start), doc.positionAt(end)),
      });
    } catch {
      void window.showWarningMessage(
        t("The included file is no longer available."),
      );
    }
  });
}
