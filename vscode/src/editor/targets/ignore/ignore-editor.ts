import {
  CodeAction,
  type CodeActionContext,
  CodeActionKind,
  commands,
  type Diagnostic,
  type ExtensionContext,
  Hover,
  languages,
  MarkdownString,
  type Position,
  type Range,
  type TextDocument,
  type Uri,
  workspace,
} from "vscode";

import type { PanelPlace } from "../../../connection/panel-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { yamlSelector } from "../../completion/source.ts";
import type { Draft } from "../../drafts/draft.ts";
import { cardMarkdown } from "../../hover/hover-markdown.ts";
import {
  leaveIgnored,
  sortedProblems,
  weighProblems,
} from "../../validation/calm/calm-problems.ts";
import { Tickets } from "../tickets.ts";
import {
  ignoreInHome,
  openPanel,
  stopIgnoring,
  type Subject,
} from "./change-ignored.ts";
import { IgnoreList } from "./ignore-list.ts";
import { quietCard } from "./ignore-words.ts";
import { type Verdict, verdict } from "./ignored.ts";
import type { fileItems } from "./items.ts";
import { missingIn } from "./missing.ts";
import { WarningPlaces } from "./warning-places.ts";

type Offer = Subject & { place?: PanelPlace };

// What to do about a warning that is not shown, by why it is not.
function wayBack(
  state: Verdict,
): { label: string; command: string; place?: PanelPlace } | undefined {
  if (state.state === "ignored")
    return workspace.isTrusted
      ? { label: t("Stop Ignoring"), command: "spook.stopIgnoring" }
      : undefined;
  if (state.state === "off")
    return {
      label: t("Open This Check in Spook’s Panel"),
      command: "spook.openIgnored",
      place: { rule: state.rule },
    };
  return {
    label: t("Open What Spook Skips"),
    command: "spook.openIgnored",
    place: "skipped",
  };
}

// What is no problem is decided once: in Spook's panel or here.
export function registerIgnore(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  itemsIn: (doc: TextDocument) => ReturnType<typeof fileItems>,
) {
  const list = new IgnoreList();
  const places = new WarningPlaces(lookup, itemsIn);
  const tickets = new Tickets<Offer>();

  // Undefined while there is an answer to wait for.
  function weigh(
    uri: Uri,
    problem: Diagnostic,
  ): { verdict: Verdict; subject?: Subject } | undefined {
    const missing = missingIn(problem);
    if (!missing || !list.home) return { verdict: { state: "shown" } };
    const item = places.itemOf(uri, problem);
    if (!item) return;
    if (item === "unsure") return { verdict: { state: "shown" } };

    list.follow(uri, item);
    if (list.ask(item)) return;
    return {
      verdict: verdict(list.answer(item), missing, () =>
        places.isSaved(uri, missing),
      ),
      subject: { item, missing },
    };
  }

  leaveIgnored((uri, problem) => {
    if (!missingIn(problem) || !list.home) return false;
    const weighed = weigh(uri, problem);
    return weighed && weighed.verdict.state !== "shown";
  });

  function wayBackLink(subject: Subject, state: Verdict) {
    const way = list.known && wayBack(state);
    if (!way) return;
    const { label, command, place } = way;
    const ticket = tickets.give({ ...subject, place });
    const link = new MarkdownString("[")
      .appendText(label)
      .appendMarkdown(
        `](command:${command}?${encodeURIComponent(JSON.stringify([ticket]))})`,
      );
    link.isTrusted = { enabledCommands: [command] };
    return link;
  }

  function quietHover(doc: TextDocument, position: Position) {
    for (const problem of sortedProblems(doc.uri).quiet) {
      if (!problem.range.contains(position)) continue;
      const weighed = weigh(doc.uri, problem);
      if (!weighed?.subject || weighed.verdict.state === "shown") continue;
      const { subject, verdict: state } = weighed;
      const { item, missing } = subject;
      const card = quietCard(missing, state, item.name(), problem.message);
      const link = wayBackLink(subject, state);
      return new Hover(
        [cardMarkdown(card), ...(link ? [link] : [])],
        problem.range,
      );
    }
  }

  function ignoreActions(
    doc: TextDocument,
    range: Range,
    { only }: CodeActionContext,
  ) {
    if (
      !workspace.isTrusted ||
      !list.known ||
      (only && !only.contains(CodeActionKind.QuickFix))
    )
      return;
    const actions = new Map<string, CodeAction>();
    for (const problem of sortedProblems(doc.uri).shown) {
      if (!problem.range.intersection(range)) continue;
      const weighed = weigh(doc.uri, problem);
      // Only what the panel has right now can be ignored there.
      if (
        !weighed?.subject ||
        weighed.verdict.state !== "shown" ||
        !weighed.verdict.finding ||
        actions.has(weighed.verdict.finding.issue)
      )
        continue;
      const action = new CodeAction(
        t("Ignore in the Whole Home…"),
        CodeActionKind.QuickFix,
      );
      // Without naming the warning it fixes, VS Code puts it behind the
      // actions that repair something.
      action.command = {
        command: "spook.ignoreInHome",
        title: action.title,
        arguments: [tickets.give(weighed.subject)],
      };
      actions.set(weighed.verdict.finding.issue, action);
    }
    return [...actions.values()];
  }

  const offered =
    (run: (offer: Offer) => unknown) => async (ticket: unknown) => {
      const offer = tickets.offerOf(ticket);
      if (offer) await run(offer);
    };

  context.subscriptions.push(
    commands.registerCommand(
      "spook.ignoreInHome",
      offered((offer) => ignoreInHome(list, offer)),
    ),
    commands.registerCommand(
      "spook.stopIgnoring",
      offered((offer) => stopIgnoring(list, offer)),
    ),
    commands.registerCommand(
      "spook.openIgnored",
      offered(({ place }) => place && openPanel(list, place)),
    ),
    languages.registerHoverProvider(yamlSelector, { provideHover: quietHover }),
    languages.registerCodeActionsProvider(
      yamlSelector,
      { provideCodeActions: ignoreActions },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    workspace.onDidSaveTextDocument((doc) => {
      places.saved(doc);
      if (list.follows(doc.uri)) weighProblems(doc.uri);
    }),
    workspace.onDidCloseTextDocument(({ uri }) => list.unfollow(uri)),
    list,
    { dispose: () => leaveIgnored() },
  );

  return {
    changeHome(next: Remote | undefined, address: string | undefined) {
      if (address !== list.home) {
        tickets.clear();
        places.changeHome(address);
      }
      list.changeHome(next, address);
    },
    changed(event: unknown) {
      list.issueChanged(event);
    },
  };
}
