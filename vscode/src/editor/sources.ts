import type { TextDocument } from "vscode";

import { homeBlueprint } from "./blueprints/preview/source.ts";
import type { CompletionSource, ResolveSource } from "./completion/source.ts";
import type { registerLinkedEditor } from "./configuration/linked-editor.ts";
import type { HomeData } from "./home/home-data.ts";
import type { LiveHome } from "./live-home.ts";
import { isScratch } from "./scratchpad/address.ts";
import { isJinjaFile } from "./templates/source.ts";
import type { DraftFiles } from "./workspace/draft-files.ts";

// What a draft says, and what its own home knows about it. A file comes from
// the configuration it is linked to.
export function draftSources(
  { current, dataFor }: Pick<LiveHome, "current" | "dataFor">,
  lookup: DraftFiles["lookup"],
  linked: Pick<ReturnType<typeof registerLinkedEditor>, "at">,
) {
  let scripts = 0;

  const resolveSource: ResolveSource = async (doc, offset) => {
    if (doc.uri.scheme !== "spook") return linked.at(doc, offset);
    const draft = lookup(doc.uri);
    if (!draft) return;
    const { version } = doc;
    const data = dataFor(doc);
    const remote = current();
    const known = scripts;
    return {
      data,
      readBlueprint: data && remote ? homeBlueprint(remote) : undefined,
      kind: draft.kind,
      text: doc.getText(),
      start: 0,
      current: () =>
        !doc.isClosed &&
        version === doc.version &&
        dataFor(doc) === data &&
        known === scripts &&
        lookup(doc.uri) === draft,
    };
  };

  return {
    resolveSource,
    // The fields of a script changed, and with them every source that calls it.
    scriptsChanged() {
      scripts++;
    },
  };
}

// A scratch is about the home that is connected, whichever that is.
function scratchSource(
  doc: TextDocument,
  home: () => HomeData | undefined,
  samples: CompletionSource["samples"],
): CompletionSource {
  const { version } = doc;
  const data = home();
  return {
    jinja: true,
    text: doc.getText(),
    start: 0,
    data,
    samples,
    current: () => !doc.isClosed && version === doc.version && data === home(),
  };
}

export function templateSources({
  data,
  resolveSource,
  linked,
  samplesOf,
}: {
  data: LiveHome["data"];
  resolveSource: ResolveSource;
  linked: Pick<ReturnType<typeof registerLinkedEditor>, "template">;
  // What the person typing filled in next to a scratch.
  samplesOf(doc: TextDocument): CompletionSource["samples"];
}) {
  const resolveScratch: ResolveSource = async (doc, offset) =>
    isScratch(doc.uri)
      ? scratchSource(doc, data, samplesOf(doc))
      : resolveSource(doc, offset);

  // A .jinja file is a template without YAML around it, so only what knows
  // templates gets to see it.
  const resolveTemplate: ResolveSource = async (doc, offset) =>
    isJinjaFile(doc.uri.path) && !isScratch(doc.uri)
      ? linked.template(doc)
      : resolveScratch(doc, offset);

  return { resolveScratch, resolveTemplate };
}
