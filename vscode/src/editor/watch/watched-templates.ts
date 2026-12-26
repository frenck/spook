import { type SecretStorage, workspace } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { type Running, templateRunner } from "./running.ts";
import {
  limit,
  type StoredPins,
  type TemplatePin,
  templatePins,
} from "./storage.ts";

export type Template = Running & TemplatePin;

type Options = {
  current: () => Remote | undefined;
  // Templates only run while Watch is on the screen.
  visible: () => boolean;
  // One of the rows has a new result.
  updated: () => void;
  // The list, or what is known about storing it, is different.
  changed: () => void;
};

// The account says yes to sending this template in its name. Everyone who said
// so before stays in the list.
function agreed(
  { paused: _, accounts = [], ...pin }: TemplatePin,
  account?: string,
): TemplatePin {
  if (!account) return { ...pin, accounts };
  const others = accounts.filter((id) => id !== account);
  return { ...pin, accounts: [...others, account].slice(-10) };
}

// The templates on the watch list of the connected home: what is stored, and
// the subscriptions of the ones on the screen.
export class WatchedTemplates {
  readonly rows = new Set<Template>();
  trouble: StoredPins["trouble"];
  private readonly options: Options;
  private readonly pins: ReturnType<typeof templatePins>;
  private readonly runner: ReturnType<typeof templateRunner>;
  private remote?: Remote;
  private away = false;
  private loading?: Promise<void>;
  // Only the newest list counts: a change here is newer than a read that
  // started before it.
  private changes = 0;
  private reads = 0;
  private visit = {};

  constructor(secrets: SecretStorage, options: Options) {
    this.options = options;
    this.pins = templatePins(secrets);
    this.runner = templateRunner(options.updated);
  }

  // Tells when any window stored a list, this one included.
  onStored(run: () => void) {
    return this.pins.onChange(run);
  }

  // Says whether it is still the same visit to the same home.
  visiting() {
    const here = this.visit;
    return () => here === this.visit;
  }

  // Another account did not agree to send this one in its own name.
  foreign({ accounts }: Template) {
    const account = this.remote?.account;
    return !!account && !accounts?.includes(account);
  }

  held(row: Template) {
    return !!row.paused || this.foreign(row);
  }

  find(template: string) {
    return [...this.rows].find((row) => row.template === template);
  }

  // The first read of this visit. It waits for one that is on its way.
  load(remote: Remote) {
    return (this.loading ??= this.read(remote));
  }

  // The list as another window left it.
  reread() {
    if (this.loading && this.remote) void this.read(this.remote);
  }

  lose() {
    this.away = true;
    for (const row of this.rows) this.runner.lose(row);
  }

  connect(remote?: Remote) {
    if (this.remote?.home !== remote?.home) this.clear();
    else if (this.remote !== remote) {
      // What could not be read before gets another try.
      if (this.trouble) this.loading = undefined;
      for (const row of this.rows) this.runner.lose(row);
    }
    this.remote = remote;
    this.away = false;
  }

  clear() {
    this.remote = undefined;
    this.away = false;
    this.loading = this.trouble = undefined;
    this.changes++;
    this.visit = {};
    for (const row of this.rows) this.runner.forget(row);
    this.rows.clear();
  }

  followAll() {
    for (const row of this.rows) this.follow(row);
  }

  // Says whether the row was still there, and whether another window gave it a
  // name in the meantime. Then that name stays.
  async rename(row: Template, previous: string | undefined, name: string) {
    let renamedElsewhere = false;
    const found = await this.changeRow(row, (pin) => {
      renamedElsewhere = pin.name !== previous;
      if (!renamedElsewhere) return { ...pin, name: name || undefined };
    });
    return { found, renamedElsewhere };
  }

  async resume(row: Template) {
    // The yes is from whoever was signed in at that moment.
    const account = this.remote?.account;
    await this.changeRow(row, (pin) => agreed(pin, account));
  }

  async pause(row: Template) {
    // Stop first. Storing it can wait for something else.
    row.paused = true;
    this.runner.forget(row);
    this.options.changed();
    await this.changeRow(row, (pin) => ({ ...pin, paused: true }));
  }

  // Says whether there was room for it.
  async add(template: string, account?: string) {
    let full = false;
    await this.change((pins) => {
      const known = pins.find((pin) => pin.template === template);
      const pin = agreed(known ?? { template }, account);
      // Another window can have added it during the question.
      if (known) return pins.map((item) => (item === known ? pin : item));
      full = pins.length >= limit;
      return full ? undefined : [...pins, pin];
    });
    return !full;
  }

  async move(row: Template, direction: -1 | 1) {
    await this.change((pins) => {
      const from = pins.findIndex((pin) => pin.template === row.template);
      const to = from + direction;
      if (from < 0 || !pins[to]) return;
      const moved = [...pins];
      [moved[from], moved[to]] = [pins[to], pins[from]];
      return moved;
    });
  }

  async remove(row: Template) {
    await this.change((pins) =>
      pins.filter((pin) => pin.template !== row.template),
    );
  }

  private follow(row: Template) {
    const { remote } = this;
    if (this.held(row)) return this.runner.forget(row);
    // Nothing runs while the home is away, and what is there stays.
    if (
      this.away ||
      !remote ||
      remote !== this.options.current() ||
      !workspace.isTrusted
    )
      return;
    if (this.options.visible()) this.runner.start(row, remote.client);
    else this.runner.halt(row);
  }

  // Keep live subscriptions attached to the rows that stay.
  private replace(stored: StoredPins) {
    const before = new Map([...this.rows].map((row) => [row.template, row]));
    this.trouble = stored.trouble;
    this.rows.clear();
    for (const { template, name, paused, accounts } of stored.pins) {
      const row: Template = before.get(template) ?? { template };
      before.delete(template);
      Object.assign(row, { name, paused, accounts });
      this.rows.add(row);
    }
    for (const row of before.values()) this.runner.forget(row);
    this.followAll();
    this.options.changed();
  }

  private async read(remote: Remote) {
    const mine = ++this.reads;
    const before = this.changes;
    const stored = await this.pins.list(remote.home);
    if (mine === this.reads && before === this.changes) this.replace(stored);
  }

  private async change(
    edit: Parameters<ReturnType<typeof templatePins>["change"]>[1],
  ) {
    if (!this.remote) return;
    const mine = ++this.changes;
    const stored = await this.pins.change(
      this.remote.home,
      edit,
      this.visiting(),
    );
    if (stored && mine === this.changes) this.replace(stored);
  }

  // Changes one row, and says whether it was still there.
  private async changeRow(
    row: Template,
    edit: (pin: TemplatePin) => TemplatePin | undefined,
  ) {
    let found = false;
    await this.change((pins) => {
      const pin = pins.find(({ template }) => template === row.template);
      found = !!pin;
      const next = pin && edit(pin);
      return next && pins.map((item) => (item === pin ? next : item));
    });
    return found;
  }
}
