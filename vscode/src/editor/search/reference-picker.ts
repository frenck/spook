import {
  QuickPickItemKind,
  window,
  type QuickPickItem,
  type Location,
} from "vscode";
import type { xrayReferences } from "../explore/xray/references.ts";
import type { SearchResults, SearchFile } from "./home-search.ts";
import { referenceRoles } from "./reference-roles.ts";

type LinkedHit = {
  folder: string;
  path: string;
  location: Location;
  role?: string;
  valid?: (text: string) => Promise<boolean>;
};
type Impact = Awaited<ReturnType<typeof xrayReferences>>;
type Choice = QuickPickItem & {
  managed?: SearchResults["hits"][number];
  linked?: LinkedHit;
  xray?: Impact["hits"][number];
};

function roleLookup(
  file: SearchFile,
  id: string,
  inputs?: ReadonlySet<number>,
) {
  const roles = referenceRoles(file.text, file.ref.kind, id);
  if (inputs) for (const start of inputs) roles.set(start, "Blueprint input");
  const starts = [0];
  for (
    let i = file.text.indexOf("\n");
    i >= 0;
    i = file.text.indexOf("\n", i + 1)
  )
    starts.push(i + 1);
  return (line: number, column: number) => roles.get(starts[line] + column);
}

export async function pickReference(
  home: string,
  id: string,
  managed: SearchResults,
  linked: { hits: LinkedHit[]; truncated: boolean },
  xray: Impact,
  inputs?: ReadonlyMap<SearchFile, ReadonlySet<number>>,
) {
  const rows: Choice[] = [];
  function group(label: string, items: Choice[]) {
    if (items.length)
      rows.push({ label, kind: QuickPickItemKind.Separator }, ...items);
  }
  // Keep nearby YAML and template text out of the list.
  group(
    "Linked YAML",
    linked.hits.map((hit) => ({
      label: hit.path,
      description: [
        hit.role,
        hit.folder,
        "Line " + (hit.location.range.start.line + 1),
      ]
        .filter(Boolean)
        .join(" · "),
      linked: hit,
    })),
  );
  let previous: SearchFile | undefined;
  let lookup: ReturnType<typeof roleLookup>;
  group(
    "Managed YAML",
    managed.hits.map((hit) => {
      const { file, match } = hit;
      if (previous !== file) {
        previous = file;
        lookup = roleLookup(file, id, inputs?.get(file));
      }
      return {
        label: file.ref.id,
        description: [
          lookup(match.line, match.start) ?? "Mention",
          file.local ? "Local draft" : undefined,
          "Line " + (match.line + 1),
        ]
          .filter(Boolean)
          .join(" · "),
        managed: hit,
      };
    }),
  );
  for (const label of ["X-ray", "Indirect", "Possible"]) {
    group(
      label,
      xray.hits
        .filter(
          (hit) =>
            (hit.possible ? "Possible" : hit.via ? "Indirect" : "X-ray") ===
            label,
        )
        .map((hit) => ({
          label: hit.name || hit.id,
          description: [
            hit.role,
            hit.via && "Via " + hit.via,
            hit.id !== hit.name && hit.id,
          ]
            .filter(Boolean)
            .join(" · "),
          xray: hit,
        })),
    );
  }
  const incomplete = [
    linked.truncated && "linked files",
    managed.truncated && "managed YAML",
    xray.truncated && "X-ray",
  ].filter(Boolean);
  const partial = incomplete.length
    ? "Partial results · " + incomplete.join(", ")
    : "";
  if (!rows.length) {
    void window.showInformationMessage(
      "No references found for " +
        id +
        " on " +
        home +
        "." +
        (partial ? " " + partial : ""),
    );
    return;
  }
  return window.showQuickPick(rows, {
    title: [id, home, partial].filter(Boolean).join(" · "),
    placeHolder: "Filter by name, file, role or target",
    matchOnDescription: true,
  });
}
