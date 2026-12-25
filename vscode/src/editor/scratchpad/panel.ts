import {
  commands,
  type Disposable,
  env,
  type TextDocument,
  ViewColumn,
  type WebviewPanel,
  window,
  workspace,
} from "vscode";

import { onHomeNames } from "../../connection/home-name.ts";
import { t } from "../../i18n.ts";
import { ghostFolder } from "../../pages/ghost.ts";
import { mapping } from "../../protocol/values.ts";
import { liveFeedback } from "../live/live-marks.ts";
import { liveResult } from "./live.ts";
import { scratchPage } from "./page.ts";
import { wholeText } from "./result.ts";
import { maxSamples, readSamples, samplesText, withName } from "./samples.ts";
import {
  type Home,
  type SampleInput,
  scratchView,
  shownHome,
  type Subject,
  templateOf,
} from "./scratch-view.ts";

// A sensor can change many times a second, faster than a person can read.
const calm = 250;
// Most answers come before it is worth saying that they are coming.
const patience = 400;

const noInput: SampleInput = { text: "", values: {}, note: "", wrong: false };

const mayFollow = () =>
  liveFeedback(workspace.getConfiguration("spook.live").get("feedback")) !==
  "off";

type PanelEvents = {
  // The panel opened or closed.
  onVisible: () => void;
  // Other sample values have a name now.
  onNames: (doc: TextDocument) => void;
};

// The result beside a scratch. There is one panel, about the scratch that was
// active last.
export class ResultPanel implements Disposable {
  private readonly home: Home;
  private readonly events: PanelEvents;
  private panel?: WebviewPanel;
  private subject?: Subject;
  // Sample values go when the tab of their scratch closes. They can be private,
  // so they are never written down anywhere.
  private readonly inputs = new Map<string, SampleInput>();
  // Another scratch and another home have a number of their own, so the page
  // cannot give one what was typed for the other.
  private about = 0;
  private goto = false;
  private ready = false;

  private readonly live = liveResult(() =>
    this.draw(this.live.asking ? patience : 0),
  );
  private readonly names = onHomeNames(() => this.draw());
  private timer?: ReturnType<typeof setTimeout>;
  private due = 0;
  private last = 0;

  constructor(home: Home, events: PanelEvents) {
    this.home = home;
    this.events = events;
  }

  get open() {
    return !!this.panel;
  }

  samples(id: string) {
    return this.inputOf(id).values;
  }

  show(next: Subject) {
    const other = this.subject?.id !== next.id;
    this.subject = next;
    const panel = this.panel ?? this.create();

    this.live.keep(mayFollow());
    if (other) {
      this.about++;
      this.live.clear();
    }
    this.live.watch(panel.visible);
    this.connect();
    this.ask(other || !this.live.good);
    this.draw();
  }

  // Another scratch got the attention.
  follow(next: Subject) {
    if (this.panel) this.show(next);
  }

  reveal() {
    this.panel?.reveal(undefined, true);
  }

  edited(doc: TextDocument) {
    if (this.panel && this.subject?.doc === doc) this.ask();
  }

  // The tab of this scratch is gone, and its sample values go with it.
  closed(id: string) {
    this.inputs.delete(id);
    if (this.subject?.id !== id) return;
    this.subject = undefined;
    this.panel?.dispose();
  }

  connect() {
    this.live.connect(
      workspace.isTrusted ? this.home.current()?.client : undefined,
    );
    this.draw();
  }

  settings() {
    this.live.keep(mayFollow());
    this.draw();
  }

  // Signing out and another home take what is private along.
  goodbye() {
    this.inputs.clear();
    this.about++;
    this.live.clear();
    this.ask(true);
    this.draw();
  }

  dispose() {
    this.names.dispose();
    this.live.dispose();
    this.panel?.dispose();
  }

