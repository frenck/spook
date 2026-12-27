import {
  commands,
  type ExtensionContext,
  type TextDocument,
  type Uri,
  type ViewColumn,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import { countText, listText, t } from "../../../i18n.ts";
import { messageOf } from "../../../protocol/values.ts";
import { rangeOf } from "../../yaml/ranges.ts";
import { registerYamlReview } from "../../yaml/review.ts";
import { applyEdits } from "../../yaml/spans.ts";
import { availableReplacement } from "../target-health.ts";
import { checkReplaceable } from "../target-repairs.ts";
import { otherMentions, type Replacement, replacementEdits } from "./edits.ts";
import { itemKey, type MissingItem } from "./items.ts";
import {
  type MissingTargets,
  type Page,
  readPage,
  type Targets,
} from "./page.ts";
import { askReplacement, type Choice } from "./question.ts";

// The replacements that were chosen, by what is missing and not by where it is
// written. So they outlive a change of the text, and a home that was away for a
// moment.
type Session = {
  uri: Uri;
  viewColumn?: ViewColumn;
  choices: Map<string, Choice>;
  // The question on screen when it stopped.
  at?: string;
  visit: number;
};

type Choices = ReadonlyMap<string, Choice>;

// Entities of the devices and places that were chosen already.
function nearby(
  { inventory }: MissingTargets,
  items: MissingItem[],
  chosen: Choices,
) {
  const near = new Set<string>();
  for (const item of items) {
    const id = chosen.get(itemKey(item))?.id;
    if (!id || item.kind === "entity") continue;
    for (const member of inventory.registry.members(item.kind, id) ?? [])
      near.add(member);
  }
  return near;
}

function firstOpen(items: MissingItem[], choices: Choices, from = 0) {
  return items.findIndex(
    (item, index) => index >= from && !choices.has(itemKey(item)),
  );
}

function chosen(items: MissingItem[], choices: Choices): Replacement[] {
  return items.flatMap((item) => {
    const id = choices.get(itemKey(item))?.id;
    return id ? [{ item, id }] : [];
  });
}

// Everything is still missing, and what comes in its place is still there.
function stillRight(
  { items, inventory }: MissingTargets,
  replacements: Replacement[],
) {
  const missing = new Set(items.map(itemKey));
  return replacements.every(
    ({ item, id }) =>
      missing.has(itemKey(item)) &&
      availableReplacement(inventory, item.kind, id),
  );
}

function nothingMissing() {
  void window.showInformationMessage(
    t("What you chose for is no longer missing. Nothing is replaced."),
  );
  return true;
}

// What to know before saying yes to the difference.
function reviewNote(
  doc: TextDocument,
  about: {
    replaced: number;
    left: number;
    returned: string[];
    mentions: number;
  },
) {
  const { replaced, left, returned, mentions } = about;
  const lines = [t("To replace: {0}. To leave as is: {1}.", replaced, left)];
  if (returned.length)
    lines.push(t("In your home by now: {0}.", listText(returned)));
  if (mentions)
    lines.push(
      countText(
        mentions,
        "{0} other mention stays, like in a comment or a template that Spook cannot be sure about.",
        "{0} other mentions stay, like in a comment or a template that Spook cannot be sure about.",
      ),
    );
  lines.push(
    doc.uri.scheme === "spook"
      ? t("Apply to the draft without publishing?")
      : t("Apply to the file? Auto Save may write it to disk."),
  );
  return lines.join(" ");
}

export function registerMissingReplacement(
  context: ExtensionContext,
  targets: Targets,
) {
  const review = registerYamlReview(
    context,
    "spook-missing",
    t("Could not show the difference."),
  );
  let running = false;
  let visit = 0;
  let close: (() => void) | undefined;

  // Goes through the questions. Says whether all of them got an answer.
  async function choose(
    page: Page,
    found: MissingTargets,
    session: Session,
    start: number,
    note?: string,
  ) {
    const { choices } = session;
    const { items, inventory } = found;
    let index = start;
    while (index >= 0) {
      const item = items[index];
      const key = itemKey(item);
      session.at = key;
      const answer = await askReplacement(
        {
          item,
          inventory,
          hints: {
            renamed: item.renamedTo,
            fits: page.fits(item, inventory),
            near: nearby(found, items, choices),
          },
          number: index + 1,
          total: items.length,
          about: [...(note ? [note] : []), ...page.about(item, inventory)],
          before: choices.get(key),
          canFinish:
            [...choices.values()].some(({ id }) => id) &&
            items.some(
              (other) => other !== item && !choices.has(itemKey(other)),
            ),
        },
        (hide) => {
          close = hide;
        },
      );
      close = undefined;
      note = undefined;
      if (!answer || session.visit !== visit) return false;
      if (answer === "finish") return true;
      if (answer === "back") {
        index--;
        continue;
      }
      choices.set(key, answer);
      page.check();
      index = firstOpen(items, choices, index + 1);
      if (index < 0) index = firstOpen(items, choices);
    }
    return true;
  }

  // Says whether this is done. If not, there is something to continue with.
  async function replace(session: Session) {
    const { uri, viewColumn, choices } = session;
    const active = window.activeTextEditor;
    const doc =
      active?.document.uri.toString() === uri.toString()
        ? active.document
        : await workspace.openTextDocument(uri);
    const page = await readPage(doc, targets);
    let found = await page.missing();
    if (!found.items.length) return nothingMissing();

    const asked = found.items.findIndex((item) => itemKey(item) === session.at);
    let start = asked >= 0 ? asked : firstOpen(found.items, choices);
    let note: string | undefined;
    const returned = new Set<string>();
    for (;;) {
      if (!(await choose(page, found, session, start, note))) return false;
      const before = chosen(found.items, choices);
      if (!before.length) return true;

      // The questions can outlive a change in the home.
      page.forget();
      found = await page.missing();
      if (session.visit !== visit) return false;
      const { items, inventory } = found;
      for (const { item } of before)
        if (!items.some((other) => itemKey(other) === itemKey(item)))
          returned.add(item.id);
      const gone = chosen(items, choices).find(
        ({ item, id }) => !availableReplacement(inventory, item.kind, id),
      );
      if (gone) {
        choices.delete(itemKey(gone.item));
        note = t("{0} is no longer in this home. Choose again.", gone.id);
        start = items.indexOf(gone.item);
        continue;
      }

      const replacements = chosen(found.items, choices);
      if (!replacements.length) return nothingMissing();
      const edits = replacementEdits(page.text, replacements);
      const next = applyEdits(page.text, edits);
      checkReplaceable(next, page.kind);

      // Another file can be on the screen while a question is open.
      const editor =
        window.activeTextEditor?.document === doc
          ? window.activeTextEditor
          : await window.showTextDocument(doc, { viewColumn, preview: false });
      const approved = await review(
        editor,
        t("Replace missing items"),
        next,
        () => page.current() && session.visit === visit,
        reviewNote(doc, {
          replaced: replacements.length,
          left: found.items.length - replacements.length,
          returned: [...returned],
          mentions: otherMentions(next, replacements),
        }),
      );
      if (session.visit !== visit) return false;
      page.check();
      if (!approved) return false;

      // The difference can be open for a while. When the home is not the same
      // anymore, ask again instead of writing less than was agreed to.
      page.forget();
      const latest = await page.missing();
      if (session.visit !== visit) return false;
      if (!stillRight(latest, replacements)) {
        start = -1;
        continue;
      }

      const edit = new WorkspaceEdit();
      for (const change of edits)
        edit.replace(doc.uri, rangeOf(doc, change), change.text);
      if (!(await workspace.applyEdit(edit)))
        throw new Error(t("VS Code could not apply the reviewed changes."));
      return true;
    }
  }

  // Closing a question by accident should not cost the choices that were made.
  // A new visit to a home starts without them.
  function stopped(session: Session, reason?: string) {
    if (session.visit !== visit) return;
    const count = [...session.choices.values()].filter(({ id }) => id).length;
    if (!count) {
      if (reason) void window.showWarningMessage(reason);
      return;
    }
    const again = t("Continue");
    void window
      .showInformationMessage(
        [
          ...(reason ? [reason] : []),
          countText(
            count,
            "Nothing is replaced yet. You chose {0} replacement.",
            "Nothing is replaced yet. You chose {0} replacements.",
          ),
        ].join(" "),
        again,
      )
      .then((answer) => {
        if (answer === again && session.visit === visit) return run(session);
      });
  }

  async function run(session: Session) {
    if (running) {
      void window.showInformationMessage(
        t("A replacement review is already open."),
      );
      return;
    }
    running = true;
    try {
      if (!(await replace(session))) stopped(session);
    } catch (error) {
      stopped(session, messageOf(error, t("Could not change this target.")));
    } finally {
      running = false;
    }
  }

  context.subscriptions.push(
    commands.registerCommand("spook.replaceMissing", (uri: Uri) =>
      run({
        uri,
        viewColumn: window.activeTextEditor?.viewColumn,
        choices: new Map(),
        visit,
      }),
    ),
  );

  // Signing out, another account or another home.
  return function clear() {
    visit++;
    close?.();
  };
}
