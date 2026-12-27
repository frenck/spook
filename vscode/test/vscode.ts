// What every fake VS Code has in common. These only keep what they are given,
// so a test sees what an editor would get. Enough for more than one test, and
// never all of VS Code: what a test is about, it adds itself. Positions can be
// offsets, as most tests have a document that says so.
import { posix } from "node:path";

import type * as vscode from "vscode";

import { fakeStatusBarItem } from "./status-bar-item.ts";

export const version: string = "1.100.0";

// A command that is registered can be run from here, by its name.
export const commands: any = {
  registerCommand(id: string, run: unknown) {
    this[id] = run;
    return new Disposable(() => delete this[id]);
  },
};

// For a test to fill in.
export const comments: any = {};
export const debug: any = {};
export const env: any = {};
export const extensions: any = {};
export const languages: any = {};
export const window: any = { createStatusBarItem: fakeStatusBarItem };
export const workspace: any = {
  // Every setting is as Spook has it by default.
  getConfiguration: () => ({ get: (_: string, fallback: unknown) => fallback }),
};

// Below zero when `one` is first, and zero when they are the same.
function order(one: any, other: any): number {
  if (typeof one === "number") return one - other;
  return one.line - other.line || one.character - other.character;
}

export class Position {
  line;
  character;

  constructor(line: number, character: number) {
    this.line = line;
    this.character = character;
  }

  isEqual(other: unknown) {
    return order(this, other) === 0;
  }

  translate(lines = 0, characters = 0) {
    return new Position(this.line + lines, this.character + characters);
  }
}

type Ends = [start: any, end: any] | [number, number, number, number];

export class Range {
  start: any;
  end: any;

  constructor(...ends: Ends) {
    [this.start, this.end] =
      ends.length === 4
        ? [new Position(ends[0], ends[1]), new Position(ends[2], ends[3])]
        : ends;
  }

  get isEmpty() {
    return order(this.start, this.end) === 0;
  }

  isEqual(other: Range) {
    return (
      order(this.start, other.start) === 0 && order(this.end, other.end) === 0
    );
  }

  // Of a range or a position. The end counts, as it does in VS Code.
  contains(what: any) {
    const { start = what, end = what } = what;
    return order(this.start, start) <= 0 && order(end, this.end) <= 0;
  }

  // Ranges that only touch share an empty range.
  intersection(other: Range) {
    const start = order(this.start, other.start) > 0 ? this.start : other.start;
    const end = order(this.end, other.end) < 0 ? this.end : other.end;
    return order(start, end) > 0 ? undefined : new Range(start, end);
  }

  union(other: Range) {
    const start = order(this.start, other.start) < 0 ? this.start : other.start;
    const end = order(this.end, other.end) > 0 ? this.end : other.end;
    return new Range(start, end);
  }
}

export class Selection extends Range {
  anchor = this.start;
  active = this.end;
}

export class Location {
  uri;
  range;

  constructor(uri: unknown, range: unknown) {
    this.uri = uri;
    this.range = range;
  }
}

type Parts = {
  scheme: string;
  authority: string;
  path: string;
  query: string;
  fragment: string;
};

export class Uri implements Parts {
  scheme = "";
  authority = "";
  path = "";
  query = "";
  fragment = "";

  static from(parts: Partial<Parts>) {
    const { scheme, authority, path, query, fragment } = parts;
    return Object.assign(
      new Uri(),
      { scheme, authority: authority ?? "", path: path ?? "" },
      { query: query ?? "", fragment: fragment ?? "" },
    );
  }

  static parse(text: string) {
    const url = new URL(text);
    return Uri.from({
      scheme: url.protocol.slice(0, -1),
      authority: decodeURIComponent(url.host),
      path: decodeURIComponent(url.pathname),
      query: url.search.slice(1),
      fragment: url.hash.slice(1),
    });
  }

  static file(path: string) {
    return Uri.from({ scheme: "file", path });
  }

  static joinPath(root: Uri, ...names: string[]) {
    return Uri.from({ ...root, path: posix.join(root.path, ...names) });
  }

  get fsPath() {
    return this.path;
  }

  with(parts: Partial<Parts>) {
    return Uri.from({ ...this, ...parts });
  }

  toJSON() {
    return { ...this };
  }