  private create() {
    const panel = window.createWebviewPanel(
      "spook.scratchpad",
      t("Template Result"),
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: ghostFolder() },
    );
    this.panel = panel;
    this.ready = false;
    panel.onDidDispose(() => {
      if (this.panel !== panel) return;
      this.panel = undefined;
      clearTimeout(this.timer);
      this.timer = undefined;
      this.live.watch(false);
      this.live.clear();
      this.events.onVisible();
    });
    panel.onDidChangeViewState(() => {
      // A page that comes back starts over, and says when it is ready.
      if (!panel.visible) this.ready = false;
      this.live.watch(panel.visible);
    });
    panel.webview.onDidReceiveMessage(
      (message: unknown) => void this.run(message),
    );
    panel.webview.html = scratchPage(shownHome(this.home), panel.webview);
    this.events.onVisible();
    return panel;
  }

  private draw(delay = 0) {
    if (!this.panel) return;
    const at = Math.max(Date.now() + delay, this.last + calm);
    // Something that is due sooner does not wait for this.
    if (this.timer && this.due <= at) return;
    clearTimeout(this.timer);
    this.due = at;
    this.timer = setTimeout(() => this.tell(), Math.max(0, at - Date.now()));
  }

  private tell() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { panel, subject, about, goto, home, live } = this;
    if (!panel || !subject || !this.ready) return;

    this.last = Date.now();
    void panel.webview.postMessage(
      scratchView({
        about,
        goto,
        home,
        live,
        mayFollow: mayFollow(),
        subject,
        input: this.inputOf(subject.id),
      }),
    );
    this.goto = false;
  }

  private inputOf(id: string) {
    return this.inputs.get(id) ?? noInput;
  }

  private ask(soon = false) {
    if (!this.subject) return;
    const text = templateOf(this.subject);
    this.live.ask({ text, variables: this.samples(this.subject.id) }, soon);
  }

  private fillIn(id: string, text: string, note = "") {
    const before = this.inputOf(id);
    try {
      const values = readSamples(text);
      this.inputs.set(id, { text, values, note, wrong: false });
    } catch (error) {
      // The last values that could be read stay in use.
      this.inputs.set(id, {
        text,
        values: before.values,
        note: (error as Error).message,
        wrong: true,
      });
    }

    if (this.subject?.id === id) {
      this.ask();
      // The checks only want to know which names there are.
      const names = Object.keys(this.samples(id));
      if (String(names) !== String(Object.keys(before.values)))
        this.events.onNames(this.subject.doc);
    }
    this.draw();
  }

  private async take() {
    const from = this.subject;
    if (!from?.take) return;
    if (this.inputOf(from.id).wrong) {
      void window.showInformationMessage(
        t("Correct or empty the sample values first."),
      );
      return;
    }

    const taken = await from.take();
    if (!taken || this.subject?.id !== from.id) return;
    const text = samplesText({ ...this.samples(from.id), ...taken.samples });
    if (text.length > maxSamples) {
      void window.showInformationMessage(
        t("Recorded inputs are too large. Enter a smaller sample."),
      );
      return;
    }
    this.goto = true;
    this.fillIn(from.id, text, taken.note);
  }

  private help() {
    if (!workspace.isTrusted)
      return commands.executeCommand("workbench.trust.manage");
    return commands.executeCommand(
      this.home.away() ? "spook.tryAgain" : "spook.connect",
    );
  }

  private async copy() {
    if (!this.live.good) return;
    await env.clipboard.writeText(wholeText(this.live.good.result));
    window.setStatusBarMessage(t("Copied the whole result."), 4000);
  }

  // What the page asks for.
  private async run(message: unknown) {
    const { panel, subject } = this;
    if (!mapping(message) || !panel || !subject) return;
    switch (message.action) {
      case "ready":
        this.ready = true;
        return this.tell();
      case "run":
        return this.live.now();
      case "copy":
        return this.copy();
      case "help":
        return this.help();
      case "take":
        return this.take();
      case "fill": {
        const missing = this.live.mistake?.missing;
        if (missing === undefined) return;
        const { text, note } = this.inputOf(subject.id);
        this.goto = true;
        return this.fillIn(subject.id, withName(text, missing), note);
      }
      case "samples":
        if (typeof message.text === "string" && message.about === this.about)
          this.fillIn(subject.id, message.text);
    }
  }
}
