// What every fake VS Code has in common. These only keep what they are given,
// so a test sees what an editor would get. Enough for more than one test, and
// never all of VS Code: what a test is about, it adds itself. Positions can be
// offsets, as most tests have a document that says so.
import type * as vscode from "vscode";

// Empty, for a test to fill in.
export const commands: any = {};
export const env: any = {};
export const languages: any = {};
export const window: any = {};
export const workspace: any = {};

export class Position {
  line;
  character;

  constructor(line: number, character: number) {
    this.line = line;
    this.character = character;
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

  static joinPath(root: Uri, ...names: string[]) {
    const path = [root.path, ...names].join("/").replace(/\/+/g, "/");
    return Uri.from({ ...root, path });
  }

  with(parts: Partial<Parts>) {
    return Uri.from({ ...this, ...parts });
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

export class WorkspaceEdit {
  edits: any[] = [];

  replace(uri: unknown, range: unknown, text: string, metadata?: unknown) {
    this.edits.push({ uri, range, text, metadata });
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

  appendText(text: string) {
    this.value += text;
    return this;
  }
}

export class Hover {
  contents;
  range;

  constructor(contents: unknown, range?: unknown) {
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

export class ThemeColor {
  id;

  constructor(id: string) {
    this.id = id;
  }
}

export class ThemeIcon {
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

// Names, where VS Code has objects that can also be compared.
export const CodeActionKind = {
  QuickFix: "quickfix",
  Refactor: "refactor",
  RefactorExtract: "refactor.extract",
  RefactorInline: "refactor.inline",
  RefactorRewrite: "refactor.rewrite",
};

// The numbers of VS Code. TypeScript compares them with the real ones.
export const CodeActionTriggerKind = {
  Invoke: 1,
  Automatic: 2,
} satisfies typeof vscode.CodeActionTriggerKind;
export const ColorThemeKind = {
  Light: 1,
  Dark: 2,
  HighContrast: 3,
  HighContrastLight: 4,
} satisfies typeof vscode.ColorThemeKind;
export const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
} satisfies typeof vscode.DiagnosticSeverity;
export const DiagnosticTag = {
  Unnecessary: 1,
  Deprecated: 2,
} satisfies typeof vscode.DiagnosticTag;
export const FileChangeType = {
  Changed: 1,
  Created: 2,
  Deleted: 3,
} satisfies typeof vscode.FileChangeType;
export const FileType = {
  Unknown: 0,
  File: 1,
  Directory: 2,
  SymbolicLink: 64,
} satisfies typeof vscode.FileType;
export const ProgressLocation = {
  SourceControl: 1,
  Window: 10,
  Notification: 15,
} satisfies typeof vscode.ProgressLocation;
export const QuickPickItemKind = {
  Separator: -1,
  Default: 0,
} satisfies typeof vscode.QuickPickItemKind;
export const StatusBarAlignment = {
  Left: 1,
  Right: 2,
} satisfies typeof vscode.StatusBarAlignment;
export const TextDocumentSaveReason = {
  Manual: 1,
  AfterDelay: 2,
  FocusOut: 3,
} satisfies typeof vscode.TextDocumentSaveReason;
export const TextEditorRevealType = {
  Default: 0,
  InCenter: 1,
  InCenterIfOutsideViewport: 2,
  AtTop: 3,
} satisfies typeof vscode.TextEditorRevealType;
export const TreeItemCollapsibleState = {
  None: 0,
  Collapsed: 1,
  Expanded: 2,
} satisfies typeof vscode.TreeItemCollapsibleState;
export const UIKind = { Desktop: 1, Web: 2 } satisfies typeof vscode.UIKind;
export const ViewColumn = {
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
} satisfies typeof vscode.ViewColumn;

// Many modules need these to load, and hardly any test looks at them.
export const CompletionItemKind: any = {};
export const SymbolInformation: any = {};
export const SymbolKind: any = {};
