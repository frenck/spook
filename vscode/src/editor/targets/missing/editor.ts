import {
  commands,
  type ExtensionContext,
  Range,
  type TextDocument,
  type Uri,
  type ViewColumn,
  window,
  workspace,
  WorkspaceEdit,
} from "vscode";

import { countText, listText, t } from "../../../i18n.ts";
import { registerYamlReview } from "../../yaml/review.ts";
import type { TargetSource } from "../target-fixes.ts";
import {
  availableReplacement,
  type EntityRenames,
  type Inventory,
} from "../target-health.ts";
import { checkReplaceable } from "../target-repairs.ts";
import { appliedText } from "../text-edits.ts";
import { otherMentions, type Replacement, replacementEdits } from "./edits.ts";
import { catalogsFor, fitsWhereUsed } from "./fits.ts";
import {
  independent,
  itemKey,
  type MissingItem,
  missingItems,
} from "./items.ts";
import { askReplacement, type Choice } from "./question.ts";
import { placesOf, usesText } from "./uses.ts";

type Targets = {
  resolve: (doc: TextDocument) => Promise<TargetSource | undefined>;
  renamed: EntityRenames["lookup"];
};

// What somebody chose, by what is missing and not by where it is written. So
// it outlives a change of the text, and a home that was away for a moment.
type Session = {
  uri: Uri;
  viewColumn?: ViewColumn;
  choices: Map<string, Choice>;
  // The question on screen when it stopped.
  at?: string;
  visit: number;
};

type Found = { inventory: Inventory; items: MissingItem[] };

// Entities of the devices and places that somebody chose already.
function nearby({ inventory }: Found, items: MissingItem[], chosen: Choices) {
  const near = new Set<string>();
  for (const item of items) {
    const id = chosen.get(itemKey(item))?.id;
    if (!id || item.kind === "entity") continue;
    for (const member of inventory.registry.members?.(item.kind, id) ?? [])
      near.add(member);
  }
  return near;
}
type Choices = ReadonlyMap<string, Choice>;

function firstOpen(items: MissingItem[], choices: Choices, from = 0) {
  return items.findIndex(
    (item, index) => index >= from && !choices.has(itemKey(item)),
  );
}

export function registerMissingReplacement(
  context: ExtensionContext,
  { resolve, renamed }: Targets,
) {
  const review = registerYamlReview(
    context,
    "spook-missing",
    t("Could not show the difference."),
  );
  let running = false;
  let visit = 0;
  let close: (() => void) | undefined;

  // Everything the questions need to know about the text as it is now.
  async function read(doc: TextDocument) {
    const { version } = doc;
    const text = doc.getText();
    const source = await resolve(doc);
    if (!source) throw new Error(t("Could not verify the current targets."));
    const { data, kind, sections } = source;

    const current = () =>
      !doc.isClosed &&
      doc.version === version &&
      source.current() &&
      !source.busy?.();
    function check() {
      if (current()) return;
      throw new Error(
        doc.isClosed || doc.version !== version
          ? t("The YAML changed while you were choosing.")
          : t("The connection to your home changed while you were choosing."),
      );
    }

    check();
    checkReplaceable(text, kind);
    const references = independent(doc, source);
    const places = placesOf(text, kind, sections);
    const catalogs = await catalogsFor(data, places);
    check();

    return {
      text,
      kind,
      current,
      check,
      async missing(): Promise<Found> {
        const inventory = await data.inventory().catch(() => undefined);
        check();
        if (!inventory)
          throw new Error(t("Could not verify the current targets."));
        const items = missingItems(references, inventory, { lookup: renamed });
        return { inventory, items };
      },
      forget: () => data.invalidateTargets(),
      about(item: MissingItem, inventory: Inventory) {
        const { renamedTo } = item;
        const away =
          renamedTo && !availableReplacement(inventory, "entity", renamedTo);
        return [
          usesText(places, item),
          ...(away ? [t("Renamed to {0}, which is disabled.", renamedTo)] : []),
          ...(source.ignored?.(item) ? [t("Ignored in Spook’s panel.")] : []),
        ];
      },
      fits: (item: MissingItem, inventory: Inventory) =>
        fitsWhereUsed(item, places, catalogs, inventory),
    };
  }
  type Page = Awaited<ReturnType<typeof read>>;

  // Go through the questions. Says whether somebody got to the end.
  async function choose(
    page: Page,
    found: Found,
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

  function chosen(items: MissingItem[], choices: Choices): Replacement[] {
    return items.flatMap((item) => {
      const id = choices.get(itemKey(item))?.id;
      return id ? [{ item, id }] : [];
    });
  }

  // Everything is still missing, and what comes in its place is still there.
  function stillRight(
    { items, inventory }: Found,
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

  // Says whether this is done. If not, somebody may want to continue.
  async function replace(session: Session) {
    const { uri, viewColumn, choices } = session;
    const active = window.activeTextEditor;
    const doc =
      active?.document.uri.toString() === uri.toString()
        ? active.document
        : await workspace.openTextDocument(uri);
    const page = await read(doc);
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
      const next = appliedText(page.text, edits);
      checkReplaceable(next, page.kind);

      // Somebody can look at another file while a question is open.
      const editor =
        window.activeTextEditor?.document === doc
          ? window.activeTextEditor
          : await window.showTextDocument(doc, { viewColumn, preview: false });
      const others = otherMentions(next, replacements);
      const approved = await review(
        editor,
        t("Replace missing items"),
        next,
        () => page.current() && session.visit === visit,
        [
          t(
            "To replace: {0}. To leave as is: {1}.",
            replacements.length,
            found.items.length - replacements.length,
          ),
          ...(returned.size
            ? [t("In your home by now: {0}.", listText([...returned]))]
            : []),
          ...(others
            ? [
                countText(
                  others,
                  "{0} other mention stays, like in a comment or a template that Spook cannot be sure about.",
                  "{0} other mentions stay, like in a comment or a template that Spook cannot be sure about.",
                ),
              ]
            : []),
          doc.uri.scheme === "spook"
            ? t("Apply to the draft without publishing?")
            : t("Apply to the file? Auto Save may write it to disk."),
        ].join(" "),
      );
      if (session.visit !== visit) return false;
      page.check();
      if (!approved) return false;

      // The difference can be open for a while. When the home is not the same
      // anymore, ask again instead of writing less than somebody agreed to.
      page.forget();
      const latest = await page.missing();
      if (session.visit !== visit) return false;
      if (!stillRight(latest, replacements)) {
        start = -1;
        continue;
      }

      const edit = new WorkspaceEdit();
      for (const { start, end, text } of edits)
        edit.replace(
          doc.uri,
          new Range(doc.positionAt(start), doc.positionAt(end)),
          text,
        );
      if (!(await workspace.applyEdit(edit)))
        throw new Error(t("VS Code could not apply the reviewed changes."));
      return true;
    }
  }

  // Closing a question by accident should not cost anybody their choices. A
  // new visit to a home starts without them.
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
      stopped(
        session,
        error instanceof Error
          ? error.message
          : t("Could not change this target."),
      );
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
