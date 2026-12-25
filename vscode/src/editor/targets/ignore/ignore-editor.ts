import {
  CodeAction,
  CodeActionKind,
  commands,
  type Diagnostic,
  env,
  type ExtensionContext,
  Hover,
  languages,
  MarkdownString,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import { browserHome } from "../../../connection/browser.ts";
import {
  hasPanel,
  panelLink,
  type PanelPlace,
} from "../../../connection/panel-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { yamlSelector } from "../../completion/source.ts";
import type { Draft } from "../../drafts/draft.ts";
import { cardMarkdown } from "../../hover/hover-markdown.ts";
import {
  leaveIgnored,
  sortedProblems,
  weighProblems,
} from "../../validation/calm/calm-problems.ts";
import { names, question, quietCard } from "./ignore-words.ts";
import {
  type Answer,
  type Finding,
  type Item,
  itemId,
  uses,
  type Verdict,
  verdict,
} from "./ignored.ts";
import { draftItem, type fileItems, type Named } from "./items.ts";
import { type Missing, missingIn } from "./missing.ts";
import { knowsIgnored, readIgnored } from "./read-ignored.ts";

// A look of Spook at the home can change thousands of issues, one by one.
const settle = 500;

// What a link or a light bulb is about.
type Subject = { item: Named; missing: Missing };
type Offer = Subject & { place?: PanelPlace };

// Somebody decides once what is no problem: in Spook's panel or here. The list
// of the panel is the list. This only knows what the home last told about it.
export function registerIgnore(
  context: ExtensionContext,
  lookup: (uri: Uri) => Draft | undefined,
  itemsIn: (doc: TextDocument) => ReturnType<typeof fileItems>,
) {
  let home: string | undefined;
  let remote: Remote | undefined;
  const answers = new Map<string, Answer>();
  // Which question each answer is from. A slow one can be overtaken.
  const answered = new Map<string, number>();
  let questions = 0;
  const failed = new Set<string>();
  // Which items the warnings of each open document are about.
  const seen = new Map<string, { uri: Uri; items: Map<string, Item> }>();
  // Where a warning in a file belongs, or that nobody knows for sure.
  let placed = new WeakMap<Diagnostic, Named | "unsure">();
  const placing = new Set<TextDocument>();
  // The text of a file as it is on disk, for the ones that have warnings.
  const onDisk = new WeakMap<TextDocument, string>();
  const wanted = new Map<string, Item>();
  let asking: ReturnType<typeof setTimeout> | undefined;
  let refreshing: ReturnType<typeof setTimeout> | undefined;

  const knows = () => !!remote && knowsIgnored(remote);

  async function read(items: Item[]) {
    const at = remote;
    if (!items.length || !at || !knows()) return;
    const number = ++questions;
    const next = await readIgnored(at, items).catch(() => undefined);
    if (remote !== at) return;

    const ids = items
      .map(itemId)
      .filter((id) => (answered.get(id) ?? 0) < number);
    for (const id of ids) {
      const answer = next?.get(id);
      if (answer) {
        answers.set(id, answer);
        answered.set(id, number);
        failed.delete(id);
      }
      // What was known stays. Without anything known, a warning shows.
      else if (!answers.has(id)) failed.add(id);
    }
    for (const { uri, items: about } of seen.values())
      if (ids.some((id) => about.has(id))) weighProblems(uri);
  }

  function ask(item: Item) {
    wanted.set(itemId(item), item);
    asking ??= setTimeout(() => {
      asking = undefined;
      const items = [...wanted.values()];
      wanted.clear();
      void read(items);
    });
  }

  function refresh() {
    clearTimeout(refreshing);
    refreshing = undefined;
    const open = new Map([...seen.values()].flatMap(({ items }) => [...items]));
    // Nobody follows what is no longer open, so it is asked again when it is.
    for (const id of answers.keys()) if (!open.has(id)) answers.delete(id);
    for (const id of failed) if (!open.has(id)) failed.delete(id);
    return read([...open.values()]);
  }

  // Where the warnings in a file belong is read from the whole folder.
  async function place(doc: TextDocument) {
    if (placing.has(doc)) return;
    placing.add(doc);
    const { version } = doc;
    const of = home;
    const at = await itemsIn(doc).catch(() => undefined);
    placing.delete(doc);
    if (doc.isClosed || doc.version !== version || home !== of)
      return weighProblems(doc.uri);
    const { shown, quiet } = sortedProblems(doc.uri);
    for (const item of [...shown, ...quiet])
      if (missingIn(item) && !placed.has(item))
        placed.set(item, at?.(doc.offsetAt(item.range.start)) ?? "unsure");
    weighProblems(doc.uri);
  }

  const openDocument = (uri: Uri) =>
    workspace.textDocuments.find(
      (doc) => !doc.isClosed && doc.uri.toString() === uri.toString(),
    );

  // Undefined while nobody knows yet.
  function belongs(uri: Uri, item: Diagnostic): Named | "unsure" | undefined {
    if (uri.scheme === "spook") {
      const draft = lookup(uri);
      return (draft?.home === home && draft && draftItem(draft)) || "unsure";
    }
    const known = placed.get(item);
    if (known) return known;
    const doc = openDocument(uri);
    if (!doc) return "unsure";
    void place(doc);
  }

  function saved(uri: Uri, { id, written = [id] }: Missing) {
    if (uri.scheme === "spook") {
      const original = lookup(uri)?.original ?? "";
      return written.every((text) => uses(original, text) > 0);
    }
    const doc = openDocument(uri);
    if (!doc) return false;
    const text = doc.getText();
    if (!doc.isDirty) onDisk.set(doc, text);
    const disk = onDisk.get(doc) ?? "";
    // A file can hold many automations. One that names it more often than on
    // disk has a new one somewhere, and then none of them goes quiet.
    return written.every(
      (part) => uses(disk, part) > 0 && uses(text, part) <= uses(disk, part),
    );
  }

  function weigh(uri: Uri, problem: Diagnostic) {
    const missing = missingIn(problem);
    const shown: Verdict = { state: "shown" };
    if (!missing || !home) return { verdict: shown };
    const item = belongs(uri, problem);
    if (!item) return;
    if (item === "unsure") return { verdict: shown };

    const id = itemId(item);
    const key = uri.toString();
    const entry = seen.get(key) ?? { uri, items: new Map<string, Item>() };
    seen.set(key, entry);
    entry.items.set(id, item);
    const answer = answers.get(id);
    if (!answer && knows() && !failed.has(id)) {
      ask(item);
      return;
    }
    return {
      verdict: verdict(answer, missing, () => saved(uri, missing)),
      item,
      missing,
    };
  }

  leaveIgnored((uri, problem) => {
    if (!missingIn(problem) || !home) return false;
    const weighed = weigh(uri, problem);
    return weighed && weighed.verdict.state !== "shown";
  });

  // A command can be called by anything that runs in VS Code, an AI included.
  // This one changes what a whole home gets to see, so it only does what was
  // offered to a person just now, by a ticket that nobody can make up.
  const offers = new Map<string, Offer>();
  function offer(about: Offer) {
    const ticket = crypto.randomUUID();
    offers.set(ticket, about);
    for (const old of offers.keys())
      if (offers.size > 50) offers.delete(old);
      else break;
    return ticket;
  }

  const findingOf = ({ item, missing }: Subject, ignored: boolean) =>
    answers
      .get(itemId(item))
      ?.findings.find(
        (found) =>
          found.finds === missing.finds &&
          found.ignored === ignored &&
          found.ids.includes(missing.id),
      );

  // Never by itself a second time: whoever decides has to know what happened.
  async function change(at: Remote, item: Item, found: Finding, on: boolean) {
    try {
      await at.client.request("spook/editor/change_ignored", {
        issue_id: found.issue,
        findings: found.ids,
        ignored: on,
      });
      return "done";
    } catch (error) {
      const code = mapping(error) ? error.code : undefined;
      if (code === "conflict") return "changed";
      void window.showErrorMessage(
        code === "timeout" || code === "disconnected"
          ? t(
              "Home Assistant did not answer, so Spook does not know whether this changed. Look in Spook’s panel.",
            )
          : error instanceof Error
            ? error.message
            : t("Could not change what is ignored."),
      );
      return "failed";
    } finally {
      if (remote === at) await read([item]);
    }
  }

  const nothingChanged = () =>
    void window.showInformationMessage(
      t("Nothing changed. Spook’s panel does not have this any more."),
    );

  async function ignore(subject: Subject) {
    const at = remote;
    const { item, missing } = subject;
    if (!at || !knows() || !workspace.isTrusted) return;
    let changed = false;
    for (;;) {
      const found = findingOf(subject, false);
      if (!found) return nothingChanged();
      const { message, detail } = question(
        missing,
        found,
        item.name(),
        changed,
      );
      const yes = t("Ignore");
      const answer = await window.showWarningMessage(
        message,
        { modal: true, detail },
        yes,
      );
      if (answer !== yes || remote !== at || !workspace.isTrusted) return;

      const outcome = await change(at, item, found, true);
      if (outcome === "failed" || remote !== at) return;
      changed = outcome === "changed";
      if (changed) continue;
      const undo = t("Undo");
      const next = await window.showInformationMessage(
        t("Ignored in the whole home: {0}.", names(found.ids)),
        undo,
      );
      if (next !== undo || remote !== at || !workspace.isTrusted) return;
      if ((await change(at, item, found, false)) === "changed")
        nothingChanged();
      return;
    }
  }

  async function stopIgnoring(subject: Subject) {
    const at = remote;
    if (!at || !knows() || !workspace.isTrusted) return;
    const found = findingOf(subject, true);
    const outcome = found && (await change(at, subject.item, found, false));
    if (outcome === "failed" || remote !== at) return;
    if (!found || outcome === "changed") return nothingChanged();
    void window.showInformationMessage(
      t("No longer ignored: {0}.", names(found.ids)),
    );
  }

  async function openPanel(place: PanelPlace) {
    const at = remote;
    if (!at) return;
    try {
      if (!(await hasPanel(at.client)))
        throw new Error(t("This home has no Spook panel to open."));
      const base = await browserHome(at.home);
      if (!base || remote !== at) return;
      if (!(await env.openExternal(Uri.parse(panelLink(base, place)))))
        throw new Error(t("Could not open Home Assistant in your browser."));
    } catch (error) {
      if (remote === at && error instanceof Error)
        void window.showErrorMessage(error.message);
    }
  }

  // What somebody can do about it, next to why there is no line.
  function wayBack(subject: Subject, state: Verdict) {
    if (!knows()) return;
    let label = t("Stop Ignoring");
    let command = "spook.stopIgnoring";
    let place: PanelPlace | undefined;
    if (state.state === "ignored") {
      if (!workspace.isTrusted) return;
    } else {
      command = "spook.openIgnored";
      if (state.state === "off") {
        label = t("Open This Check in Spook’s Panel");
        place = { rule: state.rule };
      } else {
        label = t("Open What Spook Skips");
        place = "skipped";
      }
    }
    const ticket = offer({ ...subject, place });
    const link = new MarkdownString("[")
      .appendText(label)
      .appendMarkdown(
        `](command:${command}?${encodeURIComponent(JSON.stringify([ticket]))})`,
      );
    link.isTrusted = { enabledCommands: [command] };
    return link;
  }

  const offered =
    (run: (about: Offer) => unknown) => async (ticket: unknown) => {
      const about = typeof ticket === "string" && offers.get(ticket);
      if (about) await run(about);
    };

  context.subscriptions.push(
    commands.registerCommand("spook.ignoreInHome", offered(ignore)),
    commands.registerCommand("spook.stopIgnoring", offered(stopIgnoring)),
    commands.registerCommand(
      "spook.openIgnored",
      offered(({ place }) => place && openPanel(place)),
    ),
    languages.registerHoverProvider(yamlSelector, {
      provideHover(doc, position) {
        for (const problem of sortedProblems(doc.uri).quiet) {
          if (!problem.range.contains(position)) continue;
          const weighed = weigh(doc.uri, problem);
          if (!weighed?.item || weighed.verdict.state === "shown") continue;
          const { item, missing, verdict: state } = weighed;
          const card = quietCard(missing, state, item.name(), problem.message);
          const link = wayBack({ item, missing }, state);
          return new Hover(
            [cardMarkdown(card), ...(link ? [link] : [])],
            problem.range,
          );
        }
      },
    }),
    languages.registerCodeActionsProvider(
      yamlSelector,
      {
        provideCodeActions(doc, range, { only }) {
          if (
            !workspace.isTrusted ||
            !knows() ||
            (only && !only.contains(CodeActionKind.QuickFix))
          )
            return;
          const actions = new Map<string, CodeAction>();
          for (const problem of sortedProblems(doc.uri).shown) {
            if (!problem.range.intersection(range)) continue;
            const weighed = weigh(doc.uri, problem);
            // Only what the panel has right now can be ignored there.
            if (
              !weighed?.item ||
              weighed.verdict.state !== "shown" ||
              !weighed.verdict.finding ||
              actions.has(weighed.verdict.finding.issue)
            )
              continue;
            const { item, missing } = weighed;
            const action = new CodeAction(
              t("Ignore in the Whole Home…"),
              CodeActionKind.QuickFix,
            );
            // Without naming the warning it fixes, VS Code puts it behind the
            // actions that repair something.
            action.command = {
              command: "spook.ignoreInHome",
              title: action.title,
              arguments: [offer({ item, missing })],
            };
            actions.set(weighed.verdict.finding.issue, action);
          }
          return [...actions.values()];
        },
      },
      { providedCodeActionKinds: [CodeActionKind.QuickFix] },
    ),
    workspace.onDidSaveTextDocument((doc) => {
      if (onDisk.has(doc)) onDisk.set(doc, doc.getText());
      if (seen.has(doc.uri.toString())) weighProblems(doc.uri);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      seen.delete(doc.uri.toString());
    }),
    {
      dispose() {
        clearTimeout(asking);
        clearTimeout(refreshing);
        leaveIgnored();
      },
    },
  );

  return {
    // Losing the connection changes nothing on screen. Another home, or none,
    // forgets everything about this one.
    changeHome(next: Remote | undefined, address: string | undefined) {
      remote = next;
      if (address !== home) {
        home = address;
        answers.clear();
        answered.clear();
        seen.clear();
        offers.clear();
        // What waits to be asked is about the items of the home before.
        clearTimeout(asking);
        asking = undefined;
        wanted.clear();
        placed = new WeakMap();
      }
      failed.clear();
      if (!next) return;
      if (!knows()) answers.clear();
      void refresh();
    },
    changed(event: unknown) {
      if (!mapping(event) || !mapping(event.data)) return;
      if (event.data.domain !== "spook") return;
      refreshing ??= setTimeout(() => void refresh(), settle);
    },
  };
}
