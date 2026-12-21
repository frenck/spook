import { t } from "../../i18n.ts";
import {
  CodeAction,
  CodeActionKind,
  commands,
  Disposable,
  languages,
  Range,
  window,
  workspace,
  WorkspaceEdit,
  type TextDocument,
} from "vscode";
import {
  isAlias,
  isCollection,
  isMap,
  isNode,
  isScalar,
  parse,
  parseDocument,
  visit,
} from "yaml";
import type { ResolveSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import { blueprintIndex } from "./authoring.ts";
import type { BlueprintKind } from "./catalog.ts";
import { instanceCatalog } from "./instance.ts";
import { pickInput } from "./pick-input.ts";

const command = "spook.editBlueprintInput";

export type BlueprintInputSpot = {
  path: string;
  input: string;
  // The value as written, between start and end of the YAML slice.
  start: number;
  end: number;
  source: string;
  value: unknown;
};

const options = {
  resolveKnownTags: false,
  logLevel: "error",
  prettyErrors: false,
} as const;

// Tags, anchors and aliases mean the text is not what it looks like.
function plainNodes(root: unknown) {
  if (!isNode(root)) return root === null;
  let plain = true;
  visit(root, (_, node) => {
    if (
      isAlias(node) ||
      ((isScalar(node) || isCollection(node)) && (node.tag || node.anchor))
    ) {
      plain = false;
      return visit.BREAK;
    }
  });
  return plain;
}

// Home Assistant reads YAML 1.1: on is true and 012 is a number there.
function currentValue(source: string): { value: unknown } | undefined {
  const doc = parseDocument(source, { ...options, version: "1.1" });
  if (doc.errors.length || doc.warnings.length || !plainNodes(doc.contents))
    return;
  const value: unknown = doc.toJS({ maxAliasCount: 0 });
  if (typeof value === "number" && !Number.isFinite(value)) return;
  return { value };
}

// Only a value that sits on the line of its key, with nothing after it but a
// comment, is replaced. Block scalars, multi-line flow collections, tags and
// anchors are left for the user to edit by hand.
export function blueprintInputAt(
  text: string,
  offset: number,
): BlueprintInputSpot | undefined {
  if (!text.includes("use_blueprint")) return;
  const item = instance(text);
  if (!item) return;

  const doc = parseDocument(text, { ...options, schema: "failsafe" });
  if (doc.errors.length || !isMap(doc.contents)) return;
  const use = doc.contents.get("use_blueprint", true);
  const values = isMap(use) ? use.get("input", true) : undefined;
  if (!isMap(values) || values.flow) return;

  for (const { key, value } of values.items) {
    if (!isScalar(key) || !key.range || typeof key.value !== "string") continue;
    const keyStart = key.range[0];
    if (item.inputs.get(key.value)?.start !== keyStart) continue;
    if (!value || !(isScalar(value) || isCollection(value)) || !value.range)
      continue;
    const [start, end] = value.range;
    if (offset < keyStart || offset > Math.max(key.range[1], end)) continue;

    if (isScalar(value)) {
      if (!["PLAIN", "QUOTE_DOUBLE", "QUOTE_SINGLE"].includes(value.type ?? ""))
        return;
    } else if (!value.flow) return;
    if (!plainNodes(value)) return;

    const lineStart = text.lastIndexOf("\n", keyStart - 1) + 1;
    const newline = text.indexOf("\n", end);
    const rest = text.slice(end, newline < 0 ? undefined : newline);
    if (
      !/^ *$/.test(text.slice(lineStart, keyStart)) ||
      /[\r\n]/.test(text.slice(keyStart, end))
    )
      return;

    if (start === end) {
      // YAML places an empty scalar just before the comment. Keep the
      // original gap with the comment and insert after the colon instead.
      const gap = text.slice(key.range[1], start);
      if (!/^[ \t]*:[ \t]*$/.test(gap) || !/^(?:#.*)?\r?$/.test(rest)) return;
      const insert = rest.startsWith("#")
        ? key.range[1] + gap.indexOf(":") + 1
        : start;
      return {
        path: item.path,
        input: key.value,
        start: insert,
        end: insert,
        source: "",
        value: undefined,
      };
    }
    if (!/^(?:[ \t]*|[ \t]+#.*)\r?$/.test(rest)) return;
    const source = text.slice(start, end);
    const current = currentValue(source);
    if (!current) return;
    return {
      path: item.path,
      input: key.value,
      start,
      end,
      source,
      ...current,
    };
  }
}

const ambiguous =
  /^(?:y|n|yes|no|true|false|on|off|null|~|[-+.]?\d[\d._:eE+-]*|\.inf|\.nan|<<)$/i;

// A plain word only when YAML 1.1 and 1.2 both read it back as this string.
function stringText(value: string) {
  if (
    /^[\p{L}\p{N}_][\p{L}\p{N}_ ./@+-]*$/u.test(value) &&
    !value.endsWith(" ") &&
    !ambiguous.test(value) &&
    parse(value, { version: "1.1" }) === value &&
    parse(value) === value
  )
    return value;
  return JSON.stringify(value);
}

function flowText(value: unknown): string | undefined {
  if (value === null) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "string") return stringText(value);
  if (typeof value === "number") {
    if (Number.isSafeInteger(value)) return String(value);
    // YAML 1.1 wants a dot in a float. 1e+21 would read back as text.
    const text = String(value);
    return /^-?\d+\.\d+$/.test(text) ? text : undefined;
  }
  if (Array.isArray(value)) {
    const items = value.map(flowText);
    if (items.every((item) => item !== undefined))
      return "[" + items.join(", ") + "]";
    return;
  }
  if (
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const pairs: string[] = [];
    for (const [key, item] of Object.entries(value)) {
      const text = flowText(item);
      if (key === "__proto__" || text === undefined) return;
      pairs.push(stringText(key) + ": " + text);
    }
    return "{" + pairs.join(", ") + "}";
  }
}

function sameValue(text: string, value: unknown, version: "1.1" | "1.2") {
  const doc = parseDocument(text, { ...options, version });
  if (doc.errors.length || doc.warnings.length || !plainNodes(doc.contents))
    return false;
  const read: unknown = doc.toJS({ maxAliasCount: 0 });
  return JSON.stringify(read) === JSON.stringify(value);
}

// One line of flow YAML that reads back as the value in YAML 1.1 and 1.2.
// Anything that does not survive the round trip is refused, not guessed at.
export function blueprintInputText(value: unknown) {
  const text = flowText(value);
  if (
    text === undefined ||
    /[\r\n\u0085\u2028\u2029]/.test(text) ||
    !sameValue(text, value, "1.1") ||
    !sameValue(text, value, "1.2")
  )
    return;
  return text;
}

function kindOf(source: { kind?: string }): BlueprintKind | undefined {
  if (source.kind === "automation" || source.kind === "script")
    return source.kind;
}

type Target = { uri: string; offset: number };

export function registerBlueprintEditing(resolve: ResolveSource) {
  // Everything the edit stands on: the document version, the home and the
  // installed input. When any of those moves, the edit is dropped.
  async function locate(doc: TextDocument, offset: number) {
    if (doc.uri.scheme !== "spook" || !doc.getText().includes("use_blueprint"))
      return;
    const version = doc.version;
    const source = await resolve(doc, offset);
    const data = source?.data;
    const kind = source && kindOf(source);
    if (!source || !data || !kind) return;
    const stale = () =>
      doc.isClosed || doc.version !== version || !source.current();
    if (stale()) return;

    const spot = blueprintInputAt(source.text, offset - source.start);
    if (!spot) return;
    const installed = async () => {
      const index = blueprintIndex(
        await instanceCatalog(source.text, kind, data),
      );
      return index
        .get(spot.path)
        ?.inputs.find((item) => item.id === spot.input && !item.hidden);
    };
    const input = await installed().catch(() => undefined);
    if (!input || stale()) return;
    return { source, data, spot, input, installed, stale };
  }

  async function edit(target?: Target) {
    const editor = window.activeTextEditor;
    const doc = target
      ? workspace.textDocuments.find(
          (item) => item.uri.toString() === target.uri,
        )
      : editor?.document;
    if (!doc) return;
    const offset =
      target?.offset ?? (editor ? doc.offsetAt(editor.selection.active) : -1);
    const found = offset >= 0 ? await locate(doc, offset) : undefined;
    if (!found) {
      void window.showInformationMessage(
        t(
          "Place the cursor on an input of an installed blueprint in a managed automation or script.",
        ),
      );
      return;
    }
    const { source, data, spot, input, installed, stale } = found;

    const answer = await pickInput(input, spot.value, data, () => !stale());
    if (!answer) return;
    const changed = () =>
      void window.showWarningMessage(
        t(
          "The editor, home or blueprint changed. Edit the blueprint input again.",
        ),
      );
    const fresh = await installed().catch(() => undefined);
    if (stale() || JSON.stringify(fresh) !== JSON.stringify(input))
      return changed();

    const text = blueprintInputText(answer.value);
    if (text === undefined) {
      void window.showWarningMessage(
        t(
          "This value does not fit on one line of YAML. Edit it in the document instead.",
        ),
      );
      return;
    }
    if (text === spot.source) return;

    const range = new Range(
      doc.positionAt(source.start + spot.start),
      doc.positionAt(source.start + spot.end),
    );
    if (doc.getText(range) !== spot.source) return changed();
    const change = new WorkspaceEdit();
    const needsSpace = !spot.source && source.text[spot.start - 1] === ":";
    change.replace(doc.uri, range, needsSpace ? " " + text : text);
    if (stale() || !(await workspace.applyEdit(change))) changed();
  }

  const registration = commands.registerCommand(command, edit);

  const actions = languages.registerCodeActionsProvider(
    { scheme: "spook" },
    {
      async provideCodeActions(doc, range, context, token) {
        const kind =
          !context.only || context.only.intersects(CodeActionKind.QuickFix)
            ? CodeActionKind.QuickFix
            : CodeActionKind.RefactorRewrite;
        if (context.only && !context.only.intersects(kind)) return;
        const offset = doc.offsetAt(range.start);
        const found = await locate(doc, offset);
        if (!found || token.isCancellationRequested) return;
        const action = new CodeAction(
          t("Edit blueprint input “{0}”…", found.input.name),
          kind,
        );
        const target: Target = { uri: doc.uri.toString(), offset };
        action.command = { command, title: action.title, arguments: [target] };
        return [action];
      },
    },
    {
      providedCodeActionKinds: [
        CodeActionKind.QuickFix,
        CodeActionKind.RefactorRewrite,
      ],
    },
  );

  return Disposable.from(registration, actions);
}
