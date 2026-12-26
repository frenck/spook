import {
  Diagnostic,
  DiagnosticSeverity,
  type ExtensionContext,
  languages,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { fewText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { referral } from "../../referral.ts";
import { checkSections } from "../configuration/check-sections.ts";
import { possibleCredential } from "../configuration/credentials.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { configurationYaml } from "../configuration/sections.ts";
import { templateBlocks } from "../configuration/template-flows.ts";
import type { Draft } from "../drafts/draft.ts";
import { calmProblems } from "../validation/calm/calm-problems.ts";
import { lineStart } from "../yaml/lines.ts";
import { rangeOf } from "../yaml/ranges.ts";
import { helperCode } from "./helper-code.ts";

type Linked = ReturnType<typeof registerLinkedEditor>["resolve"];
type Source = NonNullable<Awaited<ReturnType<Linked>>>;
type Scope = {
  kind: "automation" | "script" | "template";
  text: string;
  start: number;
};
type HelperHint = {
  from: number;
  to: number;
  helper: string;
  sources: string[];
};

// As many parts of one file as the other checks of templates ask about.
const limit = 24;

function words(helper: string, sources: string[]) {
  const about = fewText(sources);
  if (helper === "spook_time_in_state")
    return {
      page: "time-in-state",
      message: t(
        "Spook has a helper for this: Time in state. It keeps the moment {0} changed, also when Home Assistant restarts.",
        about,
      ),
    };
  if (helper === "spook_calibration")
    return {
      page: "calibration",
      message: t(
        "Spook has a helper for this: Calibration. It corrects {0} without a template.",
        about,
      ),
    };
}

// The blocks of a template entity are neither an automation nor a script. Only
// what is written out in this file goes along.
function templateScopes(doc: TextDocument, area?: string): Scope[] {
  const text = doc.getText();
  return templateBlocks(doc, area).flatMap(({ range }) => {
    if (!range) return [];
    const [first, last] = range;
    const start = lineStart(text, first);
    if (!/^ *(?:- +)?$/.test(text.slice(start, first))) return [];
    const block = " ".repeat(first - start) + text.slice(first, last);
    return possibleCredential(block)
      ? []
      : [{ kind: "template" as const, text: block, start }];
  });
}

// Says it where a template does by hand what a helper of Spook does. The home
// decides that, with what it also uses for its own list of ideas. It is advice,
// so it stays out of the way of everything that needs work.
export function registerHelperHints(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  linked: Linked,
) {
  const hints = calmProblems("spook-helpers");
  const known = new Map<
    TextDocument,
    { items: Diagnostic[]; shown?: Diagnostic[] }
  >();
  // Whether what the home said about a document is still about what is there.
  let checked = new WeakMap<TextDocument, () => boolean>();
  const pending = new Map<TextDocument, ReturnType<typeof setTimeout>>();
  const requests = new WeakMap<TextDocument, object>();
  let remote: Remote | undefined;
  let home: string | undefined;

  const file = (doc: TextDocument) =>
    doc.uri.scheme !== "spook" && /\.ya?ml$/i.test(doc.uri.path);
  const visible = (doc: TextDocument) =>
    window.visibleTextEditors.some((editor) => editor.document === doc);
  const wanted = () => {
    const checks = workspace.getConfiguration("spook.checks");
    return (
      workspace.isTrusted &&
      checks.get("askHome", true) &&
      checks.get("spookHelpers", true)
    );
  };

  function cancel(doc: TextDocument) {
    clearTimeout(pending.get(doc));
    pending.delete(doc);
    requests.delete(doc);
  }

  function forget(doc: TextDocument) {
    cancel(doc);
    known.delete(doc);
    checked.delete(doc);
    hints.delete(doc.uri);
  }

  // A line that needs work gets no advice next to it.
  function publish(doc: TextDocument) {
    const entry = known.get(doc);
    if (!entry) return;
    const problems = languages
      .getDiagnostics(doc.uri)
      .filter(({ severity }) => severity !== DiagnosticSeverity.Hint);
    const shown = entry.items.filter(
      ({ range }) =>
        !problems.some(
          (problem) =>
            problem.range.start.line <= range.end.line &&
            problem.range.end.line >= range.start.line,
        ),
    );
    if (
      shown.length === entry.shown?.length &&
      shown.every((item, index) => item === entry.shown?.[index])
    )
      return;
    entry.shown = shown;
    hints.set(doc.uri, shown);
  }

  // Only the parts with a template in them, and never a whole file.
  function scopesOf(doc: TextDocument, draft?: Draft, source?: Source) {
    const text = doc.getText();
    const scopes: Scope[] = [];
    if (draft?.kind === "automation" || draft?.kind === "script") {
      if (!possibleCredential(text))
        scopes.push({ kind: draft.kind, text, start: 0 });
    } else if (source)
      scopes.push(
        ...checkSections(doc, source.sections),
        ...templateScopes(doc, source.authoringArea),
      );
    return scopes.filter(({ text }) => /\{[{%]/.test(text)).slice(0, limit);
  }

  async function check(doc: TextDocument) {
    const at = remote;
    const draft = lookup(doc.uri);
    if (
      !at ||
      !can(at, "editor.helper_hints") ||
      (draft ? draft.home !== at.home : !file(doc))
    )
      return forget(doc);
    // What was found on the other lines stays, until this can be read again.
    if (configurationYaml(doc).errors.length) return;

    const { version } = doc;
    const request = {};
    requests.set(doc, request);
    const source = draft ? undefined : await linked(doc);
    const current = () =>
      remote === at &&
      !doc.isClosed &&
      doc.version === version &&
      lookup(doc.uri) === draft &&
      (!source || source.current());
    const latest = () => requests.get(doc) === request && current() && wanted();
    if (!latest()) return;

    const items: Diagnostic[] = [];
    for (const { kind, text, start } of scopesOf(doc, draft, source)) {
      const { hints: found } = await at.client.request<{ hints: HelperHint[] }>(
        "spook/editor/helper_hints",
        { kind, text },
      );
      if (!latest()) return;
      for (const { from, to, helper, sources } of found) {
        const about = words(helper, sources);
        if (!about) continue;
        const item = new Diagnostic(
          rangeOf(doc, { start: from, end: to }, start),
          about.message,
          DiagnosticSeverity.Hint,
        );
        item.source = "Spook";
        item.code = {
          value: helperCode,
          target: Uri.parse(referral("https://spook.boo/" + about.page)),
        };
        items.push(item);
      }
    }
    if (draft || source) checked.set(doc, current);
    known.set(doc, { items });
    publish(doc);
  }

  function schedule(doc: TextDocument) {
    if (!lookup(doc.uri) && !file(doc)) return;
    if (!wanted()) return forget(doc);
    if (!remote || !visible(doc) || checked.get(doc)?.()) return;
    cancel(doc);
    pending.set(
      doc,
      setTimeout(() => {
        pending.delete(doc);
        // Advice that does not come is nothing to show an error for.
        void check(doc).catch(() => undefined);
      }, 750),
    );
  }

  function refresh() {
    for (const doc of workspace.textDocuments) schedule(doc);
  }

  context.subscriptions.push(
    hints,
    languages.onDidChangeDiagnostics(({ uris }) => {
      if (!known.size) return;
      const changed = new Set(uris.map(String));
      for (const doc of known.keys())
        if (changed.has(doc.uri.toString())) publish(doc);
    }),
    window.onDidChangeVisibleTextEditors(refresh),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      cancel(document);
      // What still shows moved along with the text around it.
      const entry = known.get(document);
      if (entry) entry.items = entry.shown = [...hints.get(document.uri)];
      schedule(document);
    }),
    workspace.onDidCloseTextDocument(forget),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks")) refresh();
    }),
    workspace.onDidGrantWorkspaceTrust(refresh),
    {
      dispose() {
        for (const timer of pending.values()) clearTimeout(timer);
      },
    },
  );

  return {
    refresh,
    // Losing the connection changes nothing on screen. Another home, or none,
    // forgets everything about this one.
    changeHome(next: Remote | undefined, address: string | undefined) {
      // An answer from before keeps its connection in memory, also for a
      // document that is not on the screen.
      if (next !== remote) checked = new WeakMap();
      remote = next;
      if (address !== home) {
        home = address;
        known.clear();
        hints.clear();
      }
      for (const doc of [...pending.keys()]) cancel(doc);
      if (next) refresh();
    },
  };
}
