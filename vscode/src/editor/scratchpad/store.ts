import type { Memento, SecretStorage } from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";

export type Scratch = {
  id: string;
  name?: string;
  text: string;
  // When its text last changed.
  at: number;
  // Still the text Spook put in it, so nothing is lost when it goes.
  untouched?: true;
};

type Contents = { count: number; last?: string; scratches: Scratch[] };

const key = "spook.scratches";
const countKey = "spook.scratchesCount";

export class UnreadableStore extends Error {
  constructor() {
    super(
      t(
        "Spook cannot read the scratches kept on this device. If you changed one in another tab of this browser, reload this window.",
      ),
    );
  }
}

function scratchOf(value: unknown): Scratch {
  if (
    !mapping(value) ||
    typeof value.id !== "string" ||
    typeof value.text !== "string" ||
    typeof value.at !== "number" ||
    (value.name !== undefined && typeof value.name !== "string")
  )
    throw new UnreadableStore();
  const { id, name, text, at, untouched } = value;
  return {
    id,
    ...(name !== undefined && { name }),
    text,
    at,
    ...(untouched === true && { untouched }),
  };
}

function keptOf(raw: string): Contents {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // The message of a JSON error can hold a piece of a template.
  }
  if (
    !mapping(value) ||
    typeof value.count !== "number" ||
    !Array.isArray(value.scratches)
  )
    throw new UnreadableStore();
  return {
    count: value.count,
    ...(typeof value.last === "string" && { last: value.last }),
    scratches: value.scratches.map(scratchOf),
  };
}

const sameName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

// Scratches live where drafts live: in the secret storage of VS Code. That is
// on this device, never in the home and never in Settings Sync.
//
// A tab of a browser reads that storage once and writes all of it back, so it
// can miss what another tab wrote. The number of changes is kept where every
// tab does see it. Behind on that number, nothing is written.
//
// VS Code can lose its secrets, like on a Linux without a keyring. Then a window
// is behind from its start, and no reload brings them back.
export function scratchStore(
  secrets: Pick<SecretStorage, "get" | "store" | "onDidChange">,
  state: Pick<Memento, "get" | "update">,
  {
    now = Date.now,
    // Another window of the desktop may be between its two writes.
    patience = 1000,
    // VS Code lost what was written last.
    onLost = () => {},
  } = {},
) {
  const written = () => state.get<number>(countKey) ?? 0;
  const atStart = written();
  let told = false;

  async function readOnce(): Promise<Contents> {
    const raw = await secrets.get(key);
    return raw === undefined ? { count: 0, scratches: [] } : keptOf(raw);
  }

  async function read(): Promise<Contents> {
    const first = await readOnce();
    if (first.count >= written()) return first;
    await new Promise((resolve) => setTimeout(resolve, patience));
    const kept = await readOnce();
    const count = written();
    if (kept.count >= count) return kept;
    // Another tab wrote since this one started, and that is still there.
    if (count !== atStart) throw new UnreadableStore();

    if (!told) onLost();
    told = true;
    return { ...kept, count };
  }

  // One change at a time, so a slow write never brings back older text. The
  // caller hears that one failed, and the next one still runs.
  let queue: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  async function write(kept: Contents) {
    const count = kept.count + 1;
    await secrets.store(key, JSON.stringify({ ...kept, count }));
    await state.update(countKey, count);
  }

  function change<T>(work: (kept: Contents) => T): Promise<T> {
    return inTurn(async () => {
      const kept = await read();
      const before = JSON.stringify(kept);
      const result = work(kept);
      if (JSON.stringify(kept) !== before) await write(kept);
      return result;
    });
  }

  const find = (kept: Contents, id: string) =>
    kept.scratches.find((one) => one.id === id);

  function add(kept: Contents, scratch: Omit<Scratch, "id" | "at">): Scratch {
    const added = { id: crypto.randomUUID(), ...scratch, at: now() };
    kept.scratches.push(added);
    return added;
  }

  return {
    // The one that changed last comes first.
    list: () =>
      inTurn(async () => {
        const { scratches } = await read();
        return [...scratches].sort((a, b) => b.at - a.at);
      }),

    read: (id: string) => inTurn(async () => find(await read(), id)),

    last: () =>
      inTurn(async () => {
        const kept = await read();
        return kept.last === undefined ? undefined : find(kept, kept.last);
      }),

    // An untouched or empty scratch makes place for the next one, unless it has
    // a name or is still open. Everything else stays.
    add: (
      scratch: Omit<Scratch, "id" | "at">,
      isOpen: (id: string) => boolean = () => false,
    ) =>
      change((kept) => {
        kept.scratches = kept.scratches.filter(
          ({ id, name, text, untouched }) =>
            name !== undefined || isOpen(id) || !(untouched || !text.trim()),
        );
        const added = add(kept, scratch);
        kept.last = added.id;
        return added;
      }),

    opened: (id: string) =>
      change((kept) => {
        if (find(kept, id)) kept.last = id;
      }),

    // Give the text this window had before. When another window wrote something
    // else in the meantime, that text goes on as a scratch of its own.
    write: (id: string, text: string, before?: string) =>
      change((kept) => {
        const scratch = find(kept, id);
        kept.last = id;
        if (!scratch) {
          // It was deleted, but its tab was still open and is saved now.
          const again = { id, text, at: now() };
          kept.scratches.push(again);
          return { scratch: again };
        }
        if (scratch.text === text) return { scratch };

        const theirs =
          before !== undefined && scratch.text !== before
            ? add(kept, { text: scratch.text })
            : undefined;
        scratch.text = text;
        scratch.at = now();
        delete scratch.untouched;
        return { scratch, theirs };
      }),

    // Says whether the name was free.
    rename: (id: string, name: string) =>
      change((kept) => {
        const scratch = find(kept, id);
        if (
          kept.scratches.some(
            (one) =>
              one.id !== id &&
              one.name !== undefined &&
              sameName(one.name, name),
          )
        )
          return false;
        if (scratch) scratch.name = name;
        return !!scratch;
      }),

    remove: (id: string) =>
      change((kept) => {
        const scratch = find(kept, id);
        kept.scratches = kept.scratches.filter((one) => one.id !== id);
        if (kept.last === id) delete kept.last;
        return scratch;
      }),

    putBack: (scratch: Scratch) =>
      change((kept) => {
        if (find(kept, scratch.id)) return;
        const { name } = scratch;
        // Another scratch may have the name by now.
        const taken =
          name !== undefined &&
          kept.scratches.some(
            (one) => one.name !== undefined && sameName(one.name, name),
          );
        const { name: _, ...unnamed } = scratch;
        kept.scratches.push(taken ? unnamed : scratch);
        kept.last = scratch.id;
      }),

    // Give up what cannot be read.
    startOver: () => inTurn(() => write({ count: written(), scratches: [] })),

    onDidChange: (listener: () => void) =>
      secrets.onDidChange((event) => {
        if (event.key === key) listener();
      }),
  };
}

export type ScratchStore = ReturnType<typeof scratchStore>;

// The name as it is kept, or what is wrong with it.
export function nameProblem(value: string, others: readonly Scratch[]) {
  const name = value.trim();
  if (!name || name.length > 64 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
    return t("Enter a plain name of up to 64 characters.");
  if (others.some((one) => one.name !== undefined && sameName(one.name, name)))
    return t("There is already a scratch with this name.");
}
