import {
  ViewColumn,
  window,
  workspace,
  type TextDocumentChangeEvent,
  type WebviewPanel,
} from "vscode";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { ghostFolder, type Mood } from "../../pages/ghost.ts";
import { mapping } from "../../protocol/values.ts";
import { answerTargets, besideAnswer } from "../answer/panel.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import { homeClockNotice, homeMoment } from "../home-time.ts";
import { plain, speaker, type Labels } from "../why/speaker.ts";
import type { Row } from "../why/story.ts";
import { compareStory } from "./compare-story.ts";
import {
  dryRunAnswer,
  type DryRunAnswer,
  type DryRunQuestion,
} from "./facts.ts";
import { tryPage } from "./page.ts";
import { aboutText, runStory, type RunAnswer, type Spot } from "./story.ts";
import {
  Gone,
  Mistake,
  nameOf,
  showSpot,
  textOf,
  type Subject,
  type Written,
} from "./subject.ts";
import {
  fillIn,
  pretendedIn,
  triggerKey,
  triggerName,
  valuesOf,
  type Known,
  type Value,
} from "./values.ts";
import { reasonWords } from "./words.ts";

// How long to wait after the last key before looking whether the text is still
// the one of the answer.
const quiet = 300;

const title = () => t("What Would This Do Now?");

type Told = {
  answer: DryRunAnswer;
  question: DryRunQuestion;
  labels?: Labels;
  entities: ReadonlyMap<string, Entity>;
  // What was filled in when it was asked.
  changed: ReadonlyMap<string, string>;
};

// The answer about a text. Or why there is none: the YAML itself has a mistake,
// or the home did not answer.
type Shown = { text?: string } & (
  { told: Told; written: Written } | { wrong: string; at?: number }
);

type Place = Spot | { offset: number };

// With the integrations somebody said may be set up. That is about this one
// question: the home asks again when the text names a device of another.
type How = { compare?: boolean; devices?: string[] };

type View = { result: string; rows: Row<Place>[]; notes: string[] };

// The words of the home for a problem that is about the YAML, not about what
// somebody filled in.
const aboutYaml = new Set(["invalid", "invalid_no_reason"]);

