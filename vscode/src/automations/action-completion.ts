import {
  CompletionItem,
  CompletionItemKind,
  languages,
  Range,
  type Uri,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { actionCatalog } from "./action-catalog.ts";
import { actionPosition } from "./action-position.ts";

export function registerActionCompletion(
  homeOf: (uri: Uri) => string | undefined,
) {
  let remote: Remote | undefined;
  let catalog: Promise<ReturnType<typeof actionCatalog>> | undefined;
  let expires = 0;

  const provider = languages.registerCompletionItemProvider(
    { scheme: "spook" },
    {
      async provideCompletionItems(doc, position, token) {
        const current = remote;
        if (!current || homeOf(doc.uri) !== current.home) return;
        const span = actionPosition(doc.getText(), doc.offsetAt(position));
        if (!span) return;
        const version = doc.version;
        if (!catalog || Date.now() >= expires) {
          expires = Date.now() + 15_000;
          catalog = current.client.request("get_services").then(actionCatalog);
        }
        const pending = catalog;
        const actions = await pending.catch(() => {
          if (catalog === pending) catalog = undefined;
          return [];
        });
        if (
          token.isCancellationRequested ||
          remote !== current ||
          doc.version !== version
        )
          return;
        const range = new Range(
          doc.positionAt(span.start),
          doc.positionAt(span.end),
        );
        return actions.map(({ id, name, description }) => {
          const item = new CompletionItem(id, CompletionItemKind.Function);
          item.detail = name;
          item.documentation = description;
          item.range = range;
          return item;
        });
      },
    },
    " ",
    ".",
    '"',
    "'",
  );
  return {
    provider,
    changeHome(next?: Remote) {
      remote = next;
      catalog = undefined;
    },
  };
}
