import { type WebviewPanel, window } from "vscode";

import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Mood } from "../../pages/ghost.ts";
import { can } from "../../protocol/capabilities.ts";
import { mapping } from "../../protocol/values.ts";
import {
  AnswerLife,
  AnswerTargets,
  besideAnswer,
  createAnswerPanel,
} from "../answer/panel.ts";
import type { HomeData } from "../home/home-data.ts";
import { homeClockNotice, homeMoment } from "../home-time.ts";
import {
  type WhyAnswer,
  whyAnswer,
  type WhyNotAnswer,
  whyNotAnswer,
} from "./facts.ts";
import { whyPage } from "./page.ts";
import { atText, choosePeriod, hoursText, type Period } from "./period.ts";
import { whyNotQuestion, whyQuestion } from "./question.ts";
import { type Labels, type Piece, plain, speaker } from "./speaker.ts";
import type { KeptRun, Place, Row, Story } from "./story.ts";
import { whyNotStory } from "./why-not-story.ts";
import { whyStory } from "./why-story.ts";

type Question = {
  kind: "why" | "whyNot";
  id: string;
  name?: string;
  // How it was when it was asked, for the title until there is an answer.
  known?: { state?: string; deviceClass?: string };
  period: Period;
};

type Actions = {
  data: () => HomeData | undefined;
  line: (remote: Remote, place: Place, valid: () => boolean) => Promise<void>;
  run: (remote: Remote, run: KeptRun) => Promise<void>;
};

type AnswerAndLabels = {
  answer: WhyAnswer | WhyNotAnswer;
  labels?: Labels;
};

// One question with its last answer. Going back shows it again, as old as it
// is, without asking.
type Visit = {
  question: Question;
  reply?: AnswerAndLabels;
  failed?: string;
  left?: LeavingPoint;
};

// The button that led to the next question, and how far the page was scrolled
// then. Going back returns there.
type LeavingPoint = { action?: string; target?: number; scroll: number };

function leftAt(message: Record<string, unknown>): LeavingPoint {
  const { action, target, scroll } = message;
  return {
    ...(typeof action === "string" && { action }),
    ...(typeof target === "number" && { target }),
    scroll: typeof scroll === "number" ? scroll : 0,
  };
}

// The home answered, and it is not known. A home that is too slow, or that does
// not have it loaded, is no such answer.
const notKnown = new Set([
  "no_state",
  "only_the_last_change",
  "not_on_record",
  "no_window",
  "not_kept",
]);

const mostVisits = 50;

type Target = { ask: Question } | { line: Place } | { run: KeptRun };

function storyOf({ question, reply, failed }: Visit, remote: Remote): Story {
  const { id, name = id } = question;
  if (failed) return { heading: name, rows: [{ text: [failed] }], notes: [] };
  if (!reply) return { heading: name, rows: [], notes: [] };
  const { answer, labels } = reply;
  const speak = speaker(remote, answer.entities, labels, answer.askedAt);
  return "findings" in answer
    ? whyNotStory(answer, speak)
    : whyStory(answer, speak);
}

function questionText({ question, reply }: Visit) {
  if (question.kind === "whyNot") return whyNotQuestion();
  const known = reply?.answer.entities.get(question.id) ?? question.known;
  const [link] = reply && "chain" in reply.answer ? reply.answer.chain : [];
  const state = typeof link?.to === "string" ? link.to : known?.state;
  return whyQuestion({
    id: question.id,
    state,
    deviceClass: known?.deviceClass,
  });
}

// What was looked at: for an automation from when to when.
function aboutText({ question, reply }: Visit, remote: Remote) {
  const { at } = question.period;
  if (!reply || reply.answer.problem)
    return at ? t("Around {0}", atText(remote, at)) : "";
  const { answer } = reply;
  if ("findings" in answer)
    return t(
      "Looked from {0} to {1}.",
      homeMoment(remote, answer.start, answer.askedAt),
      homeMoment(remote, answer.end, answer.askedAt),
    );
  return at ? t("This is how it was around {0}.", atText(remote, at)) : "";
}

function periodText({ kind, period }: Question, remote: Remote) {
  if (period.at) return t("Around {0}", atText(remote, period.at)) + "…";
  return kind === "whyNot"
    ? hoursText(period.hours ?? 24) + "…"
    : t("Another Moment…");
}

