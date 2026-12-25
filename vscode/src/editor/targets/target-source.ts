import type { Diagnostic, TextDocument, Uri } from "vscode";

import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { cachedAnalysis, type Section } from "../configuration/sections.ts";
import type { DocumentKind, Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { sortedProblems } from "../validation/calm/calm-problems.ts";
import { missingIn } from "./ignore/missing.ts";
import {
  configurationTargets,
  type TargetReference,
  targetReferences,
} from "./target-references.ts";
import type { TargetDocument } from "./target-repairs.ts";
import {
  configurationTemplates,
  templateEntityReferences,
} from "./template-references.ts";

export type TargetSource = {
  kind: TargetDocument;
  data: HomeData;
  refs: TargetReference[];
  templates?: TargetReference[];
  // The automations and scripts in a linked file.
  sections?: Section[];
  // Ignored in this home. It is still missing.
  ignored?: (ref: Pick<TargetReference, "kind" | "id">) => boolean;
  current: () => boolean;
  busy?: () => boolean;
};

// Every hover, check and light bulb on the same text asks for these.
const targetsIn = cachedAnalysis((doc, kind) =>
  targetReferences(doc.getText(), kind as DocumentKind),
);
const templatesIn = cachedAnalysis((doc, kind) =>
  kind === "automation" || kind === "script"
    ? templateEntityReferences(doc.getText(), kind)
    : [],
);

// A file can hold many automations. What still has a warning in one of them
// is not called ignored.
function isIgnored(
  uri: Uri,
  { kind, id }: Pick<TargetReference, "kind" | "id">,
) {
  const about = (item: Diagnostic) => {
    const missing = missingIn(item);
    return missing?.finds === kind && missing.id === id;
  };
  const { shown, quiet } = sortedProblems(uri);
  return quiet.some(about) && !shown.some(about);
}

// What the targets in a document are, and of which home.
export function targetSources(
  lookup: (uri: Uri) => Draft | undefined,
  dataFor: (doc: TextDocument) => HomeData | undefined,
  linked: ReturnType<typeof registerLinkedEditor>["resolve"],
) {
  // Not every caller needs the references, and finding them reads all of the
  // text.
  return async (doc: TextDocument) => {
    const ignored = (ref: Pick<TargetReference, "kind" | "id">) =>
      isIgnored(doc.uri, ref);
    if (doc.uri.scheme !== "spook") {
      const source = await linked(doc);
      if (!source?.data.supportsTargets || !source.current()) return;
      return {
        data: source.data,
        ignored,
        current: source.current,
        kind: source.dashboard
          ? ("dashboard" as const)
          : { domain: source.domain },
        sections: source.sections,
        get templates() {
          return source.dashboard
            ? []
            : configurationTemplates(source.sections);
        },
        get refs() {
          return source.dashboard
            ? targetsIn(doc, "dashboard")
            : configurationTargets(source.sections);
        },
      };
    }
    const draft = lookup(doc.uri);
    const data = dataFor(doc);
    if (!draft || doc.isClosed || !data?.supportsTargets) return;
    const version = doc.version;
    return {
      data,
      ignored,
      kind: draft.kind,
      get templates() {
        return templatesIn(doc, draft.kind);
      },
      get refs() {
        return targetsIn(doc, draft.kind);
      },
      busy: () => draft.busy || !!draft.accessIssue,
      current: () =>
        !doc.isClosed &&
        version === doc.version &&
        dataFor(doc) === data &&
        lookup(doc.uri) === draft,
    };
  };
}
