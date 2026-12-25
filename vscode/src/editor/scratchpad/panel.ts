import {
  commands,
  env,
  type TextDocument,
  ViewColumn,
  type WebviewPanel,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { momentText, t } from "../../i18n.ts";
import { ghostFolder } from "../../pages/ghost.ts";
import { mapping } from "../../protocol/values.ts";
import { liveFeedback } from "../live/live-marks.ts";
import { liveResult } from "./live.ts";
import { scratchPage, type ScratchView } from "./page.ts";
import { listensTo, shownResult, standsStill, wholeText } from "./result.ts";
import {
  maxSamples,
  readSamples,
  type Samples,
  samplesText,
  withName,
} from "./samples.ts";

// A sensor can change many times a second. Nobody reads that fast.
const calm = 250;
// Most answers come before anybody needs to know that they are coming.
const patience = 400;

// A scratch as the page needs it.
export type Subject = {
  id: string;
  doc: TextDocument;
  label: string;
  // Only a template from an automation or script has runs to take values from.
  take?: () => Promise<{ samples: Samples; note: string } | undefined>;
};

type Given = { text: string; values: Samples; note: string; wrong: boolean };

const nothingGiven = (): Given => ({
  text: "",
  values: {},
  note: "",
  wrong: false,
});

export type Home = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
};

