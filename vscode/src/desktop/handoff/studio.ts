import type { RegisterHandoff } from "../../connection/handoff.ts";
import { studioHome } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { registerWebHandoff } from "../../web/handoff.ts";

// A browser slows down a tab in the background, so an answer can take a second.
const patience = 4000;
const pause = 3000;

// Studio Code Server is a tab in a browser, so no link of the system arrives
// here. It only takes items from the home it runs in: any other home knows this
// connection as a person, and would offer it as VS Code for the Web.
//
// The extension runs on the server, and stays there for hours after a person
// leaves the page. Home Assistant would keep offering a window that is gone. So
// this listens for as long as the window answers, and again when it comes back.
export const registerStudioHandoff: RegisterHandoff = (
  context,
  current,
  open,
  openTemplate,
) => {
  const update = registerWebHandoff(context, current, open, openTemplate);
  let home: Remote | undefined;
  let asking = false;
  let timer: NodeJS.Timeout | undefined;

  // Only the window can set a context key, so the answer comes from there.
  async function ask() {
    asking = true;
    timer = setTimeout(() => update(), patience);
    const answered = await setContext("spook.studioWindow", true).then(
      () => true,
      () => false,
    );
    clearTimeout(timer);
    asking = false;

    update(answered ? home : undefined);
    if (home) timer = setTimeout(() => void ask(), pause);
  }

  context.subscriptions.push({
    dispose() {
      home = undefined;
      clearTimeout(timer);
    },
  });

  return (remote) => {
    home = remote?.home === studioHome ? remote : undefined;
    if (!home) update();
    if (asking) return;

    clearTimeout(timer);
    if (home) void ask();
  };
};
