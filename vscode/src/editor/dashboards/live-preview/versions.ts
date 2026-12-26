import { mapping } from "../../../protocol/values.ts";
import { applyEdits, type Edit, type Span } from "../../yaml/spans.ts";
import { checkChange, commentsIn } from "./check.ts";
import { canonical, same } from "./compare.ts";
import { foundIn } from "./outside.ts";
import { nameOf, type Trust } from "./part-reader.ts";
import { Refusal } from "./refusal.ts";
import {
  partAt,
  pathAt,
  rangeOf,
  readShown,
  type ShownDashboard,
  trustIn,
} from "./shown.ts";
import { namesIn } from "./sources.ts";
import { changeText, type EarlierVersion } from "./text-change.ts";
import {
  keysAt,
  moveEdit,
  moveOffset,
  type UndoEdit,
  wayBack,
} from "./typed.ts";

export type Version = {
  number: number;
  text: string;
  shown: ShownDashboard;
  // The same dashboard as the version before it, like after typing a comment.
  repeats: boolean;
};

// What it takes to know a version again. A parsed one is a hundred times as
// large as its text, so only the newest one stays parsed. The others are read
// again as they were shown then, also when more is fine to show by now.
type StoredVersion = EarlierVersion & {
  number: number;
  // With what is fine to show now.
  read: (text: string) => ShownDashboard;
  // How much was typed before this one.
  typed: number;
};

// A change of the page that went in, and what takes it away again.
type PageChange = {
  // The name of the dashboard before it.
  from: string;
  back: UndoEdit[];
  // How much was typed by then, this change included.
  typed: number;
};

// A page that is further behind than this asks for the newest one.
const most = 50;

const nameOfConfig = (config: unknown) => nameOf(canonical(config));

const isDashboard = (config: unknown): config is Record<string, unknown> =>
  mapping(config) && (Array.isArray(config.views) || mapping(config.strategy));