  toString() {
    const { scheme, authority, path, query, fragment } = this;
    return (
      `${scheme}:` +
      (authority || scheme === "file"
        ? "//" + encodeURIComponent(authority.toLowerCase())
        : "") +
      encodeURI(path) +
      (query && "?" + query) +
      (fragment && "#" + fragment)
    );
  }
}

export class Disposable {
  dispose;

  constructor(dispose: () => unknown) {
    this.dispose = dispose;
  }

  static from(...all: { dispose(): unknown }[]) {
    return new Disposable(() => all.forEach((one) => one.dispose()));
  }
}

export class EventEmitter<T = any> {
  listeners = new Set<(value: T) => unknown>();

  event = (listener: (value: T) => unknown) => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };

  fire(value: T) {
    for (const listener of [...this.listeners]) listener(value);
  }

  dispose() {
    this.listeners.clear();
  }
}

export class CancellationTokenSource {
  cancelled = new EventEmitter<void>();
  token = {
    isCancellationRequested: false,
    onCancellationRequested: this.cancelled.event,
  };

  cancel() {
    if (this.token.isCancellationRequested) return;
    this.token.isCancellationRequested = true;
    this.cancelled.fire();
  }

  dispose() {
    this.cancelled.dispose();
  }
}

const failure = (code: string) => (about?: unknown) =>
  new FileSystemError(String(about ?? code), code);

export class FileSystemError extends Error {
  static FileExists = failure("FileExists");
  static FileIsADirectory = failure("FileIsADirectory");
  static FileNotADirectory = failure("FileNotADirectory");
  static FileNotFound = failure("FileNotFound");
  static NoPermissions = failure("NoPermissions");
  static Unavailable = failure("Unavailable");

  code;

  constructor(message?: string, code = "Unknown") {
    super(message);
    this.code = code;
  }
}

export class TextEdit {
  range;
  newText;

  constructor(range: unknown, newText: string) {
    this.range = range;
    this.newText = newText;
  }

  static replace(range: unknown, newText: string) {
    return new TextEdit(range, newText);
  }

  static insert(position: unknown, newText: string) {
    return new TextEdit(new Range(position, position), newText);
  }

  static delete(range: unknown) {
    return new TextEdit(range, "");
  }
}

export class SnippetTextEdit {
  range;
  snippet;

  constructor(range: unknown, snippet: SnippetString) {
    this.range = range;
    this.snippet = snippet;
  }

  static replace(range: unknown, snippet: SnippetString) {
    return new SnippetTextEdit(range, snippet);
  }

  static insert(position: unknown, snippet: SnippetString) {
    return new SnippetTextEdit(new Range(position, position), snippet);
  }
}

export class WorkspaceEdit {
  edits: any[] = [];

  replace(uri: unknown, range: unknown, text: string, metadata?: unknown) {
    this.edits.push({ uri, range, text, metadata });
  }

  insert(uri: unknown, position: unknown, text: string, metadata?: unknown) {
    this.replace(uri, new Range(position, position), text, metadata);
  }

  set(uri: unknown, edits: (TextEdit | SnippetTextEdit)[]) {
    for (const edit of edits) this.edits.push({ uri, ...edit });
  }
}

export class MarkdownString {
  value;

  constructor(value = "") {
    this.value = value;
  }

  // VS Code escapes this text. A test looks for what it says.
  appendText(text: string) {
    this.value += text;
    return this;
  }

  appendMarkdown(text: string) {
    this.value += text;
    return this;
  }
}

export class SnippetString {
  value;

  constructor(value = "") {
    this.value = value;
  }

  // VS Code also escapes this text.
  appendText(text: string) {
    this.value += text;
    return this;
  }

  appendTabstop(number = 1) {
    this.value += "$" + number;
    return this;
  }
}

export class Hover {
  contents;
  range;

  constructor(contents: any, range?: any) {
    this.contents = contents;
    this.range = range;
  }
}

export class CodeLens {
  range;
  command;

  constructor(range: unknown, command?: unknown) {
    this.range = range;
    this.command = command;
  }
}

export class CodeAction {
  title;
  kind;

  constructor(title: string, kind?: unknown) {
    this.title = title;
    this.kind = kind;
  }
}

export class CompletionItem {
  label;
  kind;

  constructor(label: unknown, kind?: unknown) {
    this.label = label;
    this.kind = kind;
  }
}

