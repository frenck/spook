import type { Remote } from "../../connection/session.ts";
import type { Leaf } from "../explore/tree/inventory.ts";
import type { HomeData } from "../home/home-data.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { registerWhyPanel } from "./panel.ts";
import { lastDay } from "./period.ts";
import type { Place } from "./story.ts";

export function registerWhy(
  current: () => Remote | undefined,
  actions: {
    data: () => HomeData | undefined;
    line: (remote: Remote, place: Place, valid: () => boolean) => Promise<void>;
    open: (remote: Remote, match: RunMatch) => Promise<void>;
  },
) {
  const panel = registerWhyPanel(current, {
    data: actions.data,
    line: actions.line,
    // The run itself is read when it opens. This is only what finds it.
    run: (remote, { id, key, runId, at }) =>
      actions.open(remote, {
        domain: "automation",
        id,
        key,
        run: {
          id: runId,
          start: at,
          outcome: "Unknown outcome",
          failed: false,
        },
      }),
  });

  function known(leaf?: Leaf) {
    const { state, deviceClass } = leaf?.entity ?? {};
    return { state, deviceClass };
  }

  return {
    ask: (remote: Remote, id: string, leaf?: Leaf) =>
      panel.ask(remote, {
        kind: "why",
        id,
        name: leaf?.name,
        known: known(leaf),
        period: {},
      }),
    askNot: (remote: Remote, id: string, leaf?: Leaf) =>
      panel.ask(remote, {
        kind: "whyNot",
        id,
        name: leaf?.name,
        period: lastDay,
      }),
    changeHome: panel.changeHome,
    dispose: panel.dispose,
  };
}
