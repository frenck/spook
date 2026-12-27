import { commands, type Disposable, type TreeView, window } from "vscode";

import { type Away, awayNotice } from "../connection/away.ts";
import { homeName, onHomeNames } from "../connection/home-name.ts";
import { t } from "../i18n.ts";

type Voice = {
  view: Pick<TreeView<unknown>, "visible" | "message">;
  rank: number;
  hasRows: () => boolean;
  own?: string;
};

// A short hiccup is over before anyone can read about it. Without this, the
// rows would move down and up again for every one of them.
const patience = 2000;

const voices = new Set<Voice>();
let away: Away | undefined;
let telling = false;
let timer: ReturnType<typeof setTimeout> | undefined;

// The sidebar has one voice. The first view on screen says that the home is
// away, so nobody reads the same sentence six times. A view without rows stays
// quiet, because a message there hides its buttons.
function speak() {
  const speaker = telling
    ? [...voices]
        .filter(({ view, hasRows }) => view.visible && hasRows())
        .sort((a, b) => a.rank - b.rank)[0]
    : undefined;

  for (const voice of voices) {
    const notice = away && voice === speaker && awayNotice(away);
    const message = [notice, voice.own].filter(Boolean).join(" ") || undefined;
    if (voice.view.message !== message) voice.view.message = message;
  }
}

export function sidebarVoice<Node>(
  view: TreeView<Node>,
  rank: number,
  hasRows: () => boolean,
): { say(message?: string): void } & Disposable {
  const voice: Voice = { view, rank, hasRows };
  voices.add(voice);
  const visibility = view.onDidChangeVisibility(speak);
  return {
    say(message) {
      voice.own = message;
      speak();
    },
    dispose() {
      voices.delete(voice);
      visibility?.dispose();
    },
  };
}

// Lives as long as the extension does, like the voices.
onHomeNames(speak);

export function tellSidebar(next?: Away) {
  if (!next || !away) {
    clearTimeout(timer);
    telling = false;
  }
  if (next && !away)
    timer = setTimeout(() => {
      telling = true;
      speak();
    }, patience);
  away = next;
  speak();
}

// Somebody selected something that only the home can answer.
export async function tellAway(home: Pick<Away, "home" | "name">) {
  const again = t("Try Again");
  const choice = await window.showInformationMessage(
    t(
      "{0} is not connected. This works again when it is back.",
      homeName(home),
    ),
    again,
  );
  if (choice === again) await commands.executeCommand("spook.tryAgain");
}
