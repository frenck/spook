import type { EditorClient } from "../protocol/client.ts";
import { observers, type Observer } from "./observers.ts";

export type Indicator = {
  line: number;
  text: string;
  tone: "quiet" | "pass" | "fail" | "flash" | "preview";
};

type Reading = Omit<Indicator, "line">;
type Watch = {
  lines: number[];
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
    return { tone: "preview", text: `→ ${text || "(empty)"}` };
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

  update(text: string) {
    const wanted = new Map<string, { observer: Observer; lines: number[] }>();
    for (const observer of observers(text)) {
      const key = JSON.stringify([observer.type, observer.fields]);
      const match = wanted.get(key);
      if (match) match.lines.push(observer.line);
      else wanted.set(key, { observer, lines: [observer.line] });
    }
    for (const key of this.watches.keys())
      if (!wanted.has(key)) this.remove(key);
    for (const [key, { observer, lines }] of wanted) {
      const watch = this.watches.get(key);
      if (watch) watch.lines = lines;
      else this.start(key, observer, lines);
    }
    this.changed();
  }

  get indicators(): Indicator[] {
    return Array.from(this.watches.values()).flatMap(({ lines, reading }) =>
      lines.map((line) => ({ line, ...reading })),
    );
  }

  private start(key: string, observer: Observer, lines: number[]) {
    const initial: Reading = { tone: "quiet", text: "Connecting…" };
    const watch: Watch = { lines, reading: initial };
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