// The result beside a scratch. One page follows the scratch somebody is in.
export function resultPanel(
  { current, away }: Home,
  onVisible: () => void,
  onNames: (doc: TextDocument) => void,
) {
  let panel: WebviewPanel | undefined;
  let subject: Subject | undefined;
  // What somebody filled in goes when the tab of the scratch closes. It can be
  // private, so it is never written down anywhere.
  const given = new Map<string, Given>();
  // Another scratch and another home have a number of their own, so the page
  // cannot give one what somebody typed for the other.
  let about = 0;
  let goto = false;
  let ready = false;

  const live = liveResult(() => draw(live.asking ? patience : 0));
  const allowed = () =>
    liveFeedback(workspace.getConfiguration("spook.live").get("feedback")) !==
    "off";

  const names = onHomeNames(() => draw());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = 0;
  let last = 0;
  function draw(delay = 0) {
    if (!panel) return;
    const at = Math.max(Date.now() + delay, last + calm);
    // Something that is due sooner does not wait for this.
    if (timer && due <= at) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(tell, Math.max(0, at - Date.now()));
  }

  function tell() {
    clearTimeout(timer);
    timer = undefined;
    if (!panel || !subject || !ready) return;
    last = Date.now();
    void panel.webview.postMessage(view(subject));
    goto = false;
  }

  const samplesOf = (id: string) => given.get(id) ?? nothingGiven();
  const templateOf = ({ doc }: Subject) =>
    doc.getText().replaceAll("\r\n", "\n");

  function ask(soon = false) {
    if (subject)
      live.ask(
        {
          text: templateOf(subject),
          variables: samplesOf(subject.id).values,
        },
        soon,
      );
  }

  // Why nothing comes from a home now, and what helps.
  function blocked(): Pick<ScratchView, "status" | "say" | "help"> | undefined {
    if (!workspace.isTrusted)
      return {
        status: t("Restricted Mode"),
        say: t(
          "Spook only sends a template to your home from a workspace you trust. What you write here is kept.",
        ),
        help: t("Manage Workspace Trust"),
      };
    if (current()) return;
    const lost = away();
    return {
      status: t("Disconnected"),
      say: lost
        ? t(
            "{0} is not connected. You can go on writing. The result comes back with your home.",
            homeName(lost),
          )
        : t("Connect to a home to see what this template gives."),
      help: lost ? t("Try Again") : t("Connect to Home Assistant"),
    };
  }

  // What to say about a result, and how often it runs.
  function course(): Pick<ScratchView, "status" | "say"> {
    const { good } = live;
    if (!allowed())
      return {
        status: good ? t("Ran at {0}", momentText(good.at)) : "",
        say: t(
          "Live feedback is off in your settings, so this runs when you select Run Now.",
        ),
      };
    if (!good) return { status: "", say: "" };
    if (live.slow)
      return {
        status: t("Once a minute"),
        say: t("This template takes long, so it runs once a minute."),
      };
    if (good.listeners?.all)
      return {
        status: t("Once a minute"),
        say: t(
          "This template listens to everything, so it runs once a minute at most.",
        ),
      };
    if (good.listeners && standsStill(good.listeners))
      return {
        status: t("Ran at {0}", momentText(good.at)),
        say: t(
          "This template listens to nothing. It runs again when you change it, or select Run Now.",
        ),
      };
    return { status: t("Live"), say: t("This follows your home.") };
  }

  function trouble(): Partial<ScratchView> {
    const { mistake } = live;
    if (!mistake) return course();
    const status = t("Mistake");
    if (mistake.missing !== undefined)
      return {
        status,
        say: t(
          "“{0}” has no value here. If it only exists during a run, give it a sample value.",
          mistake.missing,
        ),
        fill: t("Fill In {0}", mistake.missing),
      };
    return mistake.template
      ? {
          status,
          say: t("There is a mistake in this template."),
          mistake: mistake.message,
        }
      : { status: t("No answer"), say: mistake.message };
  }

  function shownHome() {
    const home = current() ?? away();
    return home ? homeName(home) : "";
  }

  function view(subject: Subject): ScratchView {
    const samples = samplesOf(subject.id);
    const blank = !templateOf(subject).trim();
    const block = blocked();
    const { good } = live;
    const old = !live.answered || !!live.mistake || !!block;
    const count = Object.keys(samples.values).length;
    return {
      about,
      home: shownHome(),
      heading: subject.label,
      status: "",
      say: "",
      mistake: "",
      help: "",
      fill: "",
      ...(block ?? (blank ? {} : trouble())),
      ...(live.asking && !block && { say: t("Your home is working on it…") }),
      blank,
      // He sleeps next to an empty page, never next to a problem.
      mood: blank && !block ? "asleep" : undefined,
      ...(good &&
        !blank && {
          result: {
            ...shownResult(good.result),
            from: old
              ? t("From before, at {0}", momentText(good.at))
              : t("From {0}", momentText(good.at)),
            old,
            listens: good.listeners ? listensTo(good.listeners) : [],
            samples: Object.keys(good.question.variables).length
              ? t(
                  "With your sample values. States and the time are those of now.",
                )
              : "",
          },
        }),
      canRun: !block && !blank,
      samples: {
        text: samples.text,
        title: count ? t("Sample Values ({0})", count) : t("Sample Values"),
        note: samples.note,
        wrong: samples.wrong,
        take: !!subject.take && !!current(),
      },
      goto,
    };
  }

  function fillIn(id: string, text: string, note = "") {
    const before = samplesOf(id);
    try {
      given.set(id, { text, values: readSamples(text), note, wrong: false });
    } catch (error) {
      // The last values that could be read stay in use.
      given.set(id, {
        ...before,
        text,
        note: (error as Error).message,
        wrong: true,
      });
    }
    if (subject?.id === id) {
      ask();
      // The checks only want to know which names there are.
      const names = Object.keys(samplesOf(id).values);
      if (String(names) !== String(Object.keys(before.values)))
        onNames(subject.doc);
    }
    draw();
  }

  async function take() {
    const from = subject;
    if (!from?.take) return;
    if (samplesOf(from.id).wrong) {
      void window.showInformationMessage(
        t("Correct or empty the sample values first."),
      );
      return;
    }
    const taken = await from.take();
    if (!taken || subject?.id !== from.id) return;
    const text = samplesText({
      ...samplesOf(from.id).values,
      ...taken.samples,
    });
    if (text.length > maxSamples) {
      void window.showInformationMessage(
        t("Recorded inputs are too large. Enter a smaller sample."),
      );
      return;
    }
    goto = true;
    fillIn(from.id, text, taken.note);
  }

  function help() {
    if (!workspace.isTrusted)
      return commands.executeCommand("workbench.trust.manage");
    return commands.executeCommand(away() ? "spook.tryAgain" : "spook.connect");
  }

  async function copy() {
    if (!live.good) return;
    await env.clipboard.writeText(wholeText(live.good.result));
    window.setStatusBarMessage(t("Copied the whole result."), 4000);
  }

  async function run(message: unknown) {
    if (!mapping(message) || !panel || !subject) return;
    switch (message.action) {
      case "ready":
        ready = true;
        return tell();
      case "run":
        return live.now();
      case "copy":
        return copy();
      case "help":
        return help();
      case "take":
        return take();
      case "fill": {
        const missing = live.mistake?.missing;
        if (missing === undefined) return;
        const { text, note } = samplesOf(subject.id);
        goto = true;
        return fillIn(subject.id, withName(text, missing), note);
      }
      case "samples":
        if (typeof message.text === "string" && message.about === about)
          fillIn(subject.id, message.text);
    }
  }

  function connect() {
    live.connect(workspace.isTrusted ? current()?.client : undefined);
    draw();
  }

  function show(next: Subject) {
    const other = subject?.id !== next.id;
    subject = next;
    if (!panel) {
      const made = window.createWebviewPanel(
        "spook.scratchpad",
        t("Template Result"),
        { viewColumn: ViewColumn.Beside, preserveFocus: true },
        {
          enableScripts: true,
          enableCommandUris: false,
          localResourceRoots: ghostFolder(),
        },
      );
      panel = made;
      ready = false;
      made.onDidDispose(() => {
        if (panel !== made) return;
        panel = undefined;
        clearTimeout(timer);
        timer = undefined;
        live.watch(false);
        live.clear();
        onVisible();
      });
      made.onDidChangeViewState(() => {
        // A page that comes back starts over, and says when it is ready.
        if (!made.visible) ready = false;
        live.watch(made.visible);
      });
      made.webview.onDidReceiveMessage((message: unknown) => void run(message));
      made.webview.html = scratchPage(shownHome(), made.webview);
      onVisible();
    }
    live.keep(allowed());
    if (other) {
      about++;
      live.clear();
    }
    live.watch(panel.visible);
    connect();
    ask(other || !live.good);
    draw();
  }

  return {
    get open() {
      return !!panel;
    },
    show,
    // Another scratch got the attention.
    follow(next: Subject) {
      if (panel) show(next);
    },
    reveal() {
      panel?.reveal(undefined, true);
    },
    edited(doc: TextDocument) {
      if (panel && subject?.doc === doc) ask();
    },
    // The tab of this scratch is gone, and what was filled in with it.
    closed(id: string) {
      given.delete(id);
      if (subject?.id !== id) return;
      subject = undefined;
      panel?.dispose();
    },
    samples: (id: string) => samplesOf(id).values,
    connect,
    settings() {
      live.keep(allowed());
      draw();
    },
    // Signing out and another home take what is private along.
    goodbye() {
      given.clear();
      about++;
      live.clear();
      ask(true);
      draw();
    },
    dispose() {
      names.dispose();
      live.dispose();
      panel?.dispose();
    },
  };
}
