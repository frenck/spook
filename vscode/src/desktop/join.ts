import { commands, type ExtensionContext, window } from "vscode";

import type { Address } from "../connection/home.ts";
import { homeName, homeNameAndAddress } from "../connection/home-name.ts";
import { HomeProblem, sessionChangedText } from "../connection/home-problem.ts";
import { rememberJoined } from "../connection/joined.ts";
import { asking } from "../connection/open-questions.ts";
import type { Remote } from "../connection/session.ts";
import type { VersionStore } from "../editor/drafts/history/versions.ts";
import { clearHomePins } from "../editor/workspace/clear-pins.ts";
import { joinFolders } from "../editor/workspace/home-workspace.ts";
import { joinPins, pinsThatDoNotFit } from "../editor/workspace/join-pins.ts";
import { countText, t } from "../i18n.ts";
import { addressesOf, type Homes, type SavedHome } from "./homes.ts";
import type { Session } from "./oauth.ts";
import { askJoin } from "./questions.ts";
import type { savedSignIn } from "./sign-in.ts";
import { whoIs } from "./who.ts";

type Deps = {
  context: ExtensionContext;
  homes: Homes;
  versions: VersionStore;
  twin: ReturnType<typeof savedSignIn>["twin"];
  keepBoth: (from: string, into: string) => Promise<boolean>;
  prove: (address: Address, session: Session) => Promise<void>;
  // At any address of the home that takes it, and at least where it is now.
  revoke: (home: SavedHome, session: Session, now?: Address) => Promise<void>;
};

// Two homes that are both saved here can turn out to be one. That is no reason
// to stop the person, so it is a notification, once there is a connection.
export async function offerJoin(
  remote: Remote,
  current: () => boolean,
  deps: Deps,
) {
  const { homes, twin } = deps;
  const others = (await homes.saved()).some(({ home }) => home !== remote.home);
  if (!others) return;
  const answer = await whoIs(remote);
  if (!answer || !current()) return;
  const found = await twin(remote, answer, AbortSignal.timeout(30_000));
  if (!found || !current()) return;

  const { other, certain } = found;
  const join = t("Use One Home…");
  const apart = t("Keep Apart");
  const choice = await asking(
    window.showInformationMessage(
      t(
        "{0} and {1} are the same home. Spook can use both addresses for one home.",
        homeNameAndAddress(other.home),
        homeNameAndAddress(remote.home),
      ),
      join,
      apart,
    ),
  );
  if (choice === apart)
    await homes.keepApart(other.home, other.refreshToken, [remote.home]);
  if (choice === join && current())
    await joinHomes(remote, other, certain, deps);
}

// The home of this connection stays. Everything of the other one is added to
// it first, and only then does the other one go.
async function joinHomes(
  remote: Remote,
  other: SavedHome,
  certain: boolean,
  deps: Deps,
) {
  const { context, homes, versions } = deps;
  const { home: into, address } = remote;
  const { home: from } = other;
  const kept = await homes.get(into);
  if (!kept) return;

  const [problems, dropped, strangers] = await Promise.all([
    pinsThatDoNotFit(context, from, into),
    versions.crowded?.(from, into) ?? 0,
    notThisHome(other, kept, deps),
  ]);
  if (problems.length)
    problems.push(t("Remove some of them in either home, and connect again."));
  if (strangers.length)
    problems.push(
      ...strangers,
      t(
        "When that is not an address of {0} any more, remove it in Manage Saved Homes, and connect again.",
        homeName(from),
      ),
    );
  if (problems.length) {
    void window.showWarningMessage(t("These homes cannot be joined yet."), {
      modal: true,
      detail: problems.join("\n\n"),
    });
    return;
  }

  const choice = await askJoin({
    home: from,
    address,
    certain,
    notes: [
      dropped
        ? countText(
            dropped,
            "Together they have more earlier versions than Spook keeps. The oldest one is deleted.",
            "Together they have more earlier versions than Spook keeps. The {0} oldest ones are deleted.",
          )
        : "",
      t("This window then reloads. Drafts that are not saved yet stay."),
    ],
  });
  if (choice === "apart")
    await homes.keepApart(from, other.refreshToken, [into]);
  if (choice !== "join") return;

  // Before it is decided, this can still stop without a trace.
  if (!(await deps.keepBoth(from, into).catch(() => false))) {
    void window.showWarningMessage(t("These homes cannot be joined yet."), {
      modal: true,
      detail: t(
        "An item has unsaved changes in both homes, and Spook could not keep them as local drafts. Save or close its tabs, and connect again.",
      ),
    });
    return;
  }
  if (!(await homes.join(kept, other).catch(() => false))) {
    void window.showWarningMessage(sessionChangedText(from));
    return;
  }
  await finishJoins(deps, address);
  await commands.executeCommand("workbench.action.reloadWindow");
}

// The other home had these addresses, and from here on they get the sign-in of
// the one that stays. Those that answer now show first that they know it. The
// rest does that as soon as it answers.
async function notThisHome(other: SavedHome, kept: SavedHome, { prove }: Deps) {
  const looked = await Promise.allSettled(
    addressesOf(other).map((address) => prove(address, kept)),
  );
  return looked.flatMap((result) =>
    result.status === "rejected" && result.reason instanceof HomeProblem
      ? [result.reason.message]
      : [],
  );
}

type Finishing = Pick<Deps, "context" | "homes" | "versions" | "revoke">;

// Moves what homes had that are part of another one by now. Each of these can
// be done twice, so a window that closed halfway is no problem: the next one
// that starts goes on with it. With `now`, the address this window is connected
// through, it reloads right after this.
export async function finishJoins(
  { context, homes, versions, revoke }: Finishing,
  now?: Address,
) {
  for (const saved of await homes.saved())
    for (const other of saved.joining ?? []) {
      const [from, into] = [other.home, saved.home];
      try {
        await rememberJoined(context.globalState, from, into);
        await versions.adopt?.(from, into);
        await joinPins(context, from, into);
        await joinFolders(context, from, into);
        await clearHomePins(context, from);
      } catch {
        void window.showWarningMessage(
          t(
            "Not everything of a home you joined with {0} has moved yet. Spook goes on with it the next time VS Code starts.",
            homeName(into),
          ),
        );
        continue;
      }
      const ended = await revoke(saved, other, now).then(
        () => true,
        () => false,
      );
      // A message would be gone after the reload. The next start tries it once
      // more, and tells it when that fails too.
      if (!ended && now) continue;
      await homes.joined(into, from);
      if (!ended)
        void window.showWarningMessage(
          t(
            "Spook could not end the old session of {0}, so it can still be active. Revoke it in your Home Assistant profile.",
            homeName(into),
          ),
        );
    }
}
