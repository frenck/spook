import {
  type Location,
  type QuickPickItem,
  QuickPickItemKind,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import type { XrayReferences } from "../explore/xray/references.ts";
import { notChecked } from "../explore/xray/unread.ts";
import type { SearchFile, SearchResults } from "./home-search.ts";
import { referenceRoles } from "./reference-roles.ts";

type LinkedHit = {
  folder: string;
  path: string;
  location: Location;
  role?: string;
  valid?: (text: string) => Promise<boolean>;
};
type LinkedReferences = {
  hits: LinkedHit[];
  truncated: boolean;
  limited?: boolean;
  failed?: boolean;
};
type FoundReferences = {
  managed: SearchResults;
  linked: LinkedReferences;
  xray: XrayReferences;
};

// Files that changed meanwhile count as not read, like files with an error.
export function readLinked<T extends LinkedReferences & { current(): boolean }>(
  linked: T | undefined,
) {
  return linked?.current()
    ? linked
    : { hits: [], truncated: true, failed: true };
}

type Choice = QuickPickItem & {
  managed?: SearchResults["hits"][number];
  linked?: LinkedHit;
  xray?: XrayReferences["hits"][number];
  again?: boolean;
};

function namedSources({ managed, linked, xray }: Partial<FoundReferences>) {
  return [
    { ...linked, name: t("linked files") },
    { ...managed, name: t("managed YAML") },
    { ...xray, name: "X-ray" },
  ];
}

// No references, nothing readable and an unanswered question are three
// different answers. Only the first says that nothing uses it.
export function nothingFound(
  id: string,
  home: string,
  found: Pick<FoundReferences, "managed"> & Partial<FoundReferences>,
) {
  const { xray } = found;
  const sources = namedSources(found);
  const failed = sources.filter((source) => source.failed);
  if (failed.length)
    return {
      failed: true,
      message: t(
        "Spook could not read everything that can use {0} on {1}. Not read: {2}.",
        id,
        home,
        failed.map(({ name }) => name).join(", "),
      ),
    };

  const partial = sources
    .filter((source) => source.truncated)
    .flatMap((source) =>
      source.name === "X-ray" && xray?.unread?.length
        ? xray.unread
        : [source.name],
    );
  return {
    failed: false,
    message: partial.length
      ? t("Nothing found for {0} in what Spook could read.", id) +
        " " +
        notChecked(partial)
      : t("No references found for {0} on {1}.", id, home),
  };
}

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
  found: FoundReferences,
  inputs?: ReadonlyMap<SearchFile, ReadonlySet<number>>,
): Promise<Choice | undefined> {
  const { managed, linked, xray } = found;
  const rows: Choice[] = [];
  function group(label: string, items: Choice[]) {
    if (items.length)
      rows.push(
        {
          label: label === "X-ray" ? label : t(label),
          kind: QuickPickItemKind.Separator,
        },
        ...items,
      );
  }
  // Keep nearby YAML and template text out of the list.
  group(
    "Linked YAML",
    linked.hits.map((hit) => ({
      label: hit.path,
      description: [
        hit.role && t(hit.role),
        hit.folder,
        t("Line {0}", hit.location.range.start.line + 1),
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
          t(lookup(match.line, match.start) ?? "Mention"),
          file.local ? t("Local draft") : undefined,
          t("Line {0}", match.line + 1),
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
            hit.via && t("Via {0}", hit.via),
            hit.id !== hit.name && hit.id,
          ]
            .filter(Boolean)
            .join(" · "),
          xray: hit,
        })),
    );
  }
  // A list that is full and a source Spook could not read are not the same.
  const sources = namedSources(found);
  const incomplete = sources
    .filter((source) => source.truncated && !source.limited)
    .map(({ name }) => name);
  const partial = [
    ...sources
      .filter((source) => source.limited)
      .map(({ name, hits }) =>
        t("First {0} from {1}", hits?.length ?? 0, name),
      ),
    incomplete.length && t("Partial results"),
    incomplete.join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
  const nothing = nothingFound(id, home, found);
  if (!rows.length) {
    if (!nothing.failed) {
      void window.showInformationMessage(nothing.message);
      return;
    }
    const choice = await window.showWarningMessage(
      nothing.message,
      t("Try Again"),
    );
    return choice ? { label: choice, again: true } : undefined;
  }
  if (nothing.failed)
    rows.unshift({
      label: "$(refresh) " + t("Try Again"),
      description: nothing.message,
      again: true,
    });
  return window.showQuickPick(rows, {
    title: [id, home, partial].filter(Boolean).join(" · "),
    placeHolder: t("Filter by name, file, role or target"),
    matchOnDescription: true,
  });
}
