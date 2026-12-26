import { t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import {
  answerOf,
  listenerRows,
  type RenderOutcome,
  renderRequest,
} from "./answer.ts";

// Home Assistant can send an event before acknowledging the subscription.
// Stop once in either order, even after cancellation or a timeout.
export function renderOnce(
  client: Pick<EditorClient, "subscribe">,
  template: string,
  timeout = 8000,
  signal?: AbortSignal,
  variables?: Record<string, unknown>,
): Promise<RenderOutcome> {
  return new Promise((resolve) => {
    let stop: (() => void | Promise<void>) | undefined;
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
    function finish(output: RenderOutcome) {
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
          renderRequest(template, variables),
          (event) => {
            const answer = answerOf(event);
            if (answer) finish(answer);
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

function typeLabel(value: unknown) {
  if (Array.isArray(value)) return t("List");
  if (typeof value === "object") return t("Mapping");
  return typeof value === "boolean" ? t("Boolean") : t("Number");
}

function resultText(value: unknown) {
  if (value === "") return t("Empty string") + '\n\n""';
  if (value === null) return t("No value") + "\n\nnull";
  if (typeof value === "string") return t("Text") + "\n\n" + value;
  return typeLabel(value) + "\n\n" + JSON.stringify(value, null, 2);
}

// An ID can be longer than the message has room for.
function shortened(name: string) {
  return name.length > 64 ? name.slice(0, 63) + "…" : name;
}

export function renderedText(output: RenderOutcome) {
  if ("error" in output) return t("Template error") + "\n\n" + output.error;

  const text = resultText(output.result);
  if (!output.listeners) return text;

  const { entities, domains } = output.listeners;
  const rows = listenerRows(
    {
      ...output.listeners,
      entities: entities.map(shortened),
      domains: domains.map(shortened),
    },
    5,
  );
  return (
    text +
    "\n\n" +
    t("Dependencies") +
    "\n\n" +
    (rows.join("\n") || t("None reported"))
  );
}
