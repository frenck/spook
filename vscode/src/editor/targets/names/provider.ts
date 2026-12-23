import {
  Disposable,
  EventEmitter,
  InlayHint,
  languages,
  workspace,
} from "vscode";
import { yamlSelector } from "../../completion/source.ts";
import type { LineEnds } from "../../live/line-ends.ts";
import type { registerTargetProblems } from "../target-problems.ts";
import { nameHints } from "./hints.ts";

type Resolve = ReturnType<typeof registerTargetProblems>["resolve"];

// A device ID is a row of random letters. Show whose it is next to it.
export function registerTargetNames(resolve: Resolve, ends: LineEnds) {
  const changed = new EventEmitter<void>();
  ends.onDidChange("name", () => changed.fire());
  const provider = languages.registerInlayHintsProvider(yamlSelector, {
    onDidChangeInlayHints: changed.event,
    async provideInlayHints(doc, range, token) {
      if (
        !workspace
          .getConfiguration("spook.yaml", doc.uri)
          .get("showNames", true)
      )
        return;
      const source = await resolve(doc);
      if (!source || token.isCancellationRequested) return;
      const registry = await source.data.targets().catch(() => undefined);
      if (!registry || token.isCancellationRequested || !source.current())
        return;

      const from = doc.offsetAt(range.start);
      const to = doc.offsetAt(range.end);
      const visible = source.refs.filter(
        ({ start, end }) => end >= from && start <= to,
      );
      return nameHints(doc.getText(), visible, registry).flatMap(
        ({ end, name }) => {
          const position = doc.positionAt(end);
          const line = doc.lineAt(position.line);
          const last = !line.text.slice(position.character).trim();
          if (last && !ends.free(doc, "name", position.line)) return [];

          const hint = new InlayHint(position, name);
          hint.paddingLeft = true;
          return hint;
        },
      );
    },
  });
  const settings = workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("spook.yaml.showNames")) changed.fire();
  });
  return {
    disposable: Disposable.from(changed, provider, settings),
    refresh: () => changed.fire(),
  };
}
