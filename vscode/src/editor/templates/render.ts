import { t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";

export type Listeners = {
  all: boolean;
  entities: string[];
  domains: string[];
  time: boolean;
};

export type Rendered =
  { result: unknown; listeners?: Listeners } | { error: string };

export function listenersOf(value: unknown): Listeners | undefined {
  if (!mapping(value)) return;
  const { all, entities, domains, time } = value;
  if (
    typeof all !== "boolean" ||
    typeof time !== "boolean" ||
    !Array.isArray(entities) ||
    !Array.isArray(domains) ||
    !entities.every(
      (id) => typeof id === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id),
    ) ||
    !domains.every((id) => typeof id === "string" && /^[a-z0-9_]+$/.test(id))
  )
    return;
  return { all, entities, domains, time };
}

// Home Assistant can send an event before acknowledging the subscription.
// Stop once in either order, even after cancellation or a timeout.
export function renderOnce(
  client: Pick<EditorClient, "subscribe">,
  template: string,
  timeout = 8000,
  signal?: AbortSignal,
  variables?: Record<string, unknown>,
): Promise<Rendered> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let done = false;
    const timer = setTimeout(
      () =>
        finish({ error: t("Home Assistant did not return a result in time.") }),
      timeout,
    );

    async function cleanup() {
      try {
        await stop?.();
      } catch {
        // A disconnected client may already have removed the subscription.
      }
    }
    function finish(output: Rendered) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      void cleanup();
      resolve(output);
    }
    function cancel() {
      finish({ error: t("Template rendering cancelled.") });
    }
    if (signal?.aborted) return cancel();
    signal?.addEventListener("abort", cancel, { once: true });

    async function start() {
      try {
        stop = await client.subscribe(
          "render_template",
          {
            template,
            ...(variables && { variables }),
            strict: true,
            report_errors: true,
            timeout: 2,
          },
          (event) => {
            if (done || !mapping(event)) return;
            if (typeof event.error === "string" && event.level !== "WARNING")
              finish({ error: event.error });
            else if ("result" in event) {
              const listeners = listenersOf(event.listeners);
              finish({ result: event.result, ...(listeners && { listeners }) });
            }
          },
        );
        if (done) void cleanup();
      } catch {
        finish({
          error: t(
            "Home Assistant could not render this template. Check its syntax and your connection.",
          ),
        });
      }
    }
    void start();
  });
}

function resultText(value: unknown) {
  if (value === "") return t("Empty string") + '\n\n""';
  if (value === null) return t("No value") + "\n\nnull";
  if (typeof value === "string") return t("Text") + "\n\n" + value;
  const label = Array.isArray(value)
    ? t("List")
    : typeof value === "object"
      ? t("Mapping")
      : typeof value === "boolean"
        ? t("Boolean")
        : t("Number");
  return label + "\n\n" + JSON.stringify(value, null, 2);
}

function preview(values: string[]) {
  const first = values
    .slice(0, 5)
    .map((value) => (value.length > 64 ? value.slice(0, 63) + "…" : value));
  return (
    first.join(", ") +
    (values.length > first.length
      ? " " + t("and {0} more", values.length - first.length)
      : "")
  );
}

export function renderedText(output: Rendered) {
  if ("error" in output) return t("Template error") + "\n\n" + output.error;
  const text = resultText(output.result);
  if (!output.listeners) return text;
  const { all, entities, domains, time } = output.listeners;
  const details = [];
  if (all) details.push(t("All entity states"));
  else {
    if (entities.length) details.push(t("Entities · {0}", preview(entities)));
    if (domains.length) details.push(t("Domains · {0}", preview(domains)));
  }
  if (time) details.push(t("Time · every minute"));
  return (
    text +
    "\n\n" +
    t("Dependencies") +
    "\n\n" +
    (details.join("\n") || t("None reported"))
  );
}
