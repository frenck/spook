import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { listenersOf, type Listeners } from "./render.ts";

// From here on, a template takes long, and gets a rest before it runs again.
export const slow = 1000;
export const rest = 60_000;
// Home Assistant stops a template that takes longer. In seconds.
export const limit = 2;

export type Answer =
  | { result: unknown; listeners?: Listeners }
  // Home Assistant says what is wrong with the template.
  | { error: string }
  // Home Assistant did not take it, or stopped it.
  | { refused: unknown };

function answerOf(event: unknown): Answer | undefined {
  if (!mapping(event)) return;
  if (typeof event.error === "string")
    return event.level === "WARNING" ? undefined : { error: event.error };
  if (!("result" in event)) return;
  const listeners = listenersOf(event.listeners);
  return { result: event.result, ...(listeners && { listeners }) };
}

// What one template comes out to, from now on. One that takes long stops after
// its first result: whoever asked decides when it runs again.
export function followTemplate(
  client: Pick<EditorClient, "subscribe">,
  template: string,
  receive: (answer: Answer, long: boolean) => void,
  variables?: Record<string, unknown>,
) {
  const started = Date.now();
  let stop: (() => void) | undefined;
  let over = false;
  let confirmed = false;
  let opening = true;
  let long = false;

  function end() {
    over = true;
    stop?.();
    stop = undefined;
  }

  function tellsHowLong() {
    long ||= Date.now() - started >= slow;
  }

  function hear(event: unknown) {
    const answer = over ? undefined : answerOf(event);
    if (!answer) return;

    // What comes later comes because the home changed.
    if (opening) tellsHowLong();
    // Home Assistant tries a template before it confirms. A mistake it finds
    // on the way is not the end of that.
    if (confirmed || "result" in answer) opening = false;
    if (long && !opening) end();

    receive(answer, long);
  }

  const settled = client
    .subscribe(
      "render_template",
      {
        template,
        ...(variables && { variables }),
        strict: true,
        report_errors: true,
        timeout: limit,
      },
      hear,
    )
    .then(
      (unsubscribe) => {
        confirmed = true;
        if (opening) tellsHowLong();
        if (over) unsubscribe();
        else stop = unsubscribe;
      },
      (error: unknown) => {
        if (over) return;
        over = true;
        tellsHowLong();
        receive({ refused: error }, long);
      },
    );

  // `settled` is when Home Assistant is done with the first run.
  return { end, settled };
}