export class Diagnostic {
  range;
  message;
  severity;

  constructor(range: unknown, message: string, severity?: unknown) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

export class DiagnosticRelatedInformation {
  location;
  message;

  constructor(location: Location, message: string) {
    this.location = location;
    this.message = message;
  }
}

export class ThemeColor {
  id;

  constructor(id: string) {
    this.id = id;
  }
}

export class ThemeIcon {
  static File = new ThemeIcon("file");
  static Folder = new ThemeIcon("folder");

  id;
  color;

  constructor(id: string, color?: ThemeColor) {
    this.id = id;
    this.color = color;
  }
}

export class TreeItem {
  label;
  collapsibleState;

  constructor(label: unknown, collapsibleState = 0) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

export class DataTransferItem {
  value;

  constructor(value: any) {
    this.value = value;
  }

  async asString() {
    return String(this.value);
  }
}

export class DocumentDropEdit {
  insertText;
  title;
  kind;

  constructor(insertText: unknown, title?: string, kind?: unknown) {
    this.insertText = insertText;
    this.title = title;
    this.kind = kind;
  }
}

export class DocumentHighlight {
  range;
  kind;

  constructor(range: unknown, kind?: unknown) {
    this.range = range;
    this.kind = kind;
  }
}

export class RelativePattern {
  base;
  pattern;

  constructor(base: unknown, pattern: string) {
    this.base = base;
    this.pattern = pattern;
  }
}

export class TabInputCustom {
  uri;
  viewType;

  constructor(uri: unknown, viewType: string) {
    this.uri = uri;
    this.viewType = viewType;
  }
}

export class TabInputWebview {
  viewType;

  constructor(viewType: string) {
    this.viewType = viewType;
  }
}

export class TabInputText {
  uri;

  constructor(uri: unknown) {
    this.uri = uri;
  }
}

export class TabInputTextDiff {
  original;
  modified;

  constructor(original: unknown, modified: unknown) {
    this.original = original;
    this.modified = modified;
  }
}

// Kinds are a tree of names: `refactor` contains `refactor.extract`.
class Kind {
  value;

  constructor(value: string) {
    this.value = value;
  }

  contains(other: Kind) {
    return (
      this.value === "" ||
      this.value === other.value ||
      other.value.startsWith(this.value + ".")
    );
  }

  intersects(other: Kind) {
    return this.contains(other) || other.contains(this);
  }

