import { ViewColumn, window, type WebviewPanel } from "vscode";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { ghostFolder, type Mood } from "../../pages/ghost.ts";
import { mapping } from "../../protocol/values.ts";
import { answerTargets, besideAnswer } from "../answer/panel.ts";
import type { HomeData } from "../home/home-data.ts";
import { homeMoment, homeClockNotice } from "../home-time.ts";
import {
  whyAnswer,
  whyNotAnswer,
  type WhyAnswer,
  type WhyNotAnswer,
} from "./facts.ts";
import { whyPage } from "./page.ts";
import { atText, choosePeriod, hoursText, type Period } from "./period.ts";
import { whyNotQuestion, whyQuestion } from "./question.ts";
import { plain, speaker, type Labels, type Piece } from "./speaker.ts";
import type { KeptRun, Place, Row, Story } from "./story.ts";
import { whyNotStory } from "./why-not-story.ts";
import { whyStory } from "./why-story.ts";

export type Question = {
  kind: "why" | "whyNot";
  id: string;
  name?: string;
  // How it was when somebody asked, for the title until there is an answer.
  known?: { state?: string; deviceClass?: string };
  period: Period;
};

type Actions = {
  data: () => HomeData | undefined;
  line: (remote: Remote, place: Place, valid: () => boolean) => Promise<void>;
  run: (remote: Remote, run: KeptRun) => Promise<void>;
};

type Told = {
  answer: WhyAnswer | WhyNotAnswer;
  labels?: Labels;
};

// One question with its last answer. Going back shows it again, as old as it
// is, without asking.
type Visit = {
  question: Question;
  told?: Told;
  failed?: string;
  left?: Left;
};

// What somebody chose to go on to the next question, and how far the page was
// scrolled then.
type Left = { action?: string; target?: number; scroll: number };

function leftAt({ action, target, scroll }: Record<string, unknown>): Left {
  return {
    ...(typeof action === "string" && { action }),
    ...(typeof target === "number" && { target }),
    scroll: typeof scroll === "number" ? scroll : 0,
  };
}

// The home answered, and it is not known. A home that is too slow, or that does
// not have it loaded, is no such answer.
const nobodyKnows = new Set([
  "no_state",
  "only_the_last_change",
  "not_on_record",
  "no_window",
  "not_kept",
]);

type Target = { ask: Question } | { line: Place } | { run: KeptRun };

