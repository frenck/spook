import {
  commands,
  StatusBarAlignment,
  window,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { accessible } from "../accessibility.ts";
import type { Draft } from "../drafts/draft.ts";
import { liveStates } from "../explore/tree/live-states.ts";
import type { Entity } from "../home/entities.ts";
import { entityFeed } from "../home/entity-feed.ts";
import { takingItsTime } from "../taking-its-time.ts";
import type { ExplorerFile } from "./explorer-model.ts";

// Home Assistant answers after it did the work, so the state is right behind.
const patience = 5000;

// Waits for the home to say it. Anything else is not a confirmation.
function confirmed(remote: Remote, id: string, state: string) {
  return new Promise<Entity | undefined>((resolve) => {
    let stop: (() => void) | undefined;
    let done = false;
    function finish(entity?: Entity) {
      done = true;
      clearTimeout(timer);
      stop?.();
      resolve(entity);
    }

    const timer = setTimeout(finish, patience);
    const states = new Map<string, Entity | undefined>();
    const update = entityFeed([id], states);
    remote.client
      .subscribe("subscribe_entities", { entity_ids: [id] }, (event) => {
        if (done || !update(event)) return;
        const entity = states.get(id);
        if (entity?.state === state) finish(entity);
      })
      .then(
        (unsubscribe) => {
          stop = unsubscribe;
          if (done) stop();
        },
        () => finish(),
      );
  });
}

function lostTouch(error: unknown) {
  return (
    mapping(error) &&
    (error.code === "disconnected" || error.code === "timeout")
  );
}

// Asks once. Nobody knows what a second try would do to the home.
async function turn(remote: Remote, id: string, on: boolean) {
  const unsure = () =>
    void window.showWarningMessage(
      on
        ? t(
            "Home Assistant did not confirm that {0} is on. Check it before you try again.",
            id,
          )
        : t(
            "Home Assistant did not confirm that {0} is off. Check it before you try again.",
            id,
          ),
    );
  try {
    await remote.client.request("call_service", {
      domain: "automation",
      service: on ? "turn_on" : "turn_off",
      target: { entity_id: id },
    });
  } catch (error) {
    if (lostTouch(error)) return unsure();
    void window.showErrorMessage(
      on
        ? t("Home Assistant could not turn on {0}.", id)
        : t("Home Assistant could not turn off {0}.", id),
    );
    return;
  }

  const entity = await confirmed(remote, id, on ? "on" : "off");
  if (!entity) return unsure();
  const name = entity.name ?? id;
  window.setStatusBarMessage(
    "$(check) " + (on ? t("{0} is on.", name) : t("{0} is off.", name)),
    4000,
  );
}

// Turns automations on and off, and tells in the editor when one is off.
export function registerAutomationSwitch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  // Right after a save, the message about the save says that it is off.
  toldAlready: (doc: TextDocument) => boolean,
) {
  const status = window.createStatusBarItem(
    "spook.automationOff",
    StatusBarAlignment.Left,
    87,
  );
  status.name = t("Spook automation is off");
  status.text = "$(circle-slash) " + t("Automation is off");
  status.tooltip = t(
    "It does not run by itself until you turn it on. Select to turn it on.",
  );
  status.accessibilityInformation = accessible(
    t("Automation is off"),
    status.tooltip,
  );
  status.command = "spook.turnOnAutomation";

  const live = liveStates(() => display());
  const busy = new Set<string>();
  let followed: { remote: Remote; id: string } | undefined;
  let known = "";

  function inFront() {
    const doc = window.activeTextEditor?.document;
    const draft = doc && lookup(doc.uri);
    const remote = current();
    if (
      !remote ||
      !draft ||
      draft.isNew ||
      draft.kind !== "automation" ||
      draft.home !== remote.home ||
      !validLinkId("entity", draft.ref.id)
    )
      return;
    return { doc, remote, id: draft.ref.id };
  }

  function display() {
    const front = inFront();
    const state =
      front && live.status() === "live"
        ? live.states().get(front.id)?.state
        : undefined;

    // The palette only offers what would change something.
    const next = state === "on" || state === "off" ? state : "";
    if (next !== known) {
      known = next;
      void commands.executeCommand(
        "setContext",
        "spook.automationState",
        known,
      );
    }
    if (front && state === "off" && !toldAlready(front.doc)) status.show();
    else status.hide();
  }

  function refresh() {
    const front = inFront();
    if (front?.remote !== followed?.remote || front?.id !== followed?.id) {
      followed = front;
      live.follow(front?.remote, front ? [front.id] : []);
    }
    display();
  }

  async function change(on: boolean, file?: ExplorerFile) {
    const remote = current();
    if (file && file.remote.home !== remote?.home) return;
    const id = file ? file.ref.id : inFront()?.id;
    if (!remote || !id?.startsWith("automation.") || busy.has(id)) return;

    busy.add(id);
    await takingItsTime(turn(remote, id, on)).finally(() => busy.delete(id));
  }

  context.subscriptions.push(
    status,
    window.onDidChangeActiveTextEditor(refresh),
    commands.registerCommand("spook.turnOnAutomation", (file?: ExplorerFile) =>
      change(true, file),
    ),
    commands.registerCommand("spook.turnOffAutomation", (file?: ExplorerFile) =>
      change(false, file),
    ),
    { dispose: () => live.follow(undefined, []) },
  );
  return { refresh, display };
}
