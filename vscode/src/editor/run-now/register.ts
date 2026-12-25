import {
  commands,
  window,
  workspace,
  type Disposable,
  type TextEditor,
  type Uri,
} from "vscode";
import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { listText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { actionMetadata } from "../home/action-catalog.ts";
import type { HomeData } from "../home/home-data.ts";
import { tellAway } from "../away-notice.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import {
  dryRunAnswer,
  type DryRunAnswer,
  type DryRunQuestion,
  type Kind,
} from "../dry-run/facts.ts";
import { showFailure } from "../open-update.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { requireSpook } from "../too-old.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import type { savedItems } from "../workspace/open-in-home-assistant.ts";
import { runOnce, type Outcome } from "./answer.ts";
import {
  askFields,
  forgetOthers,
  type Before,
  type Filled,
} from "./ask-fields.ts";
import { scriptField, type ScriptField } from "./fields.ts";
import { delaysOf } from "./lines.ts";
import { effects, question, type Conditions, type Told } from "./question.ts";

// Going to the run by itself is only for somebody who is still there, right
// after the button. Later it would take the screen from what they do now.
const moment = 3000;

type Item = { home: string; ref: DocumentRef; key: string; kind: Kind };

// One in a YAML file. What runs is what Home Assistant has loaded of it.
export type FileItem = Item & {
  name: string;
  // The text of it now, where Home Assistant would read the same in it.
  config: () => Record<string, unknown> | undefined;
};

type Host = ReturnType<typeof savedItems> & {
  // Nothing for what is not a YAML file of the home.
  inFile: (
    remote: Remote,
    target: Uri | ExplorerFile | undefined,
  ) => Promise<FileItem | { refused: string } | undefined>;
  current: () => Remote | undefined;
  homeData: () => HomeData | undefined;
  away: () => Away | undefined;
  nameOf: (id: string) => string | undefined;
  open: (
    remote: Remote,
    match: RunMatch,
    visit?: undefined,
    valid?: () => boolean,
  ) => Promise<void>;
};

// What there is to ask about: the version that runs, and what it does now.
type Asked = {
  revision: string;
  detail: string;
  // The same with the exact actions and IDs.
  exactly: string;
  // What it says without its times, what it does to what, and how long each of
  // its delays takes.
  says: string;
  does: string;
  delays: number[];
  at: number;
};

// Whether what somebody said yes to is still what happens. A delay until a
// moment of the clock gets shorter while they read. That is no change, and
// asking again for it would never end.
function same(asked: Asked, now: Asked) {
  const passed = (now.at - asked.at) / 1000 + 1;
  return (
    now.revision === asked.revision &&
    now.says === asked.says &&
    now.does === asked.does &&
    now.delays.length === asked.delays.length &&
    now.delays.every(
      (seconds, index) => Math.abs(seconds - asked.delays[index]) <= passed,
    )
  );
}

function byHand(name: string) {
  return t(
    "{0} was not run: it is written by hand in a YAML file. Run it from that file, in the folder of your configuration.",
    name,
  );
}

// A message can stay for as long as somebody likes. Nothing waits for it: until
// then, the same item can be run again.
function offer(
  shown: Thenable<string | undefined>,
  button: string,
  act: () => Thenable<unknown>,
) {
  void (async () => {
    try {
      if ((await shown) === button) await act();
    } catch (error) {
      showFailure(error, t("Could not load the runs."));
    }
  })();
}

