import { t } from "../../../i18n.ts";
import {
  commands,
  env,
  window,
  type TextDocument,
  type Position,
  DocumentDropOrPasteEditKind,
  DocumentPasteEdit,
  DocumentPasteTriggerKind,
  languages,
  WorkspaceEdit,
} from "vscode";
import { isMap, isPair, isScalar, isSeq, parseDocument, visit } from "yaml";
import {
  yamlSelector,
  type CompletionSource,
  type ResolveSource,
} from "../../completion/source.ts";
import { scanTargets, validTargetId } from "../../targets/target-references.ts";
import { multipleIds } from "./entity-drop.ts";

// Accept plain IDs, comma or line separated IDs and simple YAML lists.
// Never interpret pasted text as arbitrary YAML, a snippet or a command.
function copiedIds(value: string) {
  if (value.length > 16384) return;
  const text = value.trim();
  const flow = text.startsWith("[") && text.endsWith("]");
  const items = flow
    ? text.slice(1, -1).split(",")
    : text.includes(",")
      ? text.split(",")
      : text.split(/\r?\n/);
  if (items.length > 100) return;
  const ids = new Set<string>();
  for (const item of items) {
    let id = item.trim();
    if (!flow) id = id.replace(/^- +/, "");
    if ((id.startsWith('"') || id.startsWith("'")) && id.endsWith(id[0]))
      id = id.slice(1, -1);
    // Home Assistant slug components cannot start or end in an underscore.
    // Avoid numeric lookalikes that would become numbers in plain YAML.
    if (
      !validTargetId("entity", id) ||
      /(^_|_$|__|_\.|\._)/.test(id) ||
      /^\d[\d_]*\.\d[\d_]*(?:e\d+)?$/.test(id)
    )
      return;
    ids.add(id);
  }
  return [...ids];
}