async function requestAnswer(
  { client }: Remote,
  { kind, id, period }: Question,
) {
  if (kind === "why") {
    const answer = await client.request("spook/editor/why", {
      entity_id: id,
      ...(period.at && { when: period.at }),
    });
    return whyAnswer(answer, id);
  }
  const answer = await client.request("spook/editor/why_not", {
    entity_id: id,
    ...(period.at ? { at: period.at } : { hours: period.hours }),
  });
  return whyNotAnswer(answer, id);
}

// The tab that answers why something is as it is, or why an automation did not
// run. A name in an answer leads to the next question, and Back to the one
// before it.
class WhyPanel {
  private readonly panel: WebviewPanel;
  private readonly life: AnswerLife;
  private readonly actions: Actions;
  private readonly targets = new AnswerTargets<Target>();
  private readonly before: Visit[] = [];
  private visit?: Visit;
  // The part of the page that only changes with another answer.
  private drawn: object = {};

  constructor(
    remote: Remote,
    current: () => Remote | undefined,
    actions: Actions,
    onClosed: () => void,
  ) {
    this.actions = actions;
    this.panel = createAnswerPanel("spook.why", t("Why"));
    this.life = new AnswerLife(this.panel, remote, current);

    const { webview } = this.panel;
    const names = onHomeNames(() => this.tell());
    this.panel.onDidDispose(() => {
      names.dispose();
      this.life.closed();
      onClosed();
    });
    webview.onDidReceiveMessage((message: unknown) => void this.run(message));
    webview.html = whyPage(homeName(remote), webview);
  }

  reveal() {
    this.panel.reveal();
  }

  dispose() {
    this.panel.dispose();
  }

  ask(remote: Remote, question: Question) {
    this.life.remote = remote;
    this.go(question);
  }

  changeHome(next?: Remote, away?: string) {
    if (!this.life.follow(next, away)) return;
    // The answer to a question that was cut off is not shown, and it is not
    // asked again by itself.
    if (this.life.cutOff() && this.visit && !this.visit.reply) {
      this.visit.failed = t(
        "The connection was lost before there was an answer.",
      );
      this.draw();
      return;
    }
    this.tell();
  }

  private pieces(sentence: Piece[]) {
    const entities = this.visit?.reply?.answer.entities;
    return sentence.map((piece) => {
      if (typeof piece === "string") return piece;
      const { id, name } = piece;
      const ask: Question = {
        kind: "why",
        id,
        name,
        known: entities?.get(id),
        period: {},
      };
      return { ...piece, target: this.targets.add({ ask }) };
    });
  }

  private rowOf({
    text,
    more = [],
    rows = [],
    source,
    line,
    run,
  }: Row): object {
    const about = plain(text);
    const button = (label: string, next: Target) => ({
      label,
      target: this.targets.add(next),
      describe: label + ": " + about,
    });
    return {
      text: this.pieces(text),
      more: more.map((sentence) => this.pieces(sentence)),
      rows: rows.map((row) => this.rowOf(row)),
      source,
      buttons: [
        ...(line ? [button(t("Show Line"), { line })] : []),
        ...(run ? [button(t("Open Run"), { run })] : []),
      ],
    };
  }

  private mood({ reply, failed }: Visit): Mood | undefined {
    if (this.life.offline || failed) return;
    if (!reply) return this.life.asking ? "looking" : undefined;
    const { problem } = reply.answer;
    return problem && notKnown.has(problem) ? "puzzled" : undefined;
  }

  // With an answer, what comes next is up to who reads it. Without one it is to
  // ask again.
  private mainButton({ reply }: Visit) {
    if (this.life.asking) return "";
    return !reply || reply.answer.problem === "too_slow" ? "again" : "";
  }

  // Sends the page what can change without another answer. `focus` is for
  // another question, and `left` for one that is gone back to.
  private tell(focus = false, left?: LeavingPoint) {
    const { life, visit } = this;
    if (!visit) return;
    const { question } = visit;
    void this.panel.webview.postMessage({
      ...this.drawn,
      home: homeName(life.remote),
      version: this.targets.version,
      focus,
      left,
      mood: this.mood(visit),
      main: this.mainButton(visit),
      status: life.status(visit.reply?.answer.askedAt),
      about: aboutText(visit, life.remote),
      time: periodText(question, life.remote),
      back: this.before.length > 0,
      other:
        question.kind === "why" &&
        question.id.startsWith("automation.") &&
        can(life.remote, "automation.why_not"),
      asking: life.asking,
      offline: life.offline,
    });
  }

