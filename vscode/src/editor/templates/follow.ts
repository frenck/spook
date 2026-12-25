import type { EditorClient } from "../../protocol/client.ts";
import { answerOf, renderRequest, type Answer } from "./answer.ts";

// From here on, a template takes long, and gets a rest before it runs again.
export const slow = 1000;
export const rest = 60_000;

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
    .subscribe("render_template", renderRequest(template, variables), hear)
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
