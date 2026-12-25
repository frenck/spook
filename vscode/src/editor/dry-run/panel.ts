import {
  type TextDocumentChangeEvent,
  type WebviewPanel,
  window,
  workspace,
} from "vscode";

import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Mood } from "../../pages/ghost.ts";
import { mapping } from "../../protocol/values.ts";
import {
  AnswerLife,
  AnswerTargets,
  besideAnswer,
  createAnswerPanel,
} from "../answer/panel.ts";
import type { HomeData } from "../home/home-data.ts";
import { homeClockNotice } from "../home-time.ts";
import { plain } from "../why/speaker.ts";
import type { Row } from "../why/story.ts";
import type { DryRunQuestion } from "./facts.ts";
import { tryPage } from "./page.ts";
import { PretendedValues } from "./pretended-values.ts";
import { dryRunAnswer } from "./read-answer.ts";
import {
  aboutResult,
  contentView,
  type DryRunResult,
  isYamlMistake,
  type PanelContent,
  type RowPlace,
  wordingOf,
} from "./result-view.ts";
import {
  Gone,
  Mistake,
  nameOf,
  showSpot,
  type Subject,
  type SubjectText,
  textOf,
} from "./subject.ts";

// How long to wait after the last key before looking whether the text is still
// the one of the answer.
const quiet = 300;

const title = () => t("What Would This Do Now?");

// With the integrations the person asking allowed to set up. That is about this
// one question: the home asks again when the text names a device of another.
type AskOptions = { compare?: boolean; devices?: string[] };

// The tab with what one automation or script would do now, and with the values
// that rests on.
class TryPanel {
  private readonly panel: WebviewPanel;
  private readonly life: AnswerLife;
  private readonly data: () => HomeData | undefined;
  private readonly targets = new AnswerTargets<RowPlace>();
  private readonly values = new PretendedValues();
  private subject: Subject;
  private name?: string;
  private content?: PanelContent;
  // The part of the page that only changes with another answer.
  private drawn: object = {};
  // Whether the text changed since it was read for the answer on screen.
  private touched = false;
  private stale = false;
  private looking?: ReturnType<typeof setTimeout>;

  constructor(
    remote: Remote,
    subject: Subject,
    current: () => Remote | undefined,
    data: () => HomeData | undefined,
    onClosed: () => void,
  ) {
    this.subject = subject;
    this.data = data;
    this.panel = createAnswerPanel("spook.tryNow", title());
    this.life = new AnswerLife(this.panel, remote, current);

    const { webview } = this.panel;
    const edits = workspace.onDidChangeTextDocument((event) =>
      this.edited(event),
    );
    const names = onHomeNames(() => this.tell());
    this.panel.onDidDispose(() => {
      names.dispose();
      this.life.closed();
      clearTimeout(this.looking);
      edits.dispose();
      onClosed();
    });
    webview.onDidReceiveMessage((message: unknown) => void this.run(message));
    webview.html = tryPage(homeName(remote), webview);
  }

  reveal() {
    this.panel.reveal();
  }

  dispose() {
    this.panel.dispose();
  }

  ask(remote: Remote, subject: Subject, options?: AskOptions) {
    this.life.remote = remote;
    if (!this.subject.same(subject)) {
      this.subject = subject;
      this.content = this.name = undefined;
      this.values.forget();
      this.stale = false;
    }
    this.draw(true);
    void this.request(options);
  }

  changeHome(next?: Remote, away?: string) {
    if (!this.life.follow(next, away)) return;
    // A question that was cut off is not asked again by itself.
    if (this.life.cutOff() && !this.content) {
      this.content = {
        wrong: t("The connection was lost before there was an answer."),
      };
      this.draw();
      return;
    }
    this.tell();
  }

  private get result() {
    const { content } = this;
    return content && "result" in content ? content.result : undefined;
  }

  private get comparing() {
    return !!this.result?.question.compare;
  }