  // Sends the page another answer, or another question.
  private draw(focus = false, left?: LeavingPoint) {
    const { visit } = this;
    if (!visit) return;
    const { remote } = this.life;
    this.targets.renew();
    const { heading, rows, notes } = storyOf(visit, remote);
    const question = questionText(visit);
    const zone = homeClockNotice(remote);
    this.panel.title = question;
    this.drawn = {
      heading,
      question,
      ordered: visit.question.kind === "why",
      rows: rows.map((row) => this.rowOf(row)),
      notes: zone && visit.reply ? [...notes, zone] : notes,
    };
    this.tell(focus, left);
  }

  private async read(question: Question): Promise<AnswerAndLabels> {
    // The names of states are a nicety: without them the answer still reads.
    const labels = this.actions
      .data()
      ?.stateLabels?.()
      .catch(() => undefined);
    const answer = await requestAnswer(this.life.remote, question);
    return { answer, labels: await labels };
  }

  private async request(visit: Visit, here = this.life.begin()) {
    this.tell();
    try {
      const reply = await this.read(visit.question);
      if (!here()) return;
      visit.reply = reply;
      visit.failed = undefined;
    } catch {
      if (!here()) return;
      // An older answer says more than none, as long as it says its age.
      if (visit.reply)
        void window.showWarningMessage(
          t("Could not ask again. This is still the answer from before."),
        );
      else
        visit.failed = t(
          "Spook could not read the answer. That says nothing about what happened.",
        );
    }
    this.life.done();
    this.draw();
  }

  private go(question: Question, left?: LeavingPoint) {
    if (this.visit) this.before.push({ ...this.visit, left });
    if (this.before.length > mostVisits) this.before.shift();
    this.visit = { question };
    const here = this.life.begin();
    this.draw(true);
    void this.request(this.visit, here);
  }

  private back() {
    const previous = this.before.pop();
    if (!previous) return;
    this.life.cutOff();
    this.visit = previous;
    this.draw(!previous.left, previous.left);
  }

  private async changePeriod(from: Visit, left: LeavingPoint) {
    const { question, reply } = from;
    const period = await choosePeriod(
      this.life.remote,
      question.kind === "whyNot",
      reply?.answer.keepDays,
    );
    if (!period || !this.life.valid() || this.visit !== from) return;
    this.go({ ...question, period }, left);
  }

  private async run(message: unknown) {
    const { life } = this;
    if (!mapping(message) || !life.isOpen) return;
    if (message.action === "ready") return this.tell();
    if (message.action === "back") return this.back();

    const { visit } = this;
    if (!life.valid() || !visit) return;
    const left = leftAt(message);
    switch (message.action) {
      case "again":
        if (!life.asking) await this.request(visit);
        return;
      case "time":
        if (!life.asking) await this.changePeriod(visit, left);
        return;
      case "other": {
        const { question } = visit;
        if (!life.asking)
          this.go({ ...question, kind: "whyNot", period: { hours: 24 } }, left);
        return;
      }
    }
    await this.follow(message, left);
  }

  private async follow(message: Record<string, unknown>, left: LeavingPoint) {
    const picked = this.targets.picked(message);
    if (!picked) return;
    if ("ask" in picked) return this.go(picked.ask, left);

    const { life, actions } = this;
    await besideAnswer(this.panel, life.valid, () =>
      "line" in picked
        ? actions.line(life.remote, picked.line, life.valid)
        : actions.run(life.remote, picked.run),
    );
  }
}

export function registerWhyPanel(
  current: () => Remote | undefined,
  actions: Actions,
) {
  let open: WhyPanel | undefined;

  return {
    ask(remote: Remote, question: Question) {
      if (current() !== remote) return;
      open?.reveal();
      open ??= new WhyPanel(remote, current, actions, () => {
        open = undefined;
      });
      open.ask(remote, question);
    },
    changeHome: (next?: Remote, away?: string) => open?.changeHome(next, away),
    dispose: () => open?.dispose(),
  };
}
