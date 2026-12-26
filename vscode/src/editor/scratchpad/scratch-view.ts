import { type TextDocument, workspace } from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { momentText, t } from "../../i18n.ts";
import type { LiveResult } from "./live.ts";
import type { ScratchView } from "./page.ts";
import { listensTo, resultText, standsStill } from "./result.ts";
import type { Samples } from "./samples.ts";

// A scratch as the page needs it.
export type Subject = {
  id: string;
  doc: TextDocument;
  label: string;
  // Only a template from an automation or script has runs to take values from.
  take?: () => Promise<{ samples: Samples; note: string } | undefined>;
};

export type Home = {
  current: () => Remote | undefined;
  away: () => Away | undefined;
};

// The sample values as they are typed, and the last ones that could be read.
export type SampleInput = {
  text: string;
  values: Samples;
  note: string;
  wrong: boolean;
};

type Situation = {
  about: number;
  goto: boolean;
  home: Home;
  live: LiveResult;
  // Whether the settings let a result follow the home by itself.
  mayFollow: boolean;
  subject: Subject;
  input: SampleInput;
};

type Notice = Pick<ScratchView, "status" | "say">;

export const templateOf = ({ doc }: Subject) =>
  doc.getText().replaceAll("\r\n", "\n");

export function shownHome({ current, away }: Home) {
  const home = current() ?? away();
  return home ? homeName(home) : "";
}

// Why nothing comes from a home now, and what helps.
function obstacle(
  home: Home,
): (Notice & Pick<ScratchView, "help">) | undefined {
  if (!workspace.isTrusted)
    return {
      status: t("Restricted Mode"),
      say: t(
        "Spook only sends a template to your home from a workspace you trust. What you write here is kept.",
      ),
      help: t("Manage Workspace Trust"),
    };
  if (home.current()) return;

  const lost = home.away();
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
function rhythm({ good, slow }: LiveResult, mayFollow: boolean): Notice {
  if (!mayFollow)
    return {
      status: good ? t("Ran at {0}", momentText(good.at)) : "",
      say: t(
        "Live feedback is off in your settings, so this runs when you select Run Now.",
      ),
    };
  if (!good) return { status: "", say: "" };
  if (slow)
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

function mistakeNotice({
  missing,
  template,
  message,
}: NonNullable<LiveResult["mistake"]>): Partial<ScratchView> {
  const status = t("Mistake");
  if (missing !== undefined)
    return {
      status,
      say: t(
        "“{0}” has no value here. If it only exists during a run, give it a sample value.",
        missing,
      ),
      fill: t("Fill In {0}", missing),
    };
  if (template)
    return {
      status,
      say: t("There is a mistake in this template."),
      mistake: message,
    };
  return { status: t("No answer"), say: message };
}

function resultView(
  { at, listeners, question, result }: NonNullable<LiveResult["good"]>,
  old: boolean,
): ScratchView["result"] {
  const moment = momentText(at);
  return {
    ...resultText(result),
    from: old ? t("From before, at {0}", moment) : t("From {0}", moment),
    old,
    listens: listeners ? listensTo(listeners) : [],
    samples: Object.keys(question.variables).length
      ? t("With your sample values. States and the time are those of now.")
      : "",
  };
}

export function scratchView(situation: Situation): ScratchView {
  const { about, goto, home, live, mayFollow, subject, input } = situation;
  const { good, mistake } = live;
  const blank = !templateOf(subject).trim();
  const blocked = obstacle(home);

  let notice: Partial<ScratchView> = {};
  if (blocked) notice = blocked;
  else if (!blank)
    notice = mistake ? mistakeNotice(mistake) : rhythm(live, mayFollow);
  if (live.asking && !blocked)
    notice = { ...notice, say: t("Your home is working on it…") };

  const old = !live.answered || !!mistake || !!blocked;
  const count = Object.keys(input.values).length;
  return {
    about,
    home: shownHome(home),
    heading: subject.label,
    status: "",
    say: "",
    mistake: "",
    help: "",
    fill: "",
    ...notice,
    blank,
    // He sleeps next to an empty page, never next to a problem.
    mood: blank && !blocked ? "asleep" : undefined,
    ...(good && !blank && { result: resultView(good, old) }),
    canRun: !blocked && !blank,
    samples: {
      text: input.text,
      title: count ? t("Sample Values ({0})", count) : t("Sample Values"),
      note: input.note,
      wrong: input.wrong,
      take: !!subject.take && !!home.current(),
    },
    goto,
  };
}
