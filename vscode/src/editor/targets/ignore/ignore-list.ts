import type { Uri } from "vscode";

import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import { weighProblems } from "../../validation/calm/calm-problems.ts";
import { type Answer, type Item, itemId } from "./ignored.ts";
import type { Missing } from "./missing.ts";
import { knowsIgnored, readIgnored } from "./read-ignored.ts";

// A look of Spook at the home can change thousands of issues, one by one.
const settle = 500;

// The list of Spook's panel is the list. This is what the home last told about
// it, for the items that the warnings of the open documents are about.
export class IgnoreList {
  private currentRemote: Remote | undefined;
  private currentHome: string | undefined;
  private readonly answers = new Map<string, Answer>();
  // Which question each answer is from. A slow one can be overtaken.
  private readonly answered = new Map<string, number>();
  private questions = 0;
  private readonly failed = new Set<string>();
  // Which items the warnings of each open document are about.
  private readonly followed = new Map<
    string,
    { uri: Uri; items: Map<string, Item> }
  >();
  private readonly wanted = new Map<string, Item>();
  private asking: ReturnType<typeof setTimeout> | undefined;
  private refreshing: ReturnType<typeof setTimeout> | undefined;

  get remote() {
    return this.currentRemote;
  }

  get home() {
    return this.currentHome;
  }

  // Whether the Spook in this home can tell what it ignores.
  get known() {
    return !!this.currentRemote && knowsIgnored(this.currentRemote);
  }

  // Losing the connection changes nothing on screen. Another home, or none,
  // forgets everything about this one.
  changeHome(next: Remote | undefined, address: string | undefined) {
    this.currentRemote = next;
    if (address !== this.currentHome) {
      this.currentHome = address;
      this.answers.clear();
      this.answered.clear();
      this.followed.clear();
      // What waits to be asked is about the items of the home before.
      clearTimeout(this.asking);
      this.asking = undefined;
      this.wanted.clear();
    }
    this.failed.clear();
    if (!next) return;
    if (!this.known) this.answers.clear();
    void this.refresh();
  }

  // Home Assistant tells about every issue that changes.
  issueChanged(event: unknown) {
    if (!mapping(event) || !mapping(event.data)) return;
    if (event.data.domain !== "spook") return;
    this.refreshing ??= setTimeout(() => void this.refresh(), settle);
  }

  follow(uri: Uri, item: Item) {
    const key = uri.toString();
    const entry = this.followed.get(key) ?? { uri, items: new Map() };
    this.followed.set(key, entry);
    entry.items.set(itemId(item), item);
  }

  follows(uri: Uri) {
    return this.followed.has(uri.toString());
  }

  unfollow(uri: Uri) {
    this.followed.delete(uri.toString());
  }

  answer(item: Item) {
    return this.answers.get(itemId(item));
  }

  // Asks the home about an item it told nothing about yet. False when there is
  // no answer to wait for.
  ask(item: Item) {
    const id = itemId(item);
    if (this.answers.has(id) || !this.known || this.failed.has(id))
      return false;
    this.wanted.set(id, item);
    this.asking ??= setTimeout(() => {
      this.asking = undefined;
      const items = [...this.wanted.values()];
      this.wanted.clear();
      void this.read(items);
    });
    return true;
  }

  finding(item: Item, missing: Missing, ignored: boolean) {
    return this.answer(item)?.findings.find(
      (found) =>
        found.finds === missing.finds &&
        found.ignored === ignored &&
        found.ids.includes(missing.id),
    );
  }

  async read(items: Item[]) {
    const at = this.currentRemote;
    if (!items.length || !at || !this.known) return;
    const number = ++this.questions;
    const next = await readIgnored(at, items).catch(() => undefined);
    if (this.currentRemote !== at) return;

    const ids = items
      .map(itemId)
      .filter((id) => (this.answered.get(id) ?? 0) < number);
    for (const id of ids) {
      const answer = next?.get(id);
      if (answer) {
        this.answers.set(id, answer);
        this.answered.set(id, number);
        this.failed.delete(id);
      }
      // What was known stays. Without anything known, a warning shows.
      else if (!this.answers.has(id)) this.failed.add(id);
    }
    for (const { uri, items: about } of this.followed.values())
      if (ids.some((id) => about.has(id))) weighProblems(uri);
  }

  dispose() {
    clearTimeout(this.asking);
    clearTimeout(this.refreshing);
  }

  private refresh() {
    clearTimeout(this.refreshing);
    this.refreshing = undefined;
    const open = new Map(
      [...this.followed.values()].flatMap(({ items }) => [...items]),
    );
    // An item without an open document is asked about again when it has one.
    for (const id of this.answers.keys())
      if (!open.has(id)) this.answers.delete(id);
    for (const id of this.failed) if (!open.has(id)) this.failed.delete(id);
    return this.read([...open.values()]);
  }
}