export function registerTryPanel(
  current: () => Remote | undefined,
  data: () => HomeData | undefined,
) {
  let open:
    | {
        panel: WebviewPanel;
        changeHome: (next?: Remote, away?: string) => void;
        ask: (remote: Remote, subject: Subject, how?: How) => void;
      }
    | undefined;

  function show(first: Remote, asked: Subject) {
    let remote = first;
    let subject = asked;
    const panel = window.createWebviewPanel(
      "spook.tryNow",
      title(),
      ViewColumn.Beside,
      {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: ghostFolder(),
      },
    );
    const targets = answerTargets<Place>();
    let shown: Shown | undefined;
    let name: string | undefined;
    let values: Value[] = [];
    // What somebody filled in stays until they put it back.
    const changed = new Map<string, string>();
    // Somebody chose to ask without a trigger.
    let noTrigger = false;
    let asking = false;
    let offline = false;
    let request = 0;
    let drawn: object = {};
    // Whether the text changed since it was read for the answer on screen.
    let touched = false;
    let stale = false;
    let looking: ReturnType<typeof setTimeout> | undefined;

    const present = () => open?.panel === panel;
    const valid = () => present() && !offline && current() === remote;

    function rowOf(row: Row<Place>): object {
      const label = t("Show Line");
      return {
        text: row.text,
        more: row.more ?? [],
        rows: (row.rows ?? []).map(rowOf),
        buttons: row.line
          ? [
              {
                label,
                target: targets.add(row.line),
                describe: label + ": " + plain(row.text),
              },
            ]
          : [],
      };
    }

    const headingText = () =>
      name ??
      (subject.kind === "script" ? t("This script") : t("This automation"));

    function knownOf({ answer, labels, entities }: Told): Known {
      const names = new Map(answer.entities);
      // The answer names what the walk came across. A trigger can watch more.
      for (const id of "triggers" in answer
        ? answer.triggers.flatMap(({ watches }) => watches)
        : [])
        if (!names.has(id)) {
          const entity = entities.get(id);
          names.set(id, { name: entity?.name ?? id });
        }
      return {
        speak: speaker(answer, names, labels, answer.askedAt),
        labels,
        entities,
      };
    }

    function story({ told, written }: Extract<Shown, { told: Told }>): View {
      const { answer, question } = told;
      const { speak } = knownOf(told);
      if (answer.told === "run") {
        const pretended = pretendedIn(question);
        return question.compare
          ? compareStory(
              answer,
              { saved: savedConfig(answer), now: written.config },
              speak,
              pretended,
              subject.where,
            )
          : runStory(answer, written.config, speak, pretended);
      }

      const words = reasonWords({
        entity: speak.entity,
        state: speak.state,
        step: (path) => path,
      });
      if (answer.told === "asks") {
        const names = answer.integrations.map(({ name }) => name);
        return {
          result: plain(
            speak.say(words({ code: "devices_not_loaded", facts: { names } })),
          ),
          rows: [],
          notes: [
            t(
              "It was not checked yet. Nothing is switched, whatever you choose.",
            ),
          ],
        };
      }
      return {
        result: aboutYaml.has(answer.why.code)
          ? t("There is a mistake in the YAML.")
          : t("Spook cannot tell what this would do."),
        rows: [
          {
            text: speak.say(words(answer.why)),
            line: answer.path && { yaml: answer.path },
          },
        ],
        notes: [],
      };
    }

    function savedConfig({ saved }: RunAnswer) {
      return (saved?.there && subject.saved(saved.revision)) || {};
    }

    function answered() {
      return shown && "told" in shown ? shown.told : undefined;
    }

    function about() {
      const told = answered();
      if (told?.answer.told !== "run") return "";
      const { answer } = told;
      const moment = (at: number) => homeMoment(answer, at, answer.askedAt);
      const pretended = values.filter(
        ({ key, filledIn }) =>
          told.changed.has(key) && !filledIn && !key.startsWith("clock "),
      ).length;
      const asked = told.question.trigger;
      const trigger =
        asked && "index" in asked
          ? answer.triggers.find(({ index }) => index === asked.index)
          : undefined;
      return [
        aboutText(
          moment(answer.askedAt),
          pretended,
          answer.at === undefined ? undefined : moment(answer.at),
        ),
        ...(trigger
          ? [t("Started by: {0}.", triggerName(trigger, knownOf(told).speak))]
          : []),
      ].join(" ");
    }

    const comparing = () => !!answered()?.question.compare;

    function otherText() {
      if (comparing()) return title();
      const told = answered();
      const saved = told?.answer.saved;
      return told?.answer.told === "run" && saved?.there && !saved.same
        ? t("What Changes Compared to Saved?")
        : "";
    }

    function statusText() {
      const at = answered()?.answer.askedAt;
      const from =
        at === undefined ? "" : t("Asked at {0}", homeMoment(remote, at));
      if (offline) return [t("Disconnected"), from].filter(Boolean).join(" · ");
      return asking ? t("Asking your home…") : from;
    }

    // A mistake in the YAML is all there is to say about it.
    function valuesShown() {
      const told = answered();
      if (!told) return [];
      return told.answer.told === "nothing" &&
        aboutYaml.has(told.answer.why.code)
        ? []
        : values;
    }

    function valueText({ key, really, filledIn, ...value }: Value) {
      const typed = changed.get(key);
      return {
        key,
        label: value.label,
        id: value.id,
        input: value.input,
        value: typed ?? really,
        notes: value.notes,
        mark:
          typed === undefined ? "" : filledIn ? t("Filled in") : t("Pretended"),
        back: t("Put back {0}", value.label),
      };
    }

    const sameAsAsked = (asked: Told["changed"]) =>
      changed.size === asked.size &&
      [...changed].every(([key, typed]) => asked.get(key) === typed);

    function mood(): Mood | undefined {
      if (offline) return;
      if (!shown) return asking ? "looking" : undefined;
      const answer = answered()?.answer;
      return answer?.told === "nothing" && !aboutYaml.has(answer.why.code)
        ? "puzzled"
        : undefined;
    }

    // The likely next step, on the button that is nearest to what it is about.
    function mainButton(hint: boolean) {
      const told = answered();
      if (told?.answer.told === "asks") return "devices";
      if (hint && valuesShown().length) return "again-with";
      return stale || (shown && !told) ? "again" : "";
    }

    function tell(focus = false) {
      const told = answered();
      const hint = !!told && !sameAsAsked(told.changed);
      void panel.webview.postMessage({
        ...drawn,
        home: homeName(remote),
        version: targets.version,
        focus,
        status: statusText(),
        about: about(),
        stale,
        hint,
        mood: mood(),
        main: mainButton(hint),
        devices: told?.answer.told === "asks",
        other: otherText(),
        values: valuesShown().map(valueText),
        really: changed.size > 0,
        asking,
        offline,
      });
    }

    function viewOf(shown: Shown | undefined): View {
      if (!shown) return { result: "", rows: [], notes: [] };
      if ("told" in shown) return story(shown);
      const { wrong, at } = shown;
      const line = at === undefined ? undefined : { offset: at };
      return { result: "", rows: [{ text: [wrong], line }], notes: [] };
    }

    function draw(focus = false) {
      targets.renew();
      const zone = homeClockNotice(remote);
      const { result, rows, notes } = viewOf(shown);
      drawn = {
        heading: headingText(),
        question: title(),
        ordered: answered()?.answer.told === "run" && !comparing(),
        result,
        rows: rows.map(rowOf),
        notes: zone && answered() ? [...notes, zone] : notes,
      };
      tell(focus);
    }

    async function read(written: Written, how: How): Promise<Told> {
      const question: DryRunQuestion = {
        kind: subject.kind,
        ...(written.key !== undefined && { key: written.key }),
        config: written.config,
        ...(how.compare && { compare: true }),
        ...(how.devices && { check_devices: how.devices }),
      };
      const asked = new Map(changed);
      fillIn(question, values, asked);
      // The names of states and what they can be are a nicety: without them the
      // answer still reads.
      const home = data();
      const labels = home?.stateLabels?.().catch(() => undefined);
      const entities = home?.entities?.().catch(() => undefined);
      const answer = dryRunAnswer(
        await remote.client.request("spook/editor/dry_run", question),
        subject.kind,
      );
      return {
        answer,
        question,
        labels: await labels,
        entities: new Map((await entities)?.map((one) => [one.id, one])),
        changed: asked,
      };
    }

    // Two answers say themselves how to ask better: the trigger somebody chose
    // is gone, or there is only one to choose.
    function better({ answer }: Told) {
      if (answer.told === "nothing" && answer.why.code === "no_trigger_at") {
        changed.delete(triggerKey);
        return true;
      }
      if (answer.told !== "run" || !answer.run.asksForTrigger) return false;
      const [only, ...more] = answer.triggers;
      if (!only || more.length || only.enabled === false) return false;
      if (noTrigger || changed.has(triggerKey)) return false;
      changed.set(triggerKey, String(only.index));
      return true;
    }

    function settle(told: Told) {
      if (told.answer.told !== "run") return;
      const before = values;
      values = valuesOf(told.answer, knownOf(told), changed, before);
      // A password does not come back in a field that shows its text.
      for (const { key, input } of before)
        if (
          input?.as === "password" &&
          values.find((value) => value.key === key)?.input?.as !== "password"
        )
          changed.delete(key);
    }

    async function ask(how: How = {}) {
      const mine = ++request;
      const here = () => mine === request && valid();
      asking = true;
      tell();
      try {
        touched = false;
        const written = await subject.read();
        if (!here()) return;
        name = nameOf(written);
        if (!shown) draw();
        let told = await read(written, how);
        if (!here()) return;
        settle(told);
        if (better(told)) {
          settle(told);
          told = await read(written, how);
          if (!here()) return;
          settle(told);
        }
        shown = { told, written, text: written.text };
        stale = false;
      } catch (error) {
        if (!here()) return;
        failed(error);
      }
      asking = false;
      draw();
      if (touched) look();
    }

    function failed(error: unknown) {
      if (error instanceof Mistake) {
        shown = { wrong: error.message, at: error.at, text: error.text };
        stale = false;
        return;
      }
      const gone = error instanceof Gone ? error.message : undefined;
      // An older answer says more than none, as long as it says its age.
      if (answered()) {
        void window.showWarningMessage(
          gone ??
            t("Could not ask again. This is still the answer from before."),
        );
        return;
      }
      shown = {
        wrong:
          gone ??
          t(
            "Spook could not read the answer. That says nothing about what this would do.",
          ),
      };
    }

    // The answer stays as it is. It only says that it is about older text.
    function look() {
      clearTimeout(looking);
      looking = setTimeout(() => void compareText(), quiet);
    }

    async function compareText() {
      const from = shown;
      if (!present() || asking || from?.text === undefined) return;
      const now = await textOf(subject);
      if (!present() || asking || shown !== from) return;
      if (stale === (now !== from.text)) return;
      stale = !stale;
      tell();
    }

    const edits = workspace.onDidChangeTextDocument(
      ({ document, contentChanges }: TextDocumentChangeEvent) => {
        if (
          !contentChanges.length ||
          document.uri.toString() !== subject.uri.toString()
        )
          return;
        subject.moved(contentChanges);
        touched = true;
        look();
      },
    );

    function change(key: unknown, typed: unknown) {
      const value = values.find((one) => one.key === key);
      if (!value?.input || typeof typed !== "string" || typed.length > 1000)
        return;
      if (
        value.input.as === "choice" &&
        !value.input.options.some((option) => option.value === typed)
      )
        return;
      if (value.key === triggerKey) noTrigger = !typed;
      // An emptied field has nothing to pretend, so it is as it is now again.
      if (typed === value.really || (!typed && value.input.as !== "choice"))
        changed.delete(value.key);
      else changed.set(value.key, typed);
      tell();
    }

    async function run(message: unknown) {
      if (!mapping(message) || !present()) return;
      switch (message.action) {
        case "ready":
          return tell();
        case "change":
          return change(message.key, message.value);
        case "back":
          changed.delete(String(message.key));
          return tell();
        case "really":
          changed.clear();
          noTrigger = false;
          return tell();
      }
      if (!valid() || asking) return;
      switch (message.action) {
        case "again":
          return ask({ compare: comparing() });
        case "devices": {
          const told = answered();
          if (told?.answer.told !== "asks") return;
          const devices = told.answer.integrations.map(({ domain }) => domain);
          return ask({ compare: comparing(), devices });
        }
        case "other":
          return ask({ compare: !comparing() });
      }
      const spot = targets.picked(message);
      const text = shown?.text;
      if (!spot || text === undefined) return;
      await besideAnswer(panel, valid, () =>
        showSpot(subject, text, spot, valid),
      );
    }

    open = {
      panel,
      ask(next, asked, how) {
        remote = next;
        if (!subject.same(asked)) {
          subject = asked;
          shown = name = undefined;
          values = [];
          changed.clear();
          noTrigger = stale = false;
        }
        draw(true);
        void ask(how);
      },
      changeHome(next, away) {
        if (remote.home !== (next?.home ?? away)) {
          panel.dispose();
          return;
        }
        if (next === remote || (!next && offline)) return;
        offline = !next;
        if (next) remote = next;
        // A question that was cut off is not asked again by itself.
        if (asking) {
          request++;
          asking = false;
          if (!shown) {
            shown = {
              wrong: t("The connection was lost before there was an answer."),
            };
            draw();
            return;
          }
        }
        tell();
      },
    };
    const names = onHomeNames(() => tell());
    panel.onDidDispose(() => {
      names.dispose();
      request++;
      clearTimeout(looking);
      edits.dispose();
      if (present()) open = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => void run(message));
    panel.webview.html = tryPage(homeName(remote), panel.webview);
    return open;
  }

  return {
    ask(remote: Remote, subject: Subject, how?: How) {
      if (current() !== remote) return;
      open?.panel.reveal();
      (open ?? show(remote, subject)).ask(remote, subject, how);
    },
    changeHome: (next?: Remote, away?: string) => open?.changeHome(next, away),
    dispose: () => open?.panel.dispose(),
  };
}