export function registerRunNow(host: Host): Disposable {
  const busy = new Set<string>();

  function connected(home: string, kind: Kind) {
    const remote = host.current();
    if (remote?.home === home) return remote;
    throw new Error(
      t("Connect to the home that owns this {0} first.", t(kind)),
    );
  }

  function showRuns(remote: Remote, { ref, key }: Item) {
    return commands.executeCommand("spook.showItemRuns", {
      remote,
      ref,
      savedKey: key,
    });
  }

  function openInHomeAssistant(remote: Remote, item: Item) {
    return commands.executeCommand("spook.openInHomeAssistant", {
      remote,
      ref: item.ref,
      savedKey: item.key,
    });
  }

  function offerHomeAssistant(remote: Remote, item: Item, text: string) {
    const open = t("Open in Home Assistant");
    offer(window.showWarningMessage(text, open), open, () =>
      openInHomeAssistant(remote, item),
    );
  }

  // Nothing ran, and why. Always sure of that.
  function refuse(
    remote: Remote,
    item: Item | FileItem,
    name: string,
    because: string,
  ) {
    const tell = (text: string) => void window.showWarningMessage(text);
    if ("config" in item)
      switch (because) {
        case "not_saved":
          return tell(
            t(
              "{0} was not run: Home Assistant has not loaded it. Reload it in Home Assistant first.",
              name,
            ),
          );
        case "invalid":
        case "invalid_no_reason":
          return tell(
            t(
              "{0} was not run: Home Assistant could not load it. Check it, and reload it there.",
              name,
            ),
          );
        // Its editor in Home Assistant only opens what is saved there.
        case "needs_fields":
          return tell(
            t("{0} was not run: it has fields that need a value.", name),
          );
      }

    switch (because) {
      case "not_saved":
        return tell(
          t("{0} was not run: Home Assistant does not have it any more.", name),
        );
      case "not_managed":
        return tell(byHand(name));
      case "not_loaded":
        return tell(
          t(
            "{0} was not run: Home Assistant has another version loaded than the one that is saved. Reload it in Home Assistant, or save it again.",
            name,
          ),
        );
      case "invalid":
      case "invalid_no_reason":
        return tell(
          t("{0} was not run: the saved version is not valid.", name),
        );
      case "saved_unreadable":
        return tell(
          t("{0} was not run: the saved version could not be read.", name),
        );
      case "needs_fields":
        return offerHomeAssistant(
          remote,
          item,
          t("{0} was not run: it has fields that need a value.", name),
        );
      case "too_slow":
        return tell(
          t("{0} was not run: Home Assistant is too busy right now.", name),
        );
      default:
        return tell(t("{0} was not run.", name));
    }
  }

  async function dryRun(remote: Remote, asked: DryRunQuestion) {
    return dryRunAnswer(
      await takingItsTime(remote.client.request("spook/editor/dry_run", asked)),
      asked.kind,
    );
  }

  // Home Assistant checks what a device needs by setting it up. That is
  // somebody else's decision, also when it is only to look.
  async function mayCheck(names: string[], name: string) {
    const go = t("Continue");
    return (
      (await window.showWarningMessage(
        t("Let Home Assistant set up what {0} needs?", name),
        {
          modal: true,
          detail: t(
            "To tell what this does, Home Assistant has to check it. That can set up or install: {0}.",
            listText(names),
          ),
        },
        go,
      )) === go
    );
  }

  function conditionsOf(answer: DryRunAnswer): Conditions | undefined {
    if (answer.told !== "run") return "unknown";
    const says = answer.run.conditions?.says;
    return says === "skipped" ? "unknown" : says;
  }

  // The fields of a script, as Home Assistant tells everybody who can call it.
  // The walk has them in the order of the script. Without one, they are asked
  // for all the same.
  async function fieldsOf(
    home: HomeData,
    key: string,
    name: string,
    told: Told | undefined,
  ): Promise<ScriptField[]> {
    function cannotRead(): never {
      throw new Error(
        t("Spook could not read the fields of {0}. Try again.", name),
      );
    }

    const { services } = await home.actions();
    const found = actionMetadata(services, "script." + key)?.fields;
    // Not knowing them is something else than a script without fields.
    if (!told && !mapping(found)) return cannotRead();
    const known = mapping(found) ? found : {};
    const keys = told?.fields.map((field) => field.key) ?? Object.keys(known);
    return keys.map((field) => {
      const metadata = known[field];
      if (!mapping(metadata)) return cannotRead();
      return scriptField(field, metadata);
    });
  }

  // Runs one item, after a question that says what that does. Every step that
  // is not sure ends it.
  async function ask(remote: Remote, picked: Item | FileItem) {
    let item = picked;
    const { kind, key } = item;
    const inFile = "config" in item ? item : undefined;
    const lost = () => host.current() !== remote;
    let name = inFile?.name ?? host.nameOf(item.ref.id) ?? item.ref.id;
    // The integrations somebody said Home Assistant may set up, and no others.
    let check_devices: string[] = [];
    // What the script gets. It is about the fields somebody was asked for, and
    // gone when this is over.
    let filled: (Filled & { fields: ScriptField[] }) | undefined;
    const before = new Map<string, Before>();

    // What it does now. Nothing back means that somebody was told why not.
    async function look(): Promise<Asked | undefined> {
      const about = { kind, key, ...(inFile && { loaded: true }) };
      const config = inFile?.config();
      const answers = await Promise.all([
        dryRun(remote, {
          ...about,
          ...(config && { config }),
          trigger: { by_hand: true },
          skip_conditions: true,
          check_devices,
          ...(filled && { variables: filled.variables }),
        }),
        // Run skips the conditions at the top. Only what they say now is
        // of use, and only an automation has them.
        kind === "automation"
          ? dryRun(remote, { ...about, check_devices }).then(
              conditionsOf,
              (): Conditions => "unknown",
            )
          : undefined,
      ]).catch((error) => {
        if (!lost()) throw error;
      });
      if (!answers || lost()) return;
      const [answer, checked] = answers;
      if (answer.id) {
        name = answer.name ?? host.nameOf(answer.id) ?? answer.id;
        item = { ...item, ref: { kind, id: answer.id } };
      }

      if (answer.told === "asks") {
        const { integrations } = answer;
        if (integrations.every(({ domain }) => check_devices.includes(domain)))
          return;
        const names = integrations.map((needed) => needed.name);
        if (!(await mayCheck(names, name))) return;
        check_devices = integrations.map(({ domain }) => domain);
        return look();
      }

      if (answer.told === "nothing" && answer.why.code !== "too_slow")
        return void refuse(remote, item, name, answer.why.code);
      const { saved, loaded } = answer;
      let revision: string;
      if (inFile) {
        if (!loaded) return void refuse(remote, item, name, "");
        revision = loaded.revision;
      } else {
        if (!saved?.there)
          return void refuse(remote, item, name, saved?.why.code ?? "");
        if (!saved.loaded) return void refuse(remote, item, name, "not_loaded");
        revision = saved.revision;
      }

      const told = answer.told === "run" ? answer : undefined;
      if (kind === "script" && (filled || told?.fields.length !== 0)) {
        const home = host.homeData();
        const fields =
          home &&
          (await fieldsOf(home, key, name, told).catch((error) => {
            if (!lost()) throw error;
          }));
        if (!fields || lost()) return;

        // One that lost all its fields has to let go of what was filled in too.
        const others = filled
          ? JSON.stringify(filled.fields) !== JSON.stringify(fields)
          : fields.length > 0;
        if (others) {
          forgetOthers(before, filled?.fields ?? [], fields);
          const answers = await askFields({
            name,
            fields,
            home,
            before,
            lost,
            elsewhere: inFile
              ? undefined
              : () => void openInHomeAssistant(remote, item),
          });
          if (!answers) return;
          filled = { ...answers, fields };
          return look();
        }
      }

      const edited = !inFile && (await host.hasLocalChanges(item));
      const shown = {
        kind,
        answer: told,
        conditions: checked,
        values: filled?.lines,
        // Left out only when Home Assistant itself says that they are the same.
        runs:
          inFile && !loaded?.same
            ? ("loaded" as const)
            : edited
              ? ("without_edits" as const)
              : undefined,
      };
      return {
        revision,
        detail: question(shown),
        exactly: question({ ...shown, exact: true }),
        says: question({ ...shown, clock: false }),
        does: told ? effects(told) : "",
        delays: told ? delaysOf(told.run.steps) : [],
        at: Date.now(),
      };
    }

    const run = t("Run Now");
    let changed = false;
    let asked = await look();
    while (asked && !lost()) {
      const answer = await window.showWarningMessage(
        t("Run {0} now?", name),
        {
          modal: true,
          detail: changed
            ? t("This changed while you were looking. It does this now.") +
              "\n\n" +
              asked.detail
            : asked.detail,
        },
        run,
      );
      if (answer !== run) return;
      if (lost()) break;

      // Somebody may have looked at it for a while. It only runs when it still
      // does exactly what they said yes to.
      const now = await look();
      if (!now || lost()) break;
      changed = !same(asked, now);
      if (changed) {
        // Reading the same words again tells nobody what is different.
        if (now.says === asked.says && now.does !== asked.does)
          now.detail = now.exactly;
        asked = now;
        continue;
      }

      const pressed = { at: Date.now(), front: window.activeTextEditor };
      const result = await takingItsTime(
        runOnce(remote, {
          kind,
          key,
          revision: now.revision,
          ...(inFile && { loaded: true as const }),
          ...(filled && { variables: filled.variables }),
        }),
      );
      // Saved or loaded by somebody else in the last moment.
      if (result.started === "no" && result.because === "changed" && !lost()) {
        changed = true;
        asked = await look();
        continue;
      }
      return after(remote, item, name, result, pressed);
    }
    if (lost())
      void window.showWarningMessage(
        t(
          "{0} was not run: the connection to your home changed. Try again.",
          name,
        ),
      );
  }

  async function after(
    remote: Remote,
    item: Item,
    name: string,
    result: Outcome,
    pressed: { at: number; front?: TextEditor },
  ) {
    const { kind, key, ref } = item;
    const runs = t("Show Runs…");
    const offerRuns = (shown: Thenable<string | undefined>) =>
      offer(shown, runs, () => showRuns(remote, item));

    if (result.started === "no")
      return refuse(remote, item, name, result.because);
    if (result.started === "unknown")
      return offerRuns(
        window.showWarningMessage(
          t(
            "Spook does not know whether {0} ran. Look at its runs before you run it again.",
            name,
          ),
          runs,
        ),
      );

    const { run, running, keepsRuns } = result;
    if (!run) {
      const text = running
        ? t("{0} is still running.", name)
        : keepsRuns
          ? t(
              "Home Assistant was asked to run {0}. Spook did not find its run.",
              name,
            )
          : t(
              "Home Assistant was asked to run {0}. It keeps no runs of it, so Spook cannot tell more.",
              name,
            );
      if (!keepsRuns) return void window.showInformationMessage(text);
      return offerRuns(window.showInformationMessage(text, runs));
    }

    const match: RunMatch = {
      domain: kind,
      id: ref.id,
      key,
      // The run itself is read when it opens. This is only what finds it.
      run: { ...run, outcome: "Unknown outcome", failed: false },
    };
    const offerRun = (text: string) => {
      const open = t("Open Run");
      offer(window.showInformationMessage(text, open), open, () =>
        host.open(connected(remote.home, kind), match),
      );
    };
    if (running) return offerRun(t("{0} is still running.", name));

    let late = false;
    try {
      await host.open(remote, match, undefined, () => {
        late ||=
          Date.now() - pressed.at > moment ||
          window.activeTextEditor !== pressed.front;
        return !late;
      });
    } catch {
      return offerRuns(
        window.showWarningMessage(
          t("{0} ran. Spook could not open its run.", name),
          runs,
        ),
      );
    }
    if (late || host.current() !== remote) offerRun(t("{0} ran.", name));
  }

  async function runNow(target?: Uri | ExplorerFile) {
    if (!workspace.isTrusted) return;

    let working: string | undefined;
    try {
      const remote = host.current();
      const away = host.away();
      if (!remote) return void (away && (await tellAway(away)));

      const inFile = await host.inFile(remote, target);
      if (inFile && "refused" in inFile)
        return void window.showWarningMessage(inFile.refused);
      const item = inFile ?? (await host.selected(target));
      const { kind } = item.ref;
      if (kind !== "automation" && kind !== "script")
        throw new Error(t("Open an automation or script first."));
      connected(item.home, kind);
      requireSpook(remote, "editor.dry_run", "runNow");
      requireSpook(remote, "editor.run_now", "runNow");

      // A second press while the first is on its way does nothing.
      const id = JSON.stringify([item.home, kind, item.key]);
      if (busy.has(id)) return;
      busy.add(id);
      working = id;
      await ask(remote, { ...item, kind });
    } catch (error) {
      // The home only opens what it can edit. That is no answer to a run.
      if (
        target &&
        "ref" in target &&
        mapping(error) &&
        error.code === "not_editable"
      )
        void window.showWarningMessage(byHand(target.ref.id));
      else showFailure(error, t("Could not run this."));
    } finally {
      if (working) busy.delete(working);
    }
  }

  return commands.registerCommand("spook.runNow", runNow);
}