export function registerWhyPanel(
  current: () => Remote | undefined,
  actions: Actions,
) {
  let open:
    | {
        panel: WebviewPanel;
        changeHome: (next?: Remote, away?: string) => void;
        ask: (remote: Remote, question: Question) => void;
      }
    | undefined;

  function show(first: Remote) {
    let remote = first;
    const panel = window.createWebviewPanel(
      "spook.why",
      t("Why"),
      ViewColumn.Beside,
      {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: ghostFolder(),
      },
    );
    const before: Visit[] = [];
    let visit: Visit | undefined;
    let asking = false;
    let offline = false;
    const targets = answerTargets<Target>();
    let request = 0;
    let drawn: object = {};

    const present = () => open?.panel === panel;
    const valid = () => present() && !offline && current() === remote;

    const knownNow = (id: string) => visit?.told?.answer.entities.get(id);

    function pieces(sentence: Piece[]) {
      return sentence.map((piece) =>
        typeof piece === "string"
          ? piece
          : {
              ...piece,
              target: targets.add({
                ask: {
                  kind: "why",
                  id: piece.id,
                  name: piece.name,
                  known: knownNow(piece.id),
                  period: {},
                },
              }),
            },
      );
    }

    function rowOf(row: Row): object {
      const about = plain(row.text);
      const button = (label: string, next: Target) => ({
        label,
        target: targets.add(next),
        describe: label + ": " + about,
      });
      return {
        text: pieces(row.text),
        more: (row.more ?? []).map(pieces),
        rows: (row.rows ?? []).map(rowOf),
        source: row.source,
        buttons: [
          ...(row.line ? [button(t("Show Line"), { line: row.line })] : []),
          ...(row.run ? [button(t("Open Run"), { run: row.run })] : []),
        ],
      };
    }

    function storyOf({ question, told, failed }: Visit): Story {
      const { id, name = id } = question;
      if (failed)
        return { heading: name, rows: [{ text: [failed] }], notes: [] };
      if (!told) return { heading: name, rows: [], notes: [] };
      const { answer, labels } = told;
      const speak = speaker(remote, answer.entities, labels, answer.askedAt);
      return "findings" in answer
        ? whyNotStory(answer, speak)
        : whyStory(answer, speak);
    }

    function questionText({ question, told }: Visit) {
      if (question.kind === "whyNot") return whyNotQuestion();
      const known = told?.answer.entities.get(question.id) ?? question.known;
      const [link] = told && "chain" in told.answer ? told.answer.chain : [];
      const state = typeof link?.to === "string" ? link.to : known?.state;
      return whyQuestion({
        id: question.id,
        state,
        deviceClass: known?.deviceClass,
      });
    }

    // What was looked at: for an automation from when to when.
    function aboutText({ question, told }: Visit) {
      const { at } = question.period;
      if (!told || told.answer.problem)
        return at ? t("Around {0}", atText(remote, at)) : "";
      const { answer } = told;
      if ("findings" in answer)
        return t(
          "Looked from {0} to {1}.",
          homeMoment(remote, answer.start, answer.askedAt),
          homeMoment(remote, answer.end, answer.askedAt),
        );
      return at ? t("This is how it was around {0}.", atText(remote, at)) : "";
    }

    function periodText({ kind, period }: Question) {
      if (period.at) return t("Around {0}", atText(remote, period.at)) + "…";
      return kind === "whyNot"
        ? hoursText(period.hours ?? 24) + "…"
        : t("Another Moment…");
    }

    function statusText() {
      const answered = visit?.told?.answer.askedAt;
      const from =
        answered === undefined
          ? ""
          : t("Asked at {0}", homeMoment(remote, answered));
      if (offline) return [t("Disconnected"), from].filter(Boolean).join(" · ");
      return asking ? t("Asking your home…") : from;
    }

    function mood(): Mood | undefined {
      if (!visit || offline || visit.failed) return;
      if (!visit.told) return asking ? "looking" : undefined;
      const { problem } = visit.told.answer;
      return problem && nobodyKnows.has(problem) ? "puzzled" : undefined;
    }

    // With an answer, the next step is anybody's guess. Without one it is to
    // ask again.
    function mainButton() {
      if (!visit || asking) return "";
      const { told } = visit;
      return !told || told.answer.problem === "too_slow" ? "again" : "";
    }

    // With `focus`, somebody went to another question in here. With `left`, they
    // came back to one.
    function tell(focus = false, left?: Left) {
      if (!visit) return;
      const { question } = visit;
      void panel.webview.postMessage({
        ...drawn,
        home: homeName(remote),
        version: targets.version,
        focus,
        left,
        mood: mood(),
        main: mainButton(),
        status: statusText(),
        about: aboutText(visit),
        time: periodText(question),
        back: before.length > 0,
        other:
          question.kind === "why" &&
          question.id.startsWith("automation.") &&
          remote.client.result.capabilities.includes("automation.why_not"),
        asking,
        offline,
      });
    }

    function draw(focus = false, left?: Left) {
      if (!visit) return;
      targets.renew();
      const { heading, rows, notes } = storyOf(visit);
      const question = questionText(visit);
      const zone = homeClockNotice(remote);
      panel.title = question;
      drawn = {
        heading,
        question,
        ordered: visit.question.kind === "why",
        rows: rows.map(rowOf),
        notes: zone && visit.told ? [...notes, zone] : notes,
      };
      tell(focus, left);
    }

    async function read({ kind, id, period }: Question): Promise<Told> {
      // The names of states are a nicety: without them the answer still reads.
      const labels = actions
        .data()
        ?.stateLabels?.()
        .catch(() => undefined);
      const answer =
        kind === "why"
          ? whyAnswer(
              await remote.client.request("spook/editor/why", {
                entity_id: id,
                ...(period.at && { when: period.at }),
              }),
              id,
            )
          : whyNotAnswer(
              await remote.client.request("spook/editor/why_not", {
                entity_id: id,
                ...(period.at ? { at: period.at } : { hours: period.hours }),
              }),
              id,
            );
      return { answer, labels: await labels };
    }

    async function ask(subject: Visit) {
      const asked = ++request;
      asking = true;
      tell();
      const here = () => asked === request && valid();
      try {
        const told = await read(subject.question);
        if (!here()) return;
        subject.told = told;
        subject.failed = undefined;
      } catch {
        if (!here()) return;
        // An older answer says more than none, as long as it says its age.
        if (!subject.told)
          subject.failed = t(
            "Spook could not read the answer. That says nothing about what happened.",
          );
        else
          void window.showWarningMessage(
            t("Could not ask again. This is still the answer from before."),
          );
      }
      asking = false;
      draw();
    }

    function go(question: Question, left?: Left) {
      if (visit) before.push({ ...visit, left });
      if (before.length > 50) before.shift();
      visit = { question };
      asking = true;
      draw(true);
      void ask(visit);
    }

    function back() {
      const previous = before.pop();
      if (!previous) return;
      request++;
      asking = false;
      visit = previous;
      draw(!visit.left, visit.left);
    }

    async function changePeriod(left: Left) {
      const from = visit;
      if (!from) return;
      const { question, told } = from;
      const period = await choosePeriod(
        remote,
        question.kind === "whyNot",
        told?.answer.keepDays,
      );
      if (!period || !valid() || visit !== from) return;
      go({ ...question, period }, left);
    }

    async function run(message: unknown) {
      if (!mapping(message) || !present()) return;
      if (message.action === "ready") return tell();
      if (message.action === "back") return back();
      if (!valid() || !visit) return;
      const left = leftAt(message);
      switch (message.action) {
        case "again":
          if (!asking) await ask(visit);
          return;
        case "time":
          if (!asking) await changePeriod(left);
          return;
        case "other":
          if (!asking)
            go(
              { ...visit.question, kind: "whyNot", period: { hours: 24 } },
              left,
            );
          return;
      }
      const picked = targets.picked(message);
      if (!picked) return;
      if ("ask" in picked) go(picked.ask, left);
      else if ("line" in picked)
        await besideAnswer(panel, valid, () =>
          actions.line(remote, picked.line, valid),
        );
      else
        await besideAnswer(panel, valid, () => actions.run(remote, picked.run));
    }

    open = {
      panel,
      ask(next, question) {
        remote = next;
        go(question);
      },
      changeHome(next, away) {
        if (remote.home !== (next?.home ?? away)) {
          panel.dispose();
          return;
        }
        if (next === remote || (!next && offline)) return;
        offline = !next;
        if (next) remote = next;
        // Nobody is told the answer of a question that was cut off, and it is
        // not asked again by itself.
        if (asking && visit) {
          request++;
          asking = false;
          if (!visit.told) {
            visit.failed = t(
              "The connection was lost before there was an answer.",
            );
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
      if (present()) open = undefined;
    });
    panel.webview.onDidReceiveMessage((message: unknown) => void run(message));
    panel.webview.html = whyPage(homeName(remote), panel.webview);
    return open;
  }

  return {
    ask(remote: Remote, question: Question) {
      if (current() !== remote) return;
      open?.panel.reveal();
      (open ?? show(remote)).ask(remote, question);
    },
    changeHome: (next?: Remote, away?: string) => open?.changeHome(next, away),
    dispose: () => open?.panel.dispose(),
  };
}
