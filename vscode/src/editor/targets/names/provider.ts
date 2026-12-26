import {
  type CancellationToken,
  Disposable,
  EventEmitter,
  Hover,
  InlayHint,
  languages,
  type MarkdownString,
  type TextDocument,
  workspace,
} from "vscode";

import type { Away } from "../../../connection/away.ts";
import { yamlSelector } from "../../completion/source.ts";
import { configurationYaml } from "../../configuration/sections.ts";
import type { LineEnds } from "../../live/line-ends.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { type TargetCounter, targetCounter } from "../reach/count.ts";
import type { registerTargetProblems } from "../target-problems.ts";
import type { TargetReference } from "../target-references.ts";
import { reachedCard } from "./card.ts";
import { followed } from "./follow.ts";
import { nameHints } from "./hints.ts";

type Resolve = ReturnType<typeof registerTargetProblems>["resolve"];

// What a home said about the targets of a document. It stays while there is no
// home to ask, and while a line is not finished.
type HomeReading = {
  version: number;
  round: number;
  references: TargetReference[];
  registry: TargetCounter["registry"];
  count?: TargetCounter["count"];
  explains: boolean;
};

// Home Assistant tells what a target of an automation or script includes, and
// nothing about a dashboard.
const listed = (
  doc: TextDocument,
  seen: HomeReading,
  { start }: TargetReference,
) =>
  seen.explains
    ? { uri: doc.uri.toString(), version: doc.version, offset: start }
    : undefined;

const wanted = (doc: TextDocument) =>
  workspace.getConfiguration("spook.yaml", doc.uri).get("showNames", true);

// A device ID is a row of random letters. Show whose it is next to it, and how
// many entities a target gets to.
export function registerTargetNames(
  resolve: Resolve,
  ends: LineEnds,
  away: () => Away | undefined,
) {
  const changed = new EventEmitter<void>();
  let round = 0;
  let documents = new WeakMap<TextDocument, HomeReading>();
  ends.onDidChange("name", () => changed.fire());

  async function look(
    doc: TextDocument,
    token: CancellationToken,
  ): Promise<HomeReading | undefined> {
    const { version } = doc;
    const asked = round;
    const before = documents.get(doc);
    if (before?.version === version && before.round === asked) return before;

    const source = await resolve(doc);
    if (token.isCancellationRequested) return;
    if (
      !source?.current() ||
      (documents.has(doc) && configurationYaml(doc).errors.length)
    )
      return documents.get(doc);

    const { data, refs: references } = source;
    const home = await targetCounter(data, references).catch(() => undefined);
    const registry = home?.registry ?? (await data.targets());
    if (token.isCancellationRequested) return;
    if (
      !registry ||
      !source.current() ||
      asked !== round ||
      (!home && documents.has(doc))
    )
      return documents.get(doc);

    const next: HomeReading = {
      version,
      // The home gave the names and no more. Ask for the rest the next time.
      round: home ? asked : -1,
      references,
      registry,
      count: home?.count,
      explains: source.kind !== "dashboard",
    };
    documents.set(doc, next);
    return next;
  }

  const behind = new WeakMap<InlayHint, () => MarkdownString>();
  const provider = languages.registerInlayHintsProvider(yamlSelector, {
    onDidChangeInlayHints: changed.event,
    async provideInlayHints(doc, range, token) {
      if (!wanted(doc)) return;
      const seen = await look(doc, token);
      if (!seen || token.isCancellationRequested) return;

      const from = doc.offsetAt(range.start);
      const to = doc.offsetAt(range.end);
      const text = doc.getText();
      const { references, registry, count } = seen;
      const hints: InlayHint[] = [];
      for (const reference of references) {
        if (reference.end < from || reference.start > to) continue;
        const [name] = nameHints(text, [reference], registry, count);
        if (!name) continue;

        const position = doc.positionAt(name.end);
        const line = doc.lineAt(position.line);
        const last = !line.text.slice(position.character).trim();
        if (last && !ends.free(doc, "name", position.line)) continue;

        const hint = new InlayHint(position, name.label);
        hint.paddingLeft = true;
        const { reached } = name;
        const place = listed(doc, seen, reference);
        if (reached)
          behind.set(hint, () =>
            reachedCard(reference, reached, registry, away(), place),
          );
        hints.push(hint);
      }
      return hints;
    },
    resolveInlayHint(hint) {
      hint.tooltip = behind.get(hint)?.();
      return hint;
    },
  });

  // With the keyboard, the cursor gets to the ID and not to the hint.
  const hover = languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc, position, token) {
      if (!wanted(doc)) return;
      const seen = await look(doc, token);
      if (!seen || token.isCancellationRequested) return;

      const offset = doc.offsetAt(position);
      const reference = seen.references.find(
        ({ start, end }) => start <= offset && offset <= end,
      );
      const reached = reference && seen.count?.(reference);
      if (!reached) return;
      return new Hover(
        reachedCard(
          reference,
          reached,
          seen.registry,
          away(),
          listed(doc, seen, reference),
        ),
        rangeOf(doc, reference),
      );
    },
  });

  const edits = workspace.onDidChangeTextDocument(
    ({ document, contentChanges }) => {
      const seen = documents.get(document);
      if (seen && contentChanges.length)
        seen.references = followed(
          seen.references,
          contentChanges,
          document.getText(),
        );
    },
  );
  const settings = workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("spook.yaml.showNames")) changed.fire();
  });
  function refresh() {
    round++;
    changed.fire();
  }
  return {
    disposable: Disposable.from(changed, provider, hover, edits, settings),
    refresh,
    // Another home, or signed out. What the last one said does not count there.
    forget() {
      documents = new WeakMap();
      refresh();
    },
  };
}
