import * as vscode from "vscode";
import { countText, t } from "../i18n.ts";
import { prepareReplacement } from "./copilot-replacement.ts";
import { validate, validateProposalText } from "./copilot.ts";
import { possibleCredential } from "./configuration/credentials.ts";
import { flowContext } from "./configuration/package-scope.ts";
import type { ConfigurationSource } from "./configuration/workspace.ts";
import type { Draft } from "./drafts/draft.ts";
import type { HomeData } from "./home/home-data.ts";
import type { SummaryAbove } from "./summary/above.ts";
import { registerYamlReview } from "./yaml/review.ts";

type Editor = {
  // Whether it is still the same home, also while it is away.
  sameVisit(): () => boolean;
  summary: SummaryAbove;
  homeOf(doc: vscode.TextDocument): HomeData | undefined;
  tryNow(
    doc: vscode.TextDocument,
    suggested: { uri: vscode.Uri; text: () => string | undefined },
  ): Promise<void>;
  lookup(uri: vscode.Uri): Draft | undefined;
  source(doc: vscode.TextDocument): Promise<ConfigurationSource | undefined>;
};

export function registerProposalReview(
  context: vscode.ExtensionContext,
  editor: Editor,
) {
  const failed = t("Could not review this proposal.");
  const review = registerYamlReview(context, "spook-proposal", failed);
  type Pending = {
    text: string;
    whole: boolean;
    valid: () => boolean;
    focused: () => boolean;
  };
  let pending: Pending | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  let generation = 0;

  function clear() {
    if (!pending) return;
    pending = undefined;
    clearInterval(timer);
    void vscode.commands.executeCommand(
      "setContext",
      "spook.proposalReady",
      false,
    );
  }

  function enabled() {
    return (
      !disposed &&
      vscode.workspace.isTrusted &&
      vscode.workspace.getConfiguration("spook.ai").get("editorTools", true) &&
      !vscode.workspace.getConfiguration("chat").get("disableAIFeatures", false)
    );
  }

  function canReview(doc: vscode.TextDocument) {
    return (
      !doc.isClosed &&
      /\.ya?ml$/i.test(doc.uri.path) &&
      !/(?:^|\/)(?:secrets\.ya?ml$|\.storage\/)/i.test(doc.uri.path) &&
      doc.getText().length <= 1_000_000 &&
      !possibleCredential(doc.getText())
    );
  }

  // Bind the proposal to the precise editor revision and owner that received it.
  function snapshot(active: vscode.TextEditor, source?: ConfigurationSource) {
    const doc = active.document;
    const { uri, version } = doc;
    const sameVisit = editor.sameVisit();
    const draft = editor.lookup(uri);
    const revision = draft?.revision;
    return () =>
      !disposed &&
      vscode.workspace.isTrusted &&
      !doc.isClosed &&
      version === doc.version &&
      sameVisit() &&
      editor.lookup(uri) === draft &&
      draft?.revision === revision &&
      !draft?.accessIssue &&
      !draft?.busy &&
      !draft?.conflict &&
      (!source || source.current());
  }

  async function run(staged?: Pending) {
    const active = vscode.window.activeTextEditor;
    const warn = (message: string) => {
      void vscode.window.showWarningMessage(message);
    };
    const changed = () =>
      warn(t("The source changed. Review the proposal again."));
    if (!active || !vscode.workspace.isTrusted) return;
    const { document: doc, selection } = active;
    const { uri } = doc;
    const draft = editor.lookup(uri);
    const unsupported = t(
      "Open a Home Assistant configuration file or an editable draft first.",
    );
    if (
      active.selections.length !== 1 ||
      !canReview(doc) ||
      (uri.scheme === "spook" && !draft)
    )
      return warn(unsupported);
    const before = doc.getText();
    const sameEditor = snapshot(active);
    const source = draft ? undefined : await editor.source(doc);
    if (!draft && !source) return warn(unsupported);
    const current = () => sameEditor() && (!source || source.current());
    // A staged proposal waits for ten minutes. A review that is open does not.
    const focused = () =>
      current() &&
      (!staged || staged.valid()) &&
      vscode.window.activeTextEditor === active &&
      active.selections.length === 1 &&
      selection.isEqual(active.selection);
    if (!focused()) return changed();
    const yaml = staged?.text ?? (await vscode.env.clipboard.readText());
    if (!focused()) return changed();
    const prepared = prepareReplacement(
      {
        yaml,
        target: (staged?.whole ?? selection.isEmpty) ? "document" : "selection",
      },
      active,
    );
    if (!prepared)
      return warn(t("Copy one YAML block without credentials and try again."));
    const { whole, start, end, replacement, next } = prepared;
    if (next === before) {
      void vscode.window.showInformationMessage(
        t("The proposal matches the current YAML."),
      );
      return;
    }
    const original = validate(doc, draft, source);
    const proposed = validateProposalText(next, doc, draft, source);
    const blocked = proposed.findings.find(
      (f) => f.severity === "error" || f.code === "proposal.rootShape",
    );
    const remote = uri.scheme === "spook-config";
    const remarks: string[] = [];
    const priorCodes = new Set(original.findings.map((f) => f.code));
    const introduced = proposed.findings.find((f) => !priorCodes.has(f.code));
    if (!blocked && !original.truncated && introduced)
      remarks.push(
        t("New finding on line {0} ({1}).", introduced.line, introduced.code),
      );
    else if (!blocked && proposed.total > original.total)
      remarks.push(
        countText(
          proposed.total - original.total,
          "{0} finding more than now.",
          "{0} findings more than now.",
        ),
      );
    if (blocked)
      remarks.push(
        t("Cannot apply. Check line {0} ({1}).", blocked.line, blocked.code),
      );
    else if (remote)
      remarks.push(
        t("Preview only. Auto Save can write directly to Home Assistant."),
      );
    else
      remarks.push(
        draft
          ? t("Apply to the draft without publishing?")
          : t("Apply to the file? Auto Save may write it to disk."),
      );

    // The suggestion is only there as long as its review is.
    let suggested: vscode.Uri | undefined;
    const sameVisit = editor.sameVisit();
    const canTry =
      !blocked &&
      !!draft &&
      !draft.isNew &&
      (draft.kind === "automation" || draft.kind === "script");
    const show = await editor.summary.prepare({
      before,
      after: next,
      shape: source
        ? {
            context: flowContext(source),
            dashboard: source.data.area(source.path) === "dashboard",
          }
        : { kind: draft!.kind },
      home: () => editor.homeOf(doc),
      tryNow: canTry
        ? async () => {
            if (suggested)
              await editor.tryNow(doc, {
                uri: suggested,
                text: () => (suggested ? next : undefined),
              });
          }
        : undefined,
    });
    if (!focused()) return changed();
    const approved = await review(
      active,
      whole
        ? t("Review document replacement")
        : t("Review selection replacement"),
      next,
      current,
      remarks.join(" "),
      !blocked && !remote,
      {
        over: () => !sameVisit(),
        opened(original, modified) {
          suggested = modified;
          show(original, modified);
        },
      },
    );
    suggested = undefined;
    if (!approved || blocked || remote) return;
    if (!current()) return changed();
    const target = vscode.window.activeTextEditor;
    if (target?.document !== doc) return changed();
    const applied = await target.edit((edit) =>
      edit.replace(
        new vscode.Range(doc.positionAt(start), doc.positionAt(end)),
        replacement,
      ),
    );
    if (!applied) changed();
  }
  async function open(staged?: Pending) {
    try {
      await run(staged);
    } catch {
      void vscode.window.showWarningMessage(failed);
    }
  }

  function consume() {
    const staged = pending;
    if (staged?.valid() && !staged.focused()) {
      void vscode.window.showWarningMessage(
        t("Return to the editor where the proposal was staged."),
      );
      return;
    }
    clear();
    if (!staged || !staged.valid()) {
      void vscode.window.showWarningMessage(
        t("The source changed. Review the proposal again."),
      );
      return;
    }
    return open(staged);
  }

  // A dismissed notification may outlive its proposal. Capture only the
  // generation here, never the YAML or a reference to the source document.
  function notify(id: number) {
    const button = t("Review");
    void vscode.window
      .showInformationMessage(t("A YAML proposal is ready to review."), button)
      .then((answer) => {
        if (answer === button && id === generation && pending) return consume();
      });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("spook.reviewProposal", () => open()),
    vscode.commands.registerCommand("spook.reviewStagedProposal", () =>
      consume(),
    ),
    {
      dispose() {
        disposed = true;
        clear();
      },
    },
  );

  // Called only by the registered tool after its own eligibility checks.
  // Never apply, save, open a diff or change editor focus from this call.
  return function stageProposal(input: unknown, source?: ConfigurationSource) {
    const unavailable = {
      status: "unavailable",
      reason:
        "No eligible matching editor or safe YAML proposal. Nothing staged.",
    };
    const active = vscode.window.activeTextEditor;
    if (
      !enabled() ||
      !active ||
      active.selections.length !== 1 ||
      !canReview(active.document) ||
      (!source && !editor.lookup(active.document.uri))
    )
      return unavailable;
    const { document: doc, selection } = active;
    const check = snapshot(active, source);
    if (!check()) return unavailable;
    const prepared = prepareReplacement(input, active);
    if (!prepared) return unavailable;
    const { yaml: text, target, next } = prepared;
    const validation = validateProposalText(
      next,
      doc,
      editor.lookup(doc.uri),
      source,
    );
    if (
      validation.findings.some(
        (f) => f.severity === "error" || f.code === "proposal.rootShape",
      )
    ) {
      return {
        status: "invalid",
        version: doc.version,
        target,
        validation,
        reason: "Correct the findings before staging. Nothing was staged.",
      };
    }
    clear();
    const id = ++generation;
    const expires = Date.now() + 600_000;
    const valid = () =>
      generation === id &&
      enabled() &&
      check() &&
      (target === "document" ||
        (active.selections.length === 1 &&
          !active.selection.isEmpty &&
          selection.isEqual(active.selection)));
    pending = {
      text,
      whole: target === "document",
      valid: () => Date.now() < expires && valid(),
      focused: () =>
        vscode.window.activeTextEditor === active &&
        active.selections.length === 1,
    };
    // Some project and draft invalidations (notably disconnects) don't
    // produce an editor event. Recheck synchronously on consumption too.
    timer = setInterval(() => {
      if (pending && !pending.valid()) clear();
    }, 1000);
    // The menus compare this with their own document: it stays on this one.
    void vscode.commands.executeCommand("setContext", "spook.proposalReady", [
      doc.uri.toString(),
    ]);
    notify(id);
    return {
      status: "staged",
      validation,
      version: doc.version,
      target,
      expiresInSeconds: 600,
      next: "No edit or save. The user can choose Review or run Spook: Review Suggested Change… while this editor and selection remain unchanged. Do not execute the command for them.",
    };
  };
}
