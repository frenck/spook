import {
  CodeLens,
  commands,
  EventEmitter,
  type ExtensionContext,
  languages,
  Location,
  Range,
  Uri,
  window,
  workspace,
} from "vscode";

import { validLinkId } from "../../../connection/entity-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { locale, t } from "../../../i18n.ts";
import type { Entity } from "../../home/entities.ts";
import { compact, targetCard } from "../../hover/hover-card.ts";

const scheme = "spook-entity";
const command = "spook.inspectEntitySummary";
const maximumSummaries = 64;
type Summary = {
  remote: Remote;
  id: string;
  uri: Uri;
  text: string;
  activated: boolean;
};

function summary(entity: Entity) {
  const card = targetCard("entity", { id: entity.id }, entity);
  return [
    card.title,
    card.id,
    "",
    "State at lookup · " + card.value,
    card.limits && "Range · " + card.limits,
    ...(card.facts ?? []).map(({ label, value }) => label + " · " + value),
    card.changed &&
      "Last changed · " + new Date(card.changed).toLocaleString(locale),
    card.updated &&
      "Last updated · " + new Date(card.updated).toLocaleString(locale),
  ]
    .filter((line) => line !== undefined)
    .map((line) => compact(line.replace(/\p{Cf}/gu, ""), 256))
    .join("\n");
}

export function registerEntitySummary(
  context: ExtensionContext,
  current: () => Remote | undefined,
  inspect: (remote: Remote, id: string) => Promise<void>,
) {
  const snapshots = new Map<string, Summary>();
  const changes = new EventEmitter<Uri>();
  const lenses = new EventEmitter<void>();
  let disposed = false;

  function lookup(key: string) {
    const item = snapshots.get(key);
    if (item && workspace.isTrusted && current() === item.remote) return item;
  }

  function clear() {
    const items = [...snapshots.values()];
    snapshots.clear();
    for (const item of items) changes.fire(item.uri);
    lenses.fire();
  }

  function location(remote: Remote, entity: Entity) {
    if (
      disposed ||
      !workspace.isTrusted ||
      current() !== remote ||
      !validLinkId("entity", entity.id)
    )
      return;
    // Hover also requests definitions. Reuse the same destination and avoid
    // displacing open summaries with speculative lookups.
    const previous = [...snapshots.values()].find(
      (item) => item.remote === remote && item.id === entity.id,
    );
    if (previous) snapshots.delete(previous.uri.toString());
    if (snapshots.size >= maximumSummaries) {
      const open = new Set(
        workspace.textDocuments.map((doc) => doc.uri.toString()),
      );
      const oldest = [...snapshots.keys()].find((key) => !open.has(key));
      if (!oldest) return;
      snapshots.delete(oldest);
    }
    // Keep a closed snapshot readable for navigation history. Only a fresh
    // lookup after closing an activated snapshot gets a new destination.
    const reuse =
      previous &&
      (!previous.activated ||
        workspace.textDocuments.some(
          (doc) => doc.uri.toString() === previous.uri.toString(),
        ));
    const uri = reuse
      ? previous.uri
      : Uri.from({
          scheme,
          authority: crypto.randomUUID(),
          path: "/Entity snapshot.txt",
        });
    const text = summary(entity);
    snapshots.set(uri.toString(), {
      remote,
      id: entity.id,
      uri,
      text,
      activated: reuse ? previous.activated : false,
    });
    if (reuse && previous.text !== text) changes.fire(uri);
    return new Location(uri, new Range(0, 0, 0, 0));
  }

  context.subscriptions.push(
    {
      dispose() {
        disposed = true;
        clear();
      },
    },
    changes,
    lenses,
    // Hover and Peek Definition can read the snapshot without navigating.
    // Only the first activation opens the inspector, even across splits.
    window.onDidChangeActiveTextEditor(async (editor) => {
      if (
        !editor ||
        editor !== window.activeTextEditor ||
        editor.document.isClosed
      )
        return;
      const { uri } = editor.document;
      if (uri.scheme !== scheme) return;
      const item = lookup(uri.toString());
      if (!item || item.activated) return;
      item.activated = true;
      try {
        await inspect(item.remote, item.id);
      } catch {
        // The snapshot and its explicit Inspect Entity action remain usable.
      }
    }),
    workspace.registerTextDocumentContentProvider(scheme, {
      onDidChange: changes.event,
      provideTextDocumentContent(uri) {
        return lookup(uri.toString())?.text ?? "";
      },
    }),
    languages.registerCodeLensProvider(
      { scheme },
      {
        onDidChangeCodeLenses: lenses.event,
        provideCodeLenses(doc) {
          const key = doc.uri.toString();
          if (!lookup(key)) return [];
          return [
            new CodeLens(new Range(0, 0, 0, 0), {
              command,
              title: t("Inspect Entity"),
              arguments: [key],
            }),
          ];
        },
      },
    ),
    commands.registerCommand(command, async (key: string) => {
      const item = lookup(key);
      if (item && window.activeTextEditor?.document.uri.toString() === key)
        await inspect(item.remote, item.id);
    }),
  );
  return { location, clear };
}
