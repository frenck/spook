import {
  type ExtensionContext,
  Hover,
  languages,
  Range,
  type Uri,
} from "vscode";

import type { Draft } from "../drafts/draft.ts";
import { aliasPlace } from "../hover/note-hover.ts";
import type { registerTargetProblems } from "../targets/target-problems.ts";
import { whyNotLink } from "./link.ts";

// At the alias of an automation from the home, the question about all of it.
export function registerAliasHover(
  context: ExtensionContext,
  resolve: ReturnType<typeof registerTargetProblems>["resolve"],
  lookup: (uri: Uri) => Draft | undefined,
) {
  context.subscriptions.push(
    languages.registerHoverProvider(
      { scheme: "spook" },
      {
        async provideHover(doc, position, token) {
          const draft = lookup(doc.uri);
          if (draft?.kind !== "automation") return;
          const place = aliasPlace(
            doc.getText(),
            doc.offsetAt(position),
            draft,
          );
          if (!place) return;

          const source = await resolve(doc);
          if (!source || token.isCancellationRequested || !source.current())
            return;
          const link = whyNotLink(source.data, place.id);
          if (!link) return;
          return new Hover(
            link,
            new Range(doc.positionAt(place.start), doc.positionAt(place.end)),
          );
        },
      },
    ),
  );
}
