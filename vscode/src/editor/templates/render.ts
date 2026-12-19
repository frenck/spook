import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";

export type Rendered = { result: unknown } | { error: string };

// Home Assistant can send an event before acknowledging the subscription.
// Stop once in either order, even after a timeout.
export function renderOnce(
  client: Pick<EditorClient, "subscribe">,
  template: string,
  timeout = 8000,
): Promise<Rendered> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let done = false;
    const timer = setTimeout(
      () =>
        finish({ error: "Home Assistant did not return a result in time." }),
      timeout,
    );

    function finish(output: Rendered) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop?.();
      resolve(output);
    }
    void client
      .subscribe(
        "render_template",
        {
          template,
          strict: true,
          report_errors: true,
          timeout: 2,
        },
        (event) => {
          if (!mapping(event)) return;
          if (typeof event.error === "string" && event.level !== "WARNING")
            finish({ error: event.error });
          else if ("result" in event) finish({ result: event.result });
        },
      )
      .then(
        (unsubscribe) => {
          if (done) unsubscribe();
          else stop = unsubscribe;
        },
        () =>
          finish({
            error:
              "Home Assistant could not render this template. Check its syntax and your connection.",
          }),
      );
  });
}

export function renderedText(output: Rendered) {
  if ("error" in output) return "Template error\n\n" + output.error;
  const value = output.result;
  if (value === "") return 'Empty string\n\n""';
  if (value === null) return "No value\n\nnull";
  if (typeof value === "string") return "Text\n\n" + value;
  const label = Array.isArray(value)
    ? "List"
    : typeof value === "object"
      ? "Mapping"
      : typeof value === "boolean"
        ? "Boolean"
        : "Number";
  return label + "\n\n" + JSON.stringify(value, null, 2);
}
