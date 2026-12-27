import type { Diagnostic, TextDocument, Uri } from "vscode";

import type { Draft } from "../../drafts/draft.ts";
import { openDocument } from "../../open-document.ts";
import {
  sortedProblems,
  weighProblems,
} from "../../validation/calm/calm-problems.ts";
import { uses } from "./ignored.ts";
import { draftItem, type fileItems, type NamedItem } from "./items.ts";
import { type Missing, missingIn } from "./missing.ts";

// Which item of the home a warning is about, and whether what it is about is
// saved already.
export class WarningPlaces {
  private readonly lookup: (uri: Uri) => Draft | undefined;
  private readonly itemsIn: (doc: TextDocument) => ReturnType<typeof fileItems>;
  private home: string | undefined;
  // Where a warning in a file belongs, or that it cannot be told for sure.
  private placed = new WeakMap<Diagnostic, NamedItem | "unsure">();
  private readonly placing = new Set<TextDocument>();
  // The text of a file as it is on disk, for the ones that have warnings.
  private readonly onDisk = new WeakMap<TextDocument, string>();

  constructor(
    lookup: (uri: Uri) => Draft | undefined,
    itemsIn: (doc: TextDocument) => ReturnType<typeof fileItems>,
  ) {
    this.lookup = lookup;
    this.itemsIn = itemsIn;
  }

  changeHome(home: string | undefined) {
    this.home = home;
    this.placed = new WeakMap();
  }

  // Undefined while the folder of the file is still being read.
  itemOf(uri: Uri, problem: Diagnostic): NamedItem | "unsure" | undefined {
    if (uri.scheme === "spook") {
      const draft = this.lookup(uri);
      return (
        (draft?.home === this.home && draft && draftItem(draft)) || "unsure"
      );
    }
    const known = this.placed.get(problem);
    if (known) return known;
    const doc = openDocument(uri);
    if (!doc) return "unsure";
    void this.place(doc);
  }

  isSaved(uri: Uri, { id, written = [id] }: Missing) {
    if (uri.scheme === "spook") {
      const original = this.lookup(uri)?.original ?? "";
      return written.every((text) => uses(original, text) > 0);
    }
    const doc = openDocument(uri);
    if (!doc) return false;
    const text = doc.getText();
    if (!doc.isDirty) this.onDisk.set(doc, text);
    const disk = this.onDisk.get(doc) ?? "";
    // A file can hold many automations. One that names it more often than on
    // disk has a new one somewhere, and then none of them goes quiet.
    return written.every(
      (part) => uses(disk, part) > 0 && uses(text, part) <= uses(disk, part),
    );
  }

  saved(doc: TextDocument) {
    if (this.onDisk.has(doc)) this.onDisk.set(doc, doc.getText());
  }

  // Where the warnings in a file belong is read from the whole folder.
  private async place(doc: TextDocument) {
    if (this.placing.has(doc)) return;
    this.placing.add(doc);
    const { version } = doc;
    const home = this.home;
    const itemAt = await this.itemsIn(doc).catch(() => undefined);
    this.placing.delete(doc);
    if (doc.isClosed || doc.version !== version || this.home !== home)
      return weighProblems(doc.uri);

    const { shown, quiet } = sortedProblems(doc.uri);
    for (const problem of [...shown, ...quiet])
      if (missingIn(problem) && !this.placed.has(problem))
        this.placed.set(
          problem,
          itemAt?.(doc.offsetAt(problem.range.start)) ?? "unsure",
        );
    weighProblems(doc.uri);
  }
}
