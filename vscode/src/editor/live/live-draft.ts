import type { EditorClient } from "../../protocol/client.ts";
import { observers, type Observer, type SourceLines } from "./observers.ts";

type Reading = {
  text: string;
  tone: "quiet" | "pass" | "fail" | "flash";
};

export type Indicator = SourceLines & Reading;
type Watch = {
  locations: SourceLines[];
  reading: Reading;
  stop?: () => void;
  flash?: ReturnType<typeof setTimeout>;
};

function reading(kind: Observer["kind"], event: unknown): Reading {
  const unavailable: Reading = { tone: "quiet", text: "Unavailable" };
  if (
    !event ||
    typeof event !== "object" ||
    "error" in event ||
    "template_errors" in event
  )
    return unavailable;
  if (kind === "trigger" && "variables" in event) {
    return {
      tone: "flash",
      text: `Triggered at ${new Date().toLocaleTimeString()}`,
    };
  }
  if (!("result" in event)) return unavailable;
  const value = event.result;
  if (kind === "condition" && typeof value === "boolean") {
    return value
      ? { tone: "pass", text: "Condition passes" }
      : { tone: "fail", text: "Condition does not pass" };
  }
  if (
    kind === "template" &&
    ["string", "boolean", "number"].includes(typeof value)
  ) {
    const text = String(value)
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .slice(0, 80);
    return { tone: "quiet", text: text || "(empty)" };
  }
  return unavailable;
}

// One subscription per distinct expression. Moving a block or splitting the
// editor only changes where its latest reading is displayed.
export class LiveDraft {
  private readonly watches = new Map<string, Watch>();
  private readonly client: Pick<EditorClient, "subscribe">;
  private readonly changed: () => void;

  constructor(client: Pick<EditorClient, "subscribe">, changed: () => void) {
    this.client = client;
    this.changed = changed;
  }

  update(text: string, previewTemplates = true) {
    const wanted = new Map<
      string,
      { observer: Observer; locations: SourceLines[] }
    >();
    for (const observer of observers(text)) {
      if (!previewTemplates && observer.kind === "template") continue;
      const key = JSON.stringify([observer.type, observer.fields]);
      const match = wanted.get(key);
      const { line, endLine, templateRange } = observer;
      const location = { line, endLine, templateRange };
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
    return Array.from(this.watches.values()).flatMap(({ locations, reading }) =>
      locations.map((location) => ({ ...location, ...reading })),
    );
  }

  private start(key: string, observer: Observer, locations: SourceLines[]) {
    const initial: Reading = { tone: "quiet", text: "Connecting…" };
    const watch: Watch = { locations, reading: initial };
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
          watch.reading.text =
            observer.kind === "trigger" ? "Listening" : "Waiting…";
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
    for (const key of this.watches.keys()) this.remove(key);
  }
}
