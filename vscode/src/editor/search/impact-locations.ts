import { t } from "../../i18n.ts";
import {
  CodeLens,
  commands,
  EventEmitter,
  languages,
  Location,
  Range,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { xrayReferences } from "../explore/xray/references.ts";
import { compact } from "../hover/hover-card.ts";

type Hit = Awaited<ReturnType<typeof xrayReferences>>["hits"][number];
type Report = {
  remote: Remote;
  uri: Uri;
  text: string;
  hits: Hit[];
  linked: boolean;
};

const scheme = "spook-impact";
const inspectCommand = "spook.inspectImpactReference";

export function impactLocations(
  context: ExtensionContext,
  current: () => Remote | undefined,
  inspect: (remote: Remote, id: string, kind: Hit["kind"]) => Promise<void>,
) {
  // Native references need real ranges. A snapshot of the saved relationships
  // avoids inventing source positions in a draft or an indirect target.
  const reports = new Map<string, Report>();
  const changed = new EventEmitter<Uri>();
  const lenses = new EventEmitter<void>();
  function clear(linkedOnly = false) {
    for (const [key, report] of reports) {
      if (linkedOnly && !report.linked) continue;
      reports.delete(key);
      changed.fire(report.uri);
    }
    lenses.fire();
  }
  function lookup(key: string) {
    const report = reports.get(key);
    if (report && report.remote === current() && workspace.isTrusted)
      return report;
  }
  context.subscriptions.push(
    { dispose: () => clear() },
    changed,
    lenses,
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.references.includeManaged"))
        clear(true);
    }),
    workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => lookup(uri.toString())?.text ?? "",
    }),
    languages.registerCodeLensProvider(
      { scheme },
      {
        onDidChangeCodeLenses: lenses.event,
        provideCodeLenses(doc) {
          const key = doc.uri.toString();
          return (
            lookup(key)?.hits.map(
              (hit, index) =>
                new CodeLens(new Range(index + 2, 0, index + 2, 0), {
                  title:
                    hit.kind === "dashboard"
                      ? t("Open Dashboard")
                      : t("Inspect Entity"),
                  command: inspectCommand,
                  arguments: [key, index],
                }),
            ) ?? []
          );
        },
      },
    ),
    commands.registerCommand(
      inspectCommand,
      async (key: string, index: number) => {
        const report = lookup(key);
        const hit = Number.isSafeInteger(index) && report?.hits[index];
        if (
          report &&
          hit &&
          window.activeTextEditor?.document.uri.toString() === key
        )
          await inspect(report.remote, hit.id, hit.kind);
      },
    ),
  );

  function locations(remote: Remote, id: string, hits: Hit[], linked: boolean) {
    const result: Location[] = [];
    if (!hits.length || current() !== remote || !workspace.isTrusted)
      return result;
    const groups = new Map<string, Hit[]>();
    for (const hit of hits) {
      const group = hit.possible ? "Possible" : hit.via ? "Indirect" : "Direct";
      const entries = groups.get(group) ?? [];
      entries.push(hit);
      groups.set(group, entries);
    }
    const open = new Set(
      workspace.textDocuments.map((doc) => doc.uri.toString()),
    );
    for (const [group, entries] of groups) {
      const lines = entries.map((hit) =>
        [
          hit.role,
          hit.id,
          hit.name !== hit.id && compact(hit.name, 120),
          hit.via && t("Via {0}", compact(hit.via, 200)),
        ]
          .filter(Boolean)
          .join(" · "),
      );
      const text = [
        t("Saved X-ray snapshot") + " · " + id + " · " + t(group),
        "",
        ...lines,
      ].join("\n");
      const previous = [...reports.values()].find(
        (report) =>
          report.remote === remote &&
          report.linked === linked &&
          report.text === text,
      );
      const uri =
        previous?.uri ??
        Uri.from({
          scheme,
          authority: crypto.randomUUID(),
          path: "/X-ray · " + t(group) + ".txt",
        });
      if (previous) reports.delete(uri.toString());
      if (reports.size >= 32) {
        const oldest = [...reports.keys()].find((key) => !open.has(key));
        if (!oldest) return result;
        reports.delete(oldest);
      }
      reports.set(uri.toString(), { uri, remote, linked, text, hits: entries });
      lines.forEach((line, i) =>
        result.push(new Location(uri, new Range(i + 2, 0, i + 2, line.length))),
      );
    }
    return result;
  }
  return { clear, locations };
}