// Probe a single empty value first. Only the local document goes through
// source resolution, never the clipboard text.
function destination({ kind, text, start }: CompletionSource, offset: number) {
  const pos = offset - start;
  if (!kind || pos < 0 || pos > text.length) return;
  const before = text.slice(text.lastIndexOf("\n", pos - 1) + 1, pos);
  const after = text.slice(pos);
  const slot = /^ *(?:- +)?(entity_id|entities|entity): *([\["']?) *$/.exec(
    before,
  );
  const field = slot?.[1];
  const delimiter = slot?.[2];
  const list = delimiter === "[";
  if (!field && !/^ *- +$/.test(before)) return;
  if (list) {
    if (field === "entity" || !/^ *\] *(?:#|\r?\n|$)/.test(after)) return;
  } else if (delimiter) {
    if (
      field === "entities" ||
      !before.endsWith(delimiter) ||
      !after.startsWith(delimiter)
    )
      return;
  } else if (!/^[ \t]*(?:#|\r?\n|$)/.test(after)) return;
  const prefix = before.endsWith(":") ? " " : "";
  const suffix = after.startsWith("#") ? " " : "";
  const cursor = pos + prefix.length;
  const probe = text.slice(0, pos) + prefix + "spook.paste" + suffix + after;
  if (
    !scanTargets(probe, kind, true)?.some(
      (ref) => ref.kind === "entity" && ref.start === cursor,
    )
  )
    return;

  // Do not change an anchored sequence or list with an ambiguous owner.
  const doc = parseDocument(probe, {
    stringKeys: true,
    logLevel: "error",
    prettyErrors: false,
  });
  let safe = false;
  visit(doc, {
    Scalar(_, node, path) {
      if (node.range?.[0] !== cursor - (delimiter && !list ? 1 : 0)) return;
      if (
        path.some(
          (parent) =>
            (isMap(parent) || isSeq(parent)) &&
            (parent.tag ||
              parent.anchor ||
              (isMap(parent) && (parent.has("<<") || parent.has("strategy")))),
        )
      )
        return;
      const owner = path.at(field && !list ? -1 : -2);
      safe =
        isPair(owner) &&
        isScalar(owner.key) &&
        !owner.key.tag &&
        (field
          ? owner.key.value === field
          : ["entity_id", "entities"].includes(String(owner.key.value)));
      return visit.BREAK;
    },
  });
  if (!safe) return;
  return (ids: string[]) => {
    if (list) return ids.join(", ");
    if (delimiter) return ids.length === 1 ? ids[0] : undefined;
    if (ids.length === 1 && field !== "entities")
      return prefix + ids[0] + suffix;
    if (field === "entity") return;
    // Keep an inline comment with its key.
    if (/^[ \t]*#/.test(after))
      return field ? prefix + "[" + ids.join(", ") + "]" + suffix : undefined;
    return multipleIds(text, pos, ids);
  };
}

async function prepare(
  resolve: ResolveSource,
  doc: TextDocument,
  position: Position,
  read: () => Thenable<string> | undefined,
  canceled: () => boolean,
) {
  const version = doc.version;
  const stale = () => canceled() || doc.isClosed || doc.version !== version;
  if (stale()) return;
  const offset = doc.offsetAt(position);
  const source = await resolve(doc, offset);
  if (!source?.current() || stale()) return;
  const plan = destination(source, offset);
  if (!plan) return;
  const value = await read();
  if (!value || stale() || !source.current()) return;
  const ids = copiedIds(value);
  if (!ids) return;
  const text = plan(ids);
  if (text)
    return {
      text,
      count: ids.length,
      valid: () => !stale() && source.current(),
    };
}

// Browser hosts can route Paste As through an ordinary text paste. Give
// users an explicit command without intercepting automatic clipboard events.
export function registerPasteCommand(resolve: ResolveSource) {
  return commands.registerCommand("spook.pasteEntityIds", async () => {
    const editor = window.activeTextEditor;
    const hint = t(
      "Place the cursor in an empty entity target and copy one or more entity IDs.",
    );
    if (!editor || editor.selections.length !== 1 || !editor.selection.isEmpty)
      return window.showInformationMessage(hint);
    const position = editor.selection.start;
    const changed = () =>
      window.activeTextEditor !== editor ||
      editor.selections.length !== 1 ||
      !editor.selection.isEmpty ||
      !editor.selection.start.isEqual(position);
    try {
      const result = await prepare(
        resolve,
        editor.document,
        position,
        () => env.clipboard.readText(),
        changed,
      );
      if (changed()) return;
      if (!result) return window.showInformationMessage(hint);
      if (
        result.valid() &&
        !(await editor.edit((builder) => builder.insert(position, result.text)))
      )
        void window.showWarningMessage(
          t("The editor could not insert these entity IDs."),
        );
    } catch {
      void window.showWarningMessage(
        t("Could not paste entity IDs. Check clipboard access and try again."),
      );
    }
  });
}

export function registerEntityPaste(resolve: ResolveSource) {
  const kind = DocumentDropOrPasteEditKind.Empty.append("spook", "entityIds");
  return languages.registerDocumentPasteEditProvider(
    yamlSelector,
    {
      async provideDocumentPasteEdits(doc, ranges, transfer, context, token) {
        if (
          context.triggerKind !== DocumentPasteTriggerKind.PasteAs ||
          (context.only && !context.only.contains(kind)) ||
          ranges.length !== 1 ||
          !ranges[0].isEmpty
        )
          return;
        const position = ranges[0].start;
        const result = await prepare(
          resolve,
          doc,
          position,
          () => transfer.get("text/plain")?.asString(),
          () => token.isCancellationRequested,
        );
        if (!result?.valid()) return;
        const { text, count } = result;
        const title = t(
          count === 1 ? "Spook: Paste Entity ID" : "Spook: Paste Entity IDs",
        );
        // VS Code reindents paste snippets. Keep absolute YAML indentation
        // in one plain workspace edit instead.
        const edit = new DocumentPasteEdit("", title, kind);
        edit.additionalEdit = new WorkspaceEdit();
        edit.additionalEdit.insert(doc.uri, position, text);
        return [edit];
      },
    },
    { providedPasteEditKinds: [kind], pasteMimeTypes: ["text/plain"] },
  );
}
