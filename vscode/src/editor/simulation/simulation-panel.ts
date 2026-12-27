import {
  Disposable,
  type TextDocument,
  type TextDocumentChangeEvent,
  ViewColumn,
  type WebviewPanel,
  window,
  workspace,
} from "vscode";

import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import {
  type AutomationRow,
  readAutomations,
} from "../automations/written-automations.ts";
import { followAutomation, sameMoment } from "./follow.ts";
import {
  maxScenarioSeconds,
  rowScenario,
  type ScenarioEvent,
  type ScenarioModel,
} from "./model.ts";
import { simulationPage, simulationView } from "./page.ts";

type Choice = { event: ScenarioEvent; at?: number };

// What was chosen on the page, or nothing when it is something else.
function choiceIn(message: unknown): Choice | undefined {
  if (!mapping(message)) return;
  const { event, at } = message;
  if (event !== "restart" && event !== "reload" && event !== "retrigger")
    return;
  if (at === undefined) return { event };
  if (typeof at === "number" && at >= 0 && at <= maxScenarioSeconds)
    return { event, at };
}

// The simulation of one automation, that follows its text.
export class SimulationPanel {
  private readonly view: WebviewPanel;
  private readonly automation: ReturnType<typeof followAutomation>;
  private readonly domain: string | undefined;
  private doc: TextDocument;
  private model: ScenarioModel;
  // Keep the moment as it was chosen, with the automation it was chosen in.
  // Half a number typed in a delay then moves nothing for good.
  private choice: Choice & { model: ScenarioModel };
  // Why this is not the automation the way it is now.
  private note = "";
  // The text changed since it was read.
  private behind = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    subject: {
      doc: TextDocument;
      domain: string | undefined;
      row: AutomationRow;
      // A draft holds one automation and nothing else.
      only: boolean;
      model: ScenarioModel;
    },
    closed: () => void,
  ) {
    const { doc, domain, row, only, model } = subject;
    this.doc = doc;
    this.domain = domain;
    this.automation = followAutomation(row, only);
    this.model = model;
    this.choice = { event: "restart", model };

    const view = window.createWebviewPanel(
      "spook.automationSimulation",
      t("Automation simulation"),
      ViewColumn.Beside,
      { enableScripts: true, localResourceRoots: [] },
    );
    this.view = view;
    const subscriptions = Disposable.from(
      workspace.onDidChangeTextDocument((change) => this.changed(change)),
      // Changing the language of a file closes and opens it as well.
      workspace.onDidOpenTextDocument((reopened) => {
        if (!this.isShown(reopened)) return;
        this.doc = reopened;
        this.followSoon();
      }),
      workspace.onDidCloseTextDocument((closed) => this.fileClosed(closed)),
      view.webview.onDidReceiveMessage((message: unknown) =>
        this.receive(message),
      ),
      view.onDidChangeViewState(() => {
        if (!view.visible) clearTimeout(this.timer);
        else if (this.behind) this.follow();
      }),
    );
    view.onDidDispose(() => {
      closed();
      clearTimeout(this.timer);
      subscriptions.dispose();
    });
    view.webview.html = simulationPage();
  }

  dispose() {
    this.view.dispose();
  }

  private isShown(other: TextDocument) {
    return other.uri.toString() === this.doc.uri.toString();
  }

  private show() {
    const { event, at, model } = this.choice;
    const moment =
      at === undefined
        ? undefined
        : sameMoment(model, this.model, event === "retrigger", at);
    void this.view.webview.postMessage({
      ...simulationView(this.model, event, moment),
      asked: at,
      note: this.note,
    });
  }

  private follow() {
    clearTimeout(this.timer);
    this.behind = false;
    const rows = readAutomations(this.doc, this.domain);
    const row = rows && this.automation.find(rows);
    const next = row && rowScenario(row);
    if (next?.status === "ok") {
      this.model = next;
      this.note = "";
    } else if (!rows)
      this.note = t(
        "The YAML cannot be read right now. This is the last version that worked.",
      );
    else if (!row)
      this.note = t(
        "This automation is no longer in the text. This is the last version that worked.",
      );
    else
      this.note = t(
        "This automation cannot be simulated the way it is now. This is the last version that worked.",
      );
    this.show();
  }

  // Behind another tab it is out of sight. It catches up when it is back.
  private followSoon() {
    this.behind = true;
    clearTimeout(this.timer);
    if (this.view.visible) this.timer = setTimeout(() => this.follow(), 250);
  }

  private changed({ document, contentChanges }: TextDocumentChangeEvent) {
    if (!this.isShown(document) || !contentChanges.length) return;
    this.automation.moved(contentChanges);
    this.followSoon();
  }

  private fileClosed(closed: TextDocument) {
    if (!this.isShown(closed)) return;
    clearTimeout(this.timer);
    this.behind = false;
    this.note = t("The file is closed. This is the last version that worked.");
    this.show();
  }

  private receive(message: unknown) {
    // A page that was hidden starts over, and says so.
    if (message === "ready") {
      if (this.behind) this.follow();
      else this.show();
      return;
    }
    const choice = choiceIn(message);
    if (!choice) return;
    this.choice = { ...choice, model: this.model };
    this.show();
  }
}