  private get heading() {
    if (this.name) return this.name;
    return this.subject.kind === "script"
      ? t("This script")
      : t("This automation");
  }

  private about() {
    const { result } = this;
    if (!result) return "";
    return aboutResult(result, this.values.countPretended(result.typed));
  }

  // The words on the button for the other question: with or without the saved
  // version next to it.
  private otherText() {
    if (this.comparing) return title();
    const answer = this.result?.answer;
    const saved = answer?.saved;
    return answer?.told === "run" && saved?.there && !saved.same
      ? t("What Changes Compared to Saved?")
      : "";
  }

  // A mistake in the YAML is all there is to say about it.
  private valueRows() {
    const { result } = this;
    return result && !isYamlMistake(result.answer) ? this.values.rows() : [];
  }

  private mood(): Mood | undefined {
    if (this.life.offline) return;
    if (!this.content) return this.life.asking ? "looking" : undefined;
    const answer = this.result?.answer;
    return answer?.told === "nothing" && !isYamlMistake(answer)
      ? "puzzled"
      : undefined;
  }

  // The likely next step, on the button that is nearest to what it is about.
  private mainButton(hint: boolean, hasValues: boolean) {
    const { result } = this;
    if (result?.answer.told === "asks") return "devices";
    if (hint && hasValues) return "again-with";
    return this.stale || (this.content && !result) ? "again" : "";
  }

  // Sends the page what can change without another answer.
  private tell(focus = false) {
    const { life, result } = this;
    const hint = !!result && !this.values.isAsked(result.typed);
    const values = this.valueRows();
    void this.panel.webview.postMessage({
      ...this.drawn,
      home: homeName(life.remote),
      version: this.targets.version,
      focus,
      status: life.status(result?.answer.askedAt),
      about: this.about(),
      stale: this.stale,
      hint,
      mood: this.mood(),
      main: this.mainButton(hint, values.length > 0),
      devices: result?.answer.told === "asks",
      other: this.otherText(),
      values,
      really: this.values.changed,
      asking: life.asking,
      offline: life.offline,
    });
  }

  // Sends the page another answer, or another question.
  private draw(focus = false) {
    this.targets.renew();
    const { result, rows, notes } = contentView(this.content, this.subject);
    const zone = homeClockNotice(this.life.remote);
    this.drawn = {
      heading: this.heading,
      question: title(),
      ordered: this.result?.answer.told === "run" && !this.comparing,
      result,
      rows: rows.map((row) => this.rowOf(row)),
      notes: zone && this.result ? [...notes, zone] : notes,
    };
    this.tell(focus);
  }

  private rowOf({ text, more = [], rows = [], line }: Row<RowPlace>): object {
    const label = t("Show Line");
    const button = line && {
      label,
      target: this.targets.add(line),
      describe: label + ": " + plain(text),
    };
    return {
      text,
      more,
      rows: rows.map((row) => this.rowOf(row)),
      buttons: button ? [button] : [],
    };
  }

  private async read(
    { key, config }: SubjectText,
    { compare, devices }: AskOptions,
  ): Promise<DryRunResult> {
    const { kind } = this.subject;
    const question: DryRunQuestion = {
      kind,
      ...(key !== undefined && { key }),
      config,
      ...(compare && { compare }),
      ...(devices && { check_devices: devices }),
    };
    const typed = this.values.fillIn(question);

    // The names of states and what they can be are a nicety: without them the
    // answer still reads.
    const home = this.data();
    const labels = home?.stateLabels?.().catch(() => undefined);
    const entities = home?.entities?.().catch(() => undefined);
    const answer = dryRunAnswer(
      await this.life.remote.client.request("spook/editor/dry_run", question),
      kind,
    );
    return {
      answer,
      question,
      typed,
      labels: await labels,
      entities: new Map((await entities)?.map((one) => [one.id, one])),
    };
  }

  private settle(result: DryRunResult) {
    this.values.settle(result.answer, wordingOf(result));
  }

