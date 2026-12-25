import { locale, t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { conditionRule } from "./condition-rule.ts";
import { movedBlock } from "./moved-lines.ts";
import { type Observer, observers, type SourceLines } from "./observers.ts";
import { scheduleRule } from "./schedule-condition.ts";
import { scheduleTriggerRule } from "./schedule-trigger.ts";
import { stateTriggerRule } from "./trigger-config.ts";

type Section = {
  text: string;
  start: number;
  line: number;
  // Section-relative lines with ambiguous YAML scalars.
  skipLines?: Set<number>;
};

type Reading = {
  text: string;
  // What a screen reader or hover says: the kind of mark and its reading.
  description: string;
  tone: "quiet" | "pass" | "fail" | "flash";
  // Still connecting or waiting for a first result.
  pending?: boolean;
};

export type Indicator = SourceLines &
  Reading & {
    kind: Observer["kind"];
    condition?: unknown;
    rule?: string;
    // The connection is gone. This is how it was at that moment.
    asOf?: Date;
  };
type EditedDocument = [
  Parameters<typeof movedBlock>[0],
  Parameters<typeof movedBlock>[2],
];
type Watch = {
  observer: Observer;
  rule?: string;
  locations: SourceLines[];
  reading: Reading;
  asOf?: Date;
  stop?: () => void;
  // Home Assistant did not take it. While it starts, that can be too early.
  refused?: boolean;
  flash?: ReturnType<typeof setTimeout>;
};

const nouns = {
  trigger: "Trigger",
  condition: "Condition",
  template: "Template",
};

function pending(kind: Observer["kind"], connected: boolean): Reading {
  const noun = t(nouns[kind]);
  if (!connected)
    return {
      tone: "quiet",
      pending: true,
      text: t("Connecting…"),
      description: t("{0} connecting", noun),
    };
  return kind === "trigger"
    ? {
        tone: "quiet",
        pending: true,
        text: t("Listening"),
        description: t("Trigger listening for changes"),
      }
    : {
        tone: "quiet",
        pending: true,
        text: t("Waiting…"),
        description: t("{0} waiting for a result", noun),
      };
}

function reading(kind: Observer["kind"], event: unknown): Reading {
  const unavailable: Reading = {
    tone: "quiet",
    text: t("Unavailable"),
    description: t("{0} unavailable", t(nouns[kind])),
  };
  if (
    !event ||
    typeof event !== "object" ||
    "error" in event ||
    "template_errors" in event
  )
    return unavailable;
  if (kind === "trigger" && "variables" in event) {
    const time = new Date().toLocaleTimeString(locale);
    return {
      tone: "flash",
      text: t("Triggered at {0}", time),
      description: t("Trigger fired at {0}", time),
    };
  }
  if (!("result" in event)) return unavailable;
  const value = event.result;
  if (kind === "condition" && typeof value === "boolean") {
    const text = value ? t("Condition passes") : t("Condition does not pass");
    return { tone: value ? "pass" : "fail", text, description: text };
  }
  if (
    kind === "template" &&
    ["string", "boolean", "number"].includes(typeof value)
  ) {
    const text = String(value)
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .slice(0, 80);
    const shown = text || t("(empty)");
    return {
      tone: "quiet",
      text: shown,
      description: t("Template result: {0}", shown),
    };
  }
  return unavailable;
}

// One subscription per distinct expression. Moving a block or splitting the
// editor only changes where its latest reading is displayed.
export class LiveDraft {
  private notes: Indicator[] = [];
  private readonly watches = new Map<string, Watch>();
  private client?: Pick<EditorClient, "subscribe">;
  private readonly changed: () => void;
  private readonly answered: () => void;

  // An edit changes what there is to draw at once. Answers of Home Assistant
  // can come in numbers, so whoever draws can take those together.
  constructor(
    client: Pick<EditorClient, "subscribe">,
    changed: () => void,
    answered = changed,
  ) {
    this.client = client;
    this.changed = changed;
    this.answered = answered;
  }

  update(text: string) {
    this.updateLinked({ text, start: 0, line: 0 });
  }

  updateLinked(section: Section) {
    function position({
      line,
      endLine,
      templateRange,
    }: SourceLines): SourceLines {
      const location: SourceLines = {
        line: section.line + line,
        endLine: section.line + endLine,
      };
      if (templateRange)
        location.templateRange = [
          section.start + templateRange[0],
          section.start + templateRange[1],
        ];
      return location;
    }
    const wanted = new Map<
      string,
      { observer: Observer; locations: SourceLines[] }
    >();
    const notes: Indicator[] = [];
    let readable = true;
    const observations = observers(
      section.text,
      (location, rule) => {
        if (notes.length < 24)
          notes.push({
            ...location,
            kind: "condition",
            tone: "quiet",
            text: "",
            description: t("No live verdict"),
            pending: true,
            rule,
          });
      },
      () => {
        readable = false;
      },
    );
    // One unfinished line says nothing about the blocks that did not change.
    if (!readable) return this.dropUnseen();
    // A gutter icon or whole-line hover cannot identify a single member
    // of an inline YAML list. Template hovers have precise scalar ranges.
    const blocks = [...notes, ...observations.filter((o) => !o.templateRange)];
    function ambiguous(block: SourceLines) {
      const { line, endLine } = block;
      if (
        !block.templateRange &&
        blocks.some(
          (other) =>
            other !== block && other.line <= endLine && other.endLine >= line,
        )
      )
        return true;
      if (!section.skipLines?.size) return false;
      for (let i = line; i <= endLine; i++)
        if (section.skipLines.has(i)) return true;
      return false;
    }
    this.notes = notes
      .filter((note) => !ambiguous(note))
      .map((note) => ({ ...note, ...position(note) }));
    for (const observer of observations) {
      if (ambiguous(observer)) continue;
      const key = JSON.stringify([observer.type, observer.fields]);
      const match = wanted.get(key);
      const location = position(observer);
      if (match) match.locations.push(location);
      else wanted.set(key, { observer, locations: [location] });
    }
    for (const key of this.watches.keys())
      if (!wanted.has(key)) this.remove(key);
    for (const [key, { observer, locations }] of wanted) {
      const watch = this.watches.get(key);
      if (watch) watch.locations = locations;
      else this.start(key, observer, locations);
    }
    this.changed();
  }

  get indicators(): Indicator[] {
    return [
      ...this.notes,
      ...Array.from(this.watches.values()).flatMap(
        ({ observer, locations, reading, rule, asOf }) =>
          locations.map((location) => ({
            ...location,
            ...reading,
            kind: observer.kind,
            rule,
            condition: observer.fields.condition,
            asOf,
          })),
      ),
    ];
  }

  // Marks follow the text. The ones of a block somebody edits go at once, as
  // they are about text that is gone.
  move(...edit: EditedDocument) {
    const [doc, changes] = edit;
    function follow<T extends SourceLines>(blocks: T[]) {
      return blocks.flatMap((block) => {
        const place = movedBlock(doc, block, changes);
        return place ? { ...block, ...place } : [];
      });
    }
    this.notes = follow(this.notes);
    for (const watch of this.watches.values())
      watch.locations = follow(watch.locations);
  }

  // The connection is gone. The marks stay, and say from when they are.
  lose(asOf: Date) {
    this.client = undefined;
    for (const watch of this.watches.values()) {
      clearTimeout(watch.flash);
      watch.stop?.();
      watch.stop = undefined;
      if (watch.reading.tone === "flash") watch.reading.tone = "quiet";
      watch.asOf ??= asOf;
    }
  }

  // Each mark keeps its place and look until its own new answer arrives.
  resume(client: Pick<EditorClient, "subscribe">) {
    if (this.client === client) return;
    this.client = client;
    for (const [key, watch] of this.watches) this.subscribe(key, watch);
  }

  // Nothing is asked of a home for one that lost it, until it resumes.
  get connected() {
    return !!this.client;
  }

  // Only what was refused. A trigger that is wrong is refused again.
  retry() {
    for (const [key, watch] of this.watches)
      if (watch.refused) this.subscribe(key, watch);
    this.changed();
  }

  private dropUnseen() {
    for (const [key, { locations }] of this.watches)
      if (!locations.length) this.remove(key);
    this.changed();
  }

  private start(key: string, observer: Observer, locations: SourceLines[]) {
    const watch: Watch = {
      observer,
      locations,
      rule:
        conditionRule(observer.fields.condition) ??
        scheduleRule(observer.fields.condition) ??
        stateTriggerRule(observer.fields.trigger) ??
        scheduleTriggerRule(observer.fields.trigger),
      reading: pending(observer.kind, false),
    };
    this.watches.set(key, watch);
    this.subscribe(key, watch);
  }

  private subscribe(key: string, watch: Watch) {
    const { client } = this;
    if (!client) return;
    if (watch.refused) {
      watch.refused = false;
      watch.asOf = undefined;
      watch.reading = pending(watch.observer.kind, false);
    }
    const { observer, reading: initial } = watch;
    const current = () =>
      this.watches.get(key) === watch && this.client === client;
    const event = (value: unknown) => {
      if (!current()) return;
      watch.asOf = undefined;
      watch.reading = reading(observer.kind, value);
      clearTimeout(watch.flash);
      if (watch.reading.tone === "flash") {
        watch.flash = setTimeout(() => {
          if (!current()) return;
          watch.reading.tone = "quiet";
          this.answered();
        }, 1600);
      }
      this.answered();
    };
    void client.subscribe(observer.type, observer.fields, event).then(
      (stop) => {
        if (!current()) {
          stop();
          return;
        }
        watch.stop = stop;
        // A trigger is listened to again, and may stay silent for days. When
        // it last fired is still true.
        const listening = observer.kind === "trigger" && !!watch.asOf;
        const waiting = watch.reading === initial && !!initial.pending;
        if (!listening && !waiting) return;

        watch.asOf = undefined;
        if (waiting) watch.reading = pending(observer.kind, true);
        this.answered();
      },
      () => {
        if (current()) watch.refused = true;
        event(null);
      },
    );
  }

  private remove(key: string) {
    const watch = this.watches.get(key);
    this.watches.delete(key);
    clearTimeout(watch?.flash);
    watch?.stop?.();
  }

  dispose() {
    this.notes = [];
    for (const key of this.watches.keys()) this.remove(key);
  }
}