// The versions of one draft that the page got, and how to get from each of
// them to the text of now.
export function draftVersions(file: boolean) {
  let latest: Version | undefined;
  let kept: StoredVersion[] = [];
  let number = 0;
  let typed: Edit[] = [];
  let forgotten = 0;
  let own: PageChange[] = [];
  let everything = false;
  // What was added on the page itself. The person on that page saw it there
  // already.
  const made = new Set<string>();

  const typedSince = (version: StoredVersion) =>
    typed.slice(version.typed - forgotten);
  const find = (wanted: unknown) =>
    kept.find((version) => version.number === wanted);
  const shownIn = (version: StoredVersion) =>
    latest?.number === version.number ? latest.shown : version.again();

  const options = (trusted: Trust, mine: ReadonlySet<string>) =>
    everything
      ? { file }
      : {
          file,
          trusted: {
            ...trusted,
            has: (key: string) => mine.has(key) || trusted.has(key),
          },
        };

  // A picture that is put on the dashboard with the dialogs of Home Assistant
  // needs no yes. What was held back is not in what the page hands over, so it
  // does not get one this way.
  function trustNew(version: StoredVersion, config: Record<string, unknown>) {
    const known = new Set(textsIn(shownIn(version).root.value));
    for (const { key, text } of foundIn(config))
      if (!known.has(text)) made.add(key);
  }

  // Undo and redo in the preview. The text that was deleted comes back as it
  // was, wherever that is by now. Not when there was typing in that place.
  function wayBackTo(
    version: StoredVersion,
    config: unknown,
  ): Edit[] | undefined {
    const name = nameOfConfig(config);
    for (const { from, back, typed: known } of [...own].reverse()) {
      if (known > version.typed || from !== name) continue;
      const since = typed.slice(known - forgotten, version.typed - forgotten);
      const edits = back.flatMap((edit) => moveEdit(edit, since) ?? []);
      if (edits.length < back.length) continue;
      try {
        checkChange({
          before: version.text,
          after: applyEdits(version.text, edits),
          read: version.read,
          config,
          gone: edits,
          replaced: edits,
        });
        return edits;
      } catch {
        // It does not fit in what is there now.
      }
    }
  }

  // The page undoes a change, and the text of before does not fit anymore. What
  // comes back another way has to have the comments that went.
  function refuseHalfWayBack(
    version: StoredVersion,
    config: unknown,
    edits: readonly Edit[],
  ) {
    const name = nameOfConfig(config);
    const change = own.filter(({ from }) => from === name).at(-1);
    if (!change) return;
    const now = commentsIn(applyEdits(version.text, edits));
    for (const { text } of change.back)
      for (const { what } of commentsIn(text))
        if (!now.some((comment) => comment.what === what))
          throw new Refusal("unsafe");
  }

  // Whether what was typed leads from this version to the text of now. When
  // something got lost there, there is no telling where anything went.
  function leadsTo(version: StoredVersion, now: string) {
    let { text } = version;
    for (const change of typedSince(version)) text = applyEdits(text, [change]);
    return text === now;
  }

  return {
    get latest(): Version | undefined {
      return latest;
    },

    // Shows everything from now on, also what comes from another address.
    allow() {
      everything = true;
    },

    typed(changes: readonly Edit[]) {
      typed.push(...changes);
    },

    // Throws for YAML with a mistake in it. The last version stays then.
    add(text: string, trusted: Trust = trustIn([])): Version {
      const then = options(trusted, new Set(made));
      const shown = readShown(text, then);
      if (!isDashboard(shown.root.value))
        throw new Error("This is no dashboard");

      const repeats =
        !!latest && same(latest.shown.root.value, shown.root.value);
      latest = { number: ++number, text, shown, repeats };
      const version: StoredVersion = {
        number,
        text,
        names: namesIn(shown),
        again: () => readShown(text, then),
        read: (other) => readShown(other, options(trusted, made)),
        typed: forgotten + typed.length,
      };
      kept = [...kept, version].slice(-most);
      typed = typed.slice(kept[0].typed - forgotten);
      forgotten = kept[0].typed;
      own = own.filter((change) => change.typed >= forgotten);
      return latest;
    },

    // The edits for the text of now, to make it say what the page did to the
    // version it had.
    change(from: unknown, config: unknown, now: string): Edit[] {
      const version = find(from);
      if (!version) throw new Refusal("moved_on");
      // The preview would be gone, with the way back in it.
      if (!isDashboard(config)) throw new Refusal("unsafe");
      trustNew(version, config);

      const back = wayBackTo(version, config);
      const { edits, gone, replaced, guessed } = back
        ? { edits: back, gone: back, replaced: back, guessed: [] }
        : changeText(
            version.text,
            version.read,
            config,
            [...kept].reverse().filter((other) => other !== version),
          );
      if (!back) refuseHalfWayBack(version, config, edits);
      if (now === version.text) return edits;
      if (!leadsTo(version, now)) throw new Refusal("moved_on");

      let shown: ShownDashboard;
      try {
        shown = version.read(now);
      } catch {
        throw new Refusal("mistake");
      }
      const { doc } = shownIn(version);
      const since = typedSince(version);
      for (const place of guessed)
        if (!moveEdit({ ...place, text: "" }, since))
          throw new Refusal("moved_on");
      const moved = edits.map((edit) => {
        const place = moveEdit(edit, since);
        // The same place can be another option by now.
        if (
          !place ||
          keysAt(doc, edit.start) !== keysAt(shown.doc, place.start)
        )
          throw new Refusal("moved_on");
        return place;
      });
      const range = ({ start, end }: Span) => ({
        start: moveOffset(start, since),
        end: moveOffset(end, since),
      });
      try {
        checkChange({
          before: now,
          after: applyEdits(now, moved),
          read: version.read,
          gone: gone.map(range),
          replaced: replaced.map(range),
        });
      } catch {
        throw new Refusal("moved_on");
      }
      return moved;
    },

    // Remembers a change that went in, for the way back.
    changed(
      from: unknown,
      before: string,
      edits: readonly Edit[],
      now: string,
    ) {
      const version = find(from);
      if (version?.text !== before || applyEdits(before, edits) !== now) return;
      const change = {
        from: nameOfConfig(shownIn(version).root.value),
        back: wayBack(before, edits),
        typed: forgotten + typed.length,
      };
      own = [...own, change].slice(-most);
    },

    // Where a card of the page is in the text of now.
    placeOf(from: unknown, path: readonly unknown[]) {
      const version = find(from);
      const part = version && partAt(shownIn(version).root, path);
      const range = part && rangeOf(version.text, part);
      return range && moveOffset(range.start, typedSince(version));
    },

    pathAt(version: Version, offset: number) {
      return pathAt(version.text, version.shown.root, offset);
    },
  };
}

function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object")
    for (const child of Object.values(value)) yield* textsIn(child);
}