  append(...parts: string[]) {
    return new Kind([this.value, ...parts].filter(Boolean).join("."));
  }
}

export const CodeActionKind = {
  Empty: new Kind(""),
  QuickFix: new Kind("quickfix"),
  Refactor: new Kind("refactor"),
  RefactorExtract: new Kind("refactor.extract"),
  RefactorInline: new Kind("refactor.inline"),
  RefactorRewrite: new Kind("refactor.rewrite"),
};
export const DocumentDropOrPasteEditKind = { Empty: new Kind("") };

export const QuickInputButtons = { Back: { tooltip: "Back" } };

// The numbers of VS Code. TypeScript compares them with the real ones.
export const CodeActionTriggerKind: typeof vscode.CodeActionTriggerKind = {
  Invoke: 1,
  Automatic: 2,
};
export const ColorThemeKind: typeof vscode.ColorThemeKind = {
  Light: 1,
  Dark: 2,
  HighContrast: 3,
  HighContrastLight: 4,
};
export const CommentMode: typeof vscode.CommentMode = {
  Editing: 0,
  Preview: 1,
};
export const CommentThreadCollapsibleState: typeof vscode.CommentThreadCollapsibleState =
  {
    Collapsed: 0,
    Expanded: 1,
  };
export const CommentThreadState: typeof vscode.CommentThreadState = {
  Unresolved: 0,
  Resolved: 1,
};
export const DiagnosticSeverity: typeof vscode.DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
};
export const DiagnosticTag: typeof vscode.DiagnosticTag = {
  Unnecessary: 1,
  Deprecated: 2,
};
export const DocumentHighlightKind: typeof vscode.DocumentHighlightKind = {
  Text: 0,
  Read: 1,
  Write: 2,
};
export const DocumentPasteTriggerKind: typeof vscode.DocumentPasteTriggerKind =
  {
    Automatic: 0,
    PasteAs: 1,
  };
export const ExtensionMode: typeof vscode.ExtensionMode = {
  Production: 1,
  Development: 2,
  Test: 3,
};
export const FileChangeType: typeof vscode.FileChangeType = {
  Changed: 1,
  Created: 2,
  Deleted: 3,
};
export const FileType: typeof vscode.FileType = {
  Unknown: 0,
  File: 1,
  Directory: 2,
  SymbolicLink: 64,
};
export const FilePermission: typeof vscode.FilePermission = {
  Readonly: 1,
};
export const FoldingRangeKind: typeof vscode.FoldingRangeKind = {
  Comment: 1,
  Imports: 2,
  Region: 3,
};
export const InputBoxValidationSeverity: typeof vscode.InputBoxValidationSeverity =
  {
    Info: 1,
    Warning: 2,
    Error: 3,
  };
export const OverviewRulerLane: typeof vscode.OverviewRulerLane = {
  Left: 1,
  Center: 2,
  Right: 4,
  Full: 7,
};
export const ProgressLocation: typeof vscode.ProgressLocation = {
  SourceControl: 1,
  Window: 10,
  Notification: 15,
};
export const QuickPickItemKind: typeof vscode.QuickPickItemKind = {
  Separator: -1,
  Default: 0,
};
export const StatusBarAlignment: typeof vscode.StatusBarAlignment = {
  Left: 1,
  Right: 2,
};
export const TextDocumentChangeReason: typeof vscode.TextDocumentChangeReason =
  {
    Undo: 1,
    Redo: 2,
  };
export const TextDocumentSaveReason: typeof vscode.TextDocumentSaveReason = {
  Manual: 1,
  AfterDelay: 2,
  FocusOut: 3,
};
export const TextEditorRevealType: typeof vscode.TextEditorRevealType = {
  Default: 0,
  InCenter: 1,
  InCenterIfOutsideViewport: 2,
  AtTop: 3,
};
export const TreeItemCollapsibleState: typeof vscode.TreeItemCollapsibleState =
  {
    None: 0,
    Collapsed: 1,
    Expanded: 2,
  };
export const UIKind: typeof vscode.UIKind = { Desktop: 1, Web: 2 };
export const ViewColumn: typeof vscode.ViewColumn = {
  Active: -1,
  Beside: -2,
  One: 1,
  Two: 2,
  Three: 3,
  Four: 4,
  Five: 5,
  Six: 6,
  Seven: 7,
  Eight: 8,
  Nine: 9,
};

// These two are too long for a line each.
const numbered = (names: string): any =>
  Object.fromEntries(names.split(" ").map((name, number) => [name, number]));
export const CompletionItemKind = numbered(
  "Text Method Function Constructor Field Variable Class Interface Module " +
    "Property Unit Value Enum Keyword Snippet Color File Reference Folder " +
    "EnumMember Constant Struct Event Operator TypeParameter User Issue",
);
export const SymbolKind = numbered(
  "File Module Namespace Package Class Method Property Field Constructor Enum " +
    "Interface Function Variable Constant String Number Boolean Array Object " +
    "Key Null EnumMember Struct Event Operator TypeParameter",
);

// Many modules need these to load, and hardly any test looks at them. One that
// does gives its own.
class Unused {}
export const CallHierarchyIncomingCall: any = Unused;
export const CallHierarchyItem: any = Unused;
export const CallHierarchyOutgoingCall: any = Unused;
export const CancellationError: any = Unused;
export const Color: any = Unused;
export const ColorInformation: any = Unused;
export const ColorPresentation: any = Unused;
export const CompletionList: any = Unused;
export const DebugAdapterInlineImplementation: any = Unused;
export const DocumentLink: any = Unused;
export const DocumentPasteEdit: any = Unused;
export const DocumentSymbol: any = Unused;
export const FileDecoration: any = Unused;
export const FoldingRange: any = Unused;
export const InlayHint: any = Unused;
export const ParameterInformation: any = Unused;
export const SelectionRange: any = Unused;
export const SemanticTokensBuilder: any = Unused;
export const SemanticTokensLegend: any = Unused;
export const SignatureHelp: any = Unused;
export const SignatureInformation: any = Unused;
export const SymbolInformation: any = Unused;
export const TerminalProfile: any = Unused;
