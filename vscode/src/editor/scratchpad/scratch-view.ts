import { type TextDocument, workspace } from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName, severalHomes } from "../../connection/home-name.ts";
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

type Notice = Partial<ScratchView>;

export const templateOf = ({ doc }: Subject) =>
  doc.getText().replaceAll("\r\n", "\n");

export function shownHome({ current, away }: Home) {
  const home = current() ?? away();
  return home && severalHomes() ? homeName(home) : "";
}

// Why nothing comes from a home now, and what helps.
function obstacle(home: Home): Notice | undefined {
  if (!workspace.isTrusted)
    return {
      status: t("Restricted Mode"),
      say: t(
        "Spook only sends a template to your home from a workspace you trust. What you write here is kept.",
      ),
      help: t("Manage Workspace Trust"),
      main: "help",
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
    main: "help",
  };
}

// What to say about a result, and how often it runs.
function rhythm(
  { answered, good, slow }: LiveResult,
  mayFollow: boolean,
): Notice {
  if (!mayFollow)
    return {
      status: good && answered ? t("Ran at {0}", momentText(good.at)) : "",
      say: t(
        "Live feedback is off in your settings, so this runs when you select Run Now.",
      ),
    };
  if (!good) return {};

  const moment = momentText(good.at);
  const from = t("From {0}", moment);
  if (slow)
    return {
      status: t("Once a minute"),
      from,
      say: t("This template takes long, so it runs once a minute."),
      byHand: true,
    };
  if (good.listeners?.all)
    return {
      status: t("Once a minute"),
      from,
      say: t(
        "This template listens to everything, so it runs once a minute at most.",
      ),
      byHand: true,
    };
  if (good.listeners && standsStill(good.listeners))
    return {
      status: t("Ran at {0}", moment),
      say: t(
        "This template listens to nothing. It runs again when you change it, or select Run Now.",
      ),
      byHand: true,
    };
  return { status: t("Live"), from };
}

function mistakeNotice(
  { missing, template, message }: NonNullable<LiveResult["mistake"]>,
  withResult: boolean,
): Notice {
  const status = t("Mistake");
  if (missing !== undefined)
    return {
      status,
      say: t(
        "“{0}” has no value here. If it only exists during a run, give it a sample value.",
        missing,
      ),
      fill: t("Fill In {0}", missing),
      main: "fill",
    };
  if (template)
    return {
      status,
      say: withResult ? t("The result above is from before this mistake.") : "",
      mistake: message,
    };
  return { status: t("No answer"), say: message, byHand: true };
}

export function scratchView(situation: Situation): ScratchView {
  const { about, goto, home, live, mayFollow, subject, input } = situation;
  const { mistake } = live;
  const empty = !templateOf(subject).trim();
  const good = empty ? undefined : live.good;
  const blocked = obstacle(home);

  let notice: Notice = {};
  if (blocked) notice = blocked;
  else if (!empty)
    notice = {
      byHand: !mayFollow,
      ...(mistake ? mistakeNotice(mistake, !!good) : rhythm(live, mayFollow)),
    };
  if (live.asking && !blocked)
    notice = { ...notice, say: t("Your home is working on it…") };

  const old = !live.answered || !!mistake || !!blocked;
  if (good && old)
    notice = {
      ...notice,
      from: t("From before, at {0}", momentText(good.at)),
    };

  // He sleeps next to an empty page, never next to a problem.
  const blank = empty && !blocked;
  const count = Object.keys(input.values).length;
  return {
    about,
    home: shownHome(home),
    heading: subject.label,
    status: "",
    from: "",
    say: "",
    mistake: "",
    help: "",
    fill: "",
    canRun: !blocked && !empty,
    byHand: false,
    ...notice,
    blank,
    mood: blank ? "asleep" : undefined,
    ...(good && {
      result: {
        ...resultText(good.result),
        old,
        listens: good.listeners ? listensTo(good.listeners) : [],
      },
    }),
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
