import {
  DataTransferItem,
  DocumentDropEdit,
  languages,
  type TreeDragAndDropController,
} from "vscode";
import { isPair, isScalar, parseDocument, visit } from "yaml";

import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { type ResolveSource, yamlSelector } from "../../completion/source.ts";
import { validTargetId } from "../../targets/target-references.ts";

const mime = "application/vnd.spook.entities";
// Only an opaque handle crosses the workbench. A reconnect creates a new
// Remote, even for the same URL. Only the most recent drag can be redeemed.
const transfers = new WeakMap<Remote, { handle: string; ids: string[] }>();

const locationMime = "application/vnd.spook.location";
export type LocationDrop = (
  source: unknown,
  target: unknown,
  cancelled: () => boolean,
) => Promise<void>;

export function entityDrag(
  current: () => Remote | undefined,
  selected: (node: unknown) => string | undefined,
  move?: LocationDrop,
): TreeDragAndDropController<unknown> {
  let drag: { handle: string; source: unknown; remote: Remote } | undefined;
  return {
    dragMimeTypes: move ? [mime, locationMime] : [mime],
    dropMimeTypes: move ? [locationMime] : [],
    async handleDrop(target, transfer, token) {
      const expected = drag;
      if (!move || !expected || !target || token.isCancellationRequested)
        return;
      const item = transfer.get(locationMime);
      if (
        !item ||
        (await item.asString()) !== expected.handle ||
        drag !== expected ||
        current() !== expected.remote ||
        token.isCancellationRequested
      )
        return;
      drag = undefined;
      transfers.delete(expected.remote);
      await move(expected.source, target, () => token.isCancellationRequested);
    },
    handleDrag(nodes, transfer, token) {
      drag = undefined;
      const remote = current();
      if (!remote) return;
      transfers.delete(remote);
      if (token.isCancellationRequested || !nodes.length) return;
      if (move && nodes.length === 1) {
        drag = { handle: crypto.randomUUID(), source: nodes[0], remote };
        transfer.set(locationMime, new DataTransferItem(drag.handle));
      }
      const ids = new Set<string>();
      for (const node of nodes) {
        const id = selected(node);
        if (!id || !validTargetId("entity", id)) return;
        ids.add(id);
      }
      const handle = crypto.randomUUID();
      transfers.set(remote, { handle, ids: [...ids] });
      transfer.set(mime, new DataTransferItem(handle));
    },
  };
}

export function multipleIds(text: string, offset: number, ids: string[]) {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  const before = text.slice(start, offset);
  if (!/^[ \t]*(?:\r?\n|$)/.test(text.slice(offset))) return;
  const key = /^ *(?:- +)?(entity_id|entities): *$/.exec(before);
  const marker = /^( *)- +$/.exec(before);
  if (!key && !marker) return;
  const indent = key ? before.indexOf(key[1]) + 2 : marker![1].length;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const prefix = newline + " ".repeat(indent) + "- ";
  const insert = (key ? prefix : "") + ids.join(prefix);

  // A line inside a comment, template or block scalar can look like a list.
  // Check that the insertion produced the intended YAML sequence.
  const doc = parseDocument(
    text.slice(0, offset) + insert + text.slice(offset),
    {
      stringKeys: true,
      prettyErrors: false,
      logLevel: "error",
    },
  );
  if (doc.errors.length) return;
  let found = false;
  visit(doc, {
    Seq(_, seq, path) {
      const owner = path.at(-1);
      if (
        !isPair(owner) ||
        !isScalar(owner.key) ||
        !["entity_id", "entities"].includes(String(owner.key.value)) ||
        seq.tag ||
        seq.anchor ||
        seq.flow
      )
        return;
      const first = offset + (key ? prefix.length : 0);
      if (
        seq.items.some((item) => isScalar(item) && item.range?.[0] === first)
      ) {
        found = true;
        return visit.BREAK;
      }
    },
  });
  return found ? insert : undefined;
}

export function registerEntityDrop(
  current: () => Remote | undefined,
  resolve: ResolveSource,
) {
  return languages.registerDocumentDropEditProvider(
    yamlSelector,
    {
      async provideDocumentDropEdits(doc, position, transfer, token) {
        const remote = current();
        const item = transfer.get(mime);
        if (!remote || !item || token.isCancellationRequested) return;
        const drag = transfers.get(remote);
        const version = doc.version;
        if (!drag || (await item.asString()) !== drag.handle) return;
        const offset = doc.offsetAt(position);
        const source = await resolve(doc, offset);
        if (
          !source?.data ||
          !source.current() ||
          doc.version !== version ||
          doc.isClosed ||
          current() !== remote ||
          token.isCancellationRequested ||
          transfers.get(remote) !== drag
        )
          return;
        transfers.delete(remote);
        const { ids } = drag;
        const text =
          ids.length === 1 ? ids[0] : multipleIds(doc.getText(), offset, ids);
        if (text)
          return new DocumentDropEdit(
            text,
            t(ids.length === 1 ? "Insert entity ID" : "Insert entity IDs"),
          );
      },
    },
    { dropMimeTypes: [mime] },
  );
}
