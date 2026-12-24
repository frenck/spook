import {
  CodeAction,
  CodeActionKind,
  commands,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import type { Away } from "../../connection/away.ts";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { tellAway } from "../away-notice.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Target } from "../targets/target-registry.ts";
import { resembles } from "../targets/target-repairs.ts";
import { requireSpook } from "../too-old.ts";
import { reportError } from "../workspace/document-commands.ts";
import { askHelper, isHelper, possibleId, startsWith } from "./questions.ts";

type Host = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
  data: () => HomeData | undefined;
  // Gives a check that fails once somebody signs out or chooses another home.
  sameVisit: () => () => boolean;
};

export type OfferHelper = (
  id: string,
  existing: Target[],
) => { action: CodeAction; first: boolean } | undefined;

// The request can have arrived with each of these.
const noAnswer = new Set<unknown>([
  "timeout",
  "disconnected",
  "invalid_response",
]);

const nameOf = (remote: Remote) =>
  displayName(remote.name, homeHost(remote.home));

// Makes the helper that a draft or a file already names. This writes to the
// home right away, so it only does what somebody just agreed to.
export function registerHelperCreation(
  context: ExtensionContext,
  { current, away, data, sameVisit }: Host,
) {
  // A command can be called by anything that runs in VS Code, an AI included.
  // This one only does what a light bulb offered, by a ticket that nobody can
  // make up.
  const offers = new Map<string, string>();
  // What was asked of the home without an answer to say what became of it.
  const unanswered = new Set<string>();

  const offer: OfferHelper = (id, existing) => {
    if (!isHelper(id) || !workspace.isTrusted || !current()) return;
    const ticket = crypto.randomUUID();
    offers.set(ticket, id);
    for (const old of offers.keys())
      if (offers.size > 50) offers.delete(old);
      else break;

    const title = t("Create This Helper…");
    const action = new CodeAction(title, CodeActionKind.QuickFix);
    action.command = {
      title,
      command: "spook.createThisHelper",
      arguments: [ticket],
    };
    // A name that is almost the same is more likely what somebody meant.
    return { action, first: !existing.some((item) => resembles(id, item.id)) };
  };

  // Looks what became of it, and never asks for it a second time.
  async function look(remote: Remote, id: string) {
    const home = nameOf(remote);
    const known = data();
    known?.invalidateTargets();
    const inventory = await known?.inventory().catch(() => undefined);
    if (current() !== remote || !unanswered.delete(id)) return;

    if (!inventory)
      void window.showWarningMessage(
        t(
          "Spook could not check whether {0} has {1}. Look there before you create it again.",
          home,
          id,
        ),
      );
    else if (
      inventory.registry.lookup("entity", id) ||
      inventory.states.has(id)
    )
      void window.showInformationMessage(t("{0} has {1} now.", home, id));
    else
      void window.showWarningMessage(
        t(
          "{0} does not have {1}. Create it again if you still want it.",
          home,
          id,
        ),
      );
  }

  async function lost(remote: Remote, id: string, connected: boolean) {
    unanswered.add(id);
    if (connected && current() === remote && !remote.starting)
      return look(remote, id);
    void window.showWarningMessage(
      t(
        "{0} did not answer, so Spook does not know whether it created {1}. Spook looks when the connection is back.",
        nameOf(remote),
        id,
      ),
    );
  }

  function tellOutcome(home: string, id: string, answer: unknown) {
    const { created, why_not, message } = mapping(answer) ? answer : {};
    if (created === id)
      return void window.showInformationMessage(
        t("Created {0} in {1}.", id, home),
      );
    if (why_not === "taken")
      throw new Error(
        t(
          "{0} already has something with the ID {1}. Nothing was created.",
          home,
          id,
        ),
      );
    if (why_not === "refused" && typeof message === "string")
      throw new Error(t("Home Assistant did not create {0}: {1}", id, message));
    if (why_not === "not_possible") throw notPossible(id);
    throw new Error(
      t(
        "Spook could not check whether {0} has {1}. Look there before you create it again.",
        home,
        id,
      ),
    );
  }

  const notPossible = (id: string) =>
    new Error(
      t(
        "Home Assistant cannot have a helper with the ID {0}. Change the ID first.",
        id,
      ),
    );

  async function create(id: string) {
    const gone = away();
    if (gone) return tellAway(gone);
    const remote = current();
    if (!remote || !workspace.isTrusted) return;
    requireSpook(remote, "editor.create_helper", "createHelper");
    if (!possibleId(id)) throw notPossible(id);

    const visit = sameVisit();
    const helper = await askHelper(id);
    if (!helper || !visit()) return;

    const home = nameOf(remote);
    const yes = t("Create");
    const answer = await window.showWarningMessage(
      t("Create {0} in {1}?", id, home),
      {
        modal: true,
        detail: [
          t("This changes {0} right away, not when you save.", home),
          startsWith(id),
        ]
          .filter(Boolean)
          .join(" "),
      },
      yes,
    );
    if (answer !== yes || !visit()) return;
    if (current() !== remote || !workspace.isTrusted)
      throw new Error(t("The connection changed. Nothing was created."));

    let result: unknown;
    try {
      result = await remote.client.request("spook/editor/create_helper", {
        entity_id: id,
        helper,
      });
    } catch (error) {
      const code = mapping(error) ? error.code : undefined;
      if (!noAnswer.has(code)) throw error;
      if (visit()) await lost(remote, id, code === "timeout");
      return;
    }
    if (visit()) tellOutcome(home, id, result);
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.createThisHelper",
      async (ticket: unknown) => {
        const id = typeof ticket === "string" && offers.get(ticket);
        if (!id) return;
        try {
          await create(id);
        } catch (error) {
          await reportError(error);
        }
      },
    ),
  );

  return {
    offer,
    // A home that is starting does not have everything yet.
    changeHome(remote?: Remote) {
      if (!remote || remote.starting) return;
      for (const id of unanswered) void look(remote, id);
    },
    clear() {
      offers.clear();
      unanswered.clear();
    },
  };
}