  private async request(options: AskOptions = {}) {
    const here = this.life.begin();
    this.tell();
    try {
      this.touched = false;
      const subjectText = await this.subject.read();
      if (!here()) return;
      this.name = nameOf(subjectText);
      if (!this.content) this.draw();

      let result = await this.read(subjectText, options);
      if (!here()) return;
      this.settle(result);
      if (this.values.askBetter(result.answer)) {
        this.settle(result);
        result = await this.read(subjectText, options);
        if (!here()) return;
        this.settle(result);
      }
      this.content = { result, subjectText, text: subjectText.text };
      this.stale = false;
    } catch (error) {
      if (!here()) return;
      this.failed(error);
    }
    this.life.done();
    this.draw();
    if (this.touched) this.lookSoon();
  }

  private failed(error: unknown) {
    if (error instanceof Mistake) {
      const { message, at, text } = error;
      this.content = { wrong: message, at, text };
      this.stale = false;
      return;
    }

    const gone = error instanceof Gone ? error.message : undefined;
    // An older answer says more than none, as long as it says its age.
    if (this.result) {
      void window.showWarningMessage(
        gone ?? t("Could not ask again. This is still the answer from before."),
      );
      return;
    }
    this.content = {
      wrong:
        gone ??
        t(
          "Spook could not read the answer. That says nothing about what this would do.",
        ),
    };
  }

  private edited({ document, contentChanges }: TextDocumentChangeEvent) {
    if (
      !contentChanges.length ||
      document.uri.toString() !== this.subject.uri.toString()
    )
      return;
    this.subject.moved(contentChanges);
    this.touched = true;
    this.lookSoon();
  }

  // The answer stays as it is. It only says that it is about older text.
  private lookSoon() {
    clearTimeout(this.looking);
    this.looking = setTimeout(() => void this.compareText(), quiet);
  }

  private async compareText() {
    const { content, life } = this;
    if (!life.isOpen || life.asking || content?.text === undefined) return;
    const now = await textOf(this.subject);
    if (!life.isOpen || life.asking || this.content !== content) return;
    if (this.stale === (now !== content.text)) return;
    this.stale = !this.stale;
    this.tell();
  }

  private async run(message: unknown) {
    if (!mapping(message) || !this.life.isOpen) return;
    switch (message.action) {
      case "ready":
        return this.tell();
      case "change":
        if (this.values.change(message.key, message.value)) this.tell();
        return;
      case "back":
        this.values.putBack(String(message.key));
        return this.tell();
      case "really":
        this.values.putAllBack();
        return this.tell();
    }

    if (!this.life.valid() || this.life.asking) return;
    const compare = this.comparing;
    switch (message.action) {
      case "again":
        return this.request({ compare });
      case "devices": {
        const answer = this.result?.answer;
        if (answer?.told !== "asks") return;
        const devices = answer.integrations.map(({ domain }) => domain);
        return this.request({ compare, devices });
      }
      case "other":
        return this.request({ compare: !compare });
    }
    await this.show(message);
  }

  private async show(message: Record<string, unknown>) {
    const place = this.targets.picked(message);
    const text = this.content?.text;
    if (!place || text === undefined) return;
    const { valid } = this.life;
    await besideAnswer(this.panel, valid, () =>
      showSpot(this.subject, text, place, valid),
    );
  }
}

export function registerTryPanel(
  current: () => Remote | undefined,
  data: () => HomeData | undefined,
) {
  let open: TryPanel | undefined;

  return {
    ask(remote: Remote, subject: Subject, options?: AskOptions) {
      if (current() !== remote) return;
      open?.reveal();
      open ??= new TryPanel(remote, subject, current, data, () => {
        open = undefined;
      });
      open.ask(remote, subject, options);
    },
    changeHome: (next?: Remote, away?: string) => open?.changeHome(next, away),
    dispose: () => open?.dispose(),
  };
}
