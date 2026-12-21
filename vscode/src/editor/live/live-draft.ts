import { locale, t } from "../../i18n.ts";
import { scheduleRule } from "./schedule-condition.ts";
import { scheduleTriggerRule } from "./schedule-trigger.ts";
import { stateTriggerRule } from "./trigger-config.ts";
import { conditionRule } from "./condition-rule.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { observers, type Observer, type SourceLines } from "./observers.ts";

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
  Reading & { kind: Observer["kind"]; condition?: unknown; rule?: string };
type Watch = {
  kind: Observer["kind"];
  condition?: unknown;
  rule?: string;
  locations: SourceLines[];
  reading: Reading;
  stop?: () => void;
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
  private readonly client: Pick<EditorClient, "subscribe">;
  private readonly changed: () => void;

  constructor(client: Pick<EditorClient, "subscribe">, changed: () => void) {
    this.client = client;
    this.changed = changed;
  }

  update(text: string, previewTemplates = true) {
    this.observe({ text, start: 0, line: 0 }, previewTemplates);
  }

  updateLinked(section: Section, previewTemplates = true) {
    this.observe(section, previewTemplates);
  }

  private observe(section: Section, previewTemplates: boolean) {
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
    const observations = observers(section.text, (location, rule) => {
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
    });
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
      if (!previewTemplates && observer.type === "render_template") continue;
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
        ({ kind, locations, reading, rule, condition }) =>
          locations.map((location) => ({
            ...location,
            ...reading,
            kind,
            rule,
            condition,
          })),
      ),
    ];
  }

  private start(key: string, observer: Observer, locations: SourceLines[]) {
    const initial = pending(observer.kind, false);
    const watch: Watch = {
      kind: observer.kind,
      locations,
      condition: observer.fields.condition,
      rule:
        conditionRule(observer.fields.condition) ??
        scheduleRule(observer.fields.condition) ??
        stateTriggerRule(observer.fields.trigger) ??
        scheduleTriggerRule(observer.fields.trigger),
      reading: initial,
    };
    this.watches.set(key, watch);
    const current = () => this.watches.get(key) === watch;
    const event = (value: unknown) => {
      if (!current()) return;
      watch.reading = reading(observer.kind, value);
      clearTimeout(watch.flash);
      if (watch.reading.tone === "flash") {
        watch.flash = setTimeout(() => {
          if (!current()) return;
          watch.reading.tone = "quiet";
          this.changed();
        }, 1600);
      }
      this.changed();
    };
    void this.client.subscribe(observer.type, observer.fields, event).then(
      (stop) => {
        if (!current()) {
          stop();
          return;
        }
        watch.stop = stop;
        if (watch.reading === initial) {
          watch.reading = pending(observer.kind, true);
          this.changed();
        }
      },
      () => event(null),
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
