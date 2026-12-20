/**
 * Spook's happiness, the way the panel shows it.
 *
 * The model does all the arithmetic in Python and sends what it worked out.
 * Nothing here adds up a score: this only orders, groups and names.
 */
import { referralLink } from "@spook/shared/referral";
import type { HomeAssistant } from "@spook/shared/hass";
import type { RepairsIssue } from "@spook/shared/repairs";
import { dayNumber, timeOptionsOf } from "@spook/shared/time";
import type {
  HappinessCheck,
  HappinessCounts,
  HappinessLens,
  HappinessMood,
  SpookHappiness,
} from "@spook/shared/websocket/happiness-subscribe";

/** The lenses, in the order of Spook's model. */
export const LENSES: readonly HappinessLens[] = [
  "configuration",
  "reliable",
  "up_to_date",
  "recoverable",
  "secure",
  "system",
];

/** The icons of the lens sensors, so the panel and a dashboard match. */
export const LENS_ICONS: Record<HappinessLens, string> = {
  configuration: "i-mdi-cog",
  reliable: "i-mdi-heart-pulse",
  up_to_date: "i-mdi-update",
  recoverable: "i-mdi-backup-restore",
  secure: "i-mdi-shield-lock",
  system: "i-mdi-server",
};

/** The faces in design/spook/spook.css that go with each mood. */
const FACES: Record<HappinessMood, string> = {
  over_the_moon: "over-the-moon",
  happy: "happy",
  okay: "content",
  uneasy: "uneasy",
  spooked: "spooked",
};

/** While Spook gets to know the home, or looks at it again right now. */
export const LOOKING_FACE = "looking";

/** No mood to go by, like in a home where nothing counts: no worries. */
const CALM_FACE = FACES.okay;

/** The face the ghost wears for a mood, calm for one this panel does not know. */
export const faceOf = (mood: HappinessMood | null): string =>
  (mood && FACES[mood]) ?? CALM_FACE;

/** Where Spook's happiness is explained, on the website. */
export const HAPPINESS_DOCUMENTATION = referralLink(
  "https://spook.boo/happiness",
);

/** The anchor of each lens on that page. Headings there are forever. */
const LENS_ANCHORS: Record<HappinessLens, string> = {
  configuration: "configuration",
  reliable: "reliable",
  up_to_date: "up-to-date",
  recoverable: "recoverable",
  secure: "secure",
  system: "system",
};

export const lensDocumentation = (lens: HappinessLens): string =>
  `${HAPPINESS_DOCUMENTATION}#${LENS_ANCHORS[lens] ?? ""}`;

/**
 * The lenses there are, in the model's order. One a newer Spook added comes
 * last, rather than not at all.
 */
export const lensesOf = (happiness: SpookHappiness): HappinessLens[] => {
  const sent = Object.keys(happiness.lenses) as HappinessLens[];
  return [
    ...LENSES.filter((lens) => sent.includes(lens)),
    ...sent.filter((lens) => !LENSES.includes(lens)),
  ];
};

/**
 * The key of a check's strings under `config_panel`. Spook's own rules go
 * by the names the Rules page shows them by: one name per check, not two.
 */
export const checkStrings = (key: string, check: HappinessCheck): string =>
  check.spook_rule ? `rules.${key}` : `happiness.checks.${key}`;

/**
 * The open issues one of Spook's own rules raised, the way the Repairs
 * page finds them: every issue ID of a rule starts with the rule's key and
 * an underscore. Their order stays, so the worst comes first.
 */
export const issuesOfRule = (
  rule: string,
  issues: readonly RepairsIssue[],
): RepairsIssue[] =>
  issues.filter((issue) => issue.issue_id.startsWith(`${rule}_`));

/** Why nothing in a lens counts. */
export type NotCounting = "could_not_look" | "off" | "ignored" | "not_for_home";

/**
 * Why nothing in a lens counts, from the counts of a lens without a score:
 * whatever keeps a check that applies from counting. Without any of those,
 * every check has nothing to look at: none of them applies to this home,
 * like the Supervisor's checks on an install without one.
 */
export const notCounting = (counts: HappinessCounts): NotCounting => {
  if (counts.checks_could_not_look > 0) {
    return "could_not_look";
  }
  if (counts.checks_off > 0) {
    return "off";
  }
  if (counts.checks_ignored > 0) {
    return "ignored";
  }
  return "not_for_home";
};

/** A check of a lens, with its key. */
export interface KeyedCheck {
  key: string;
  check: HappinessCheck;
}

/** The scored checks of one lens, by how they stand. */
export interface LensChecks {
  /** Failing, the biggest gain first. */
  failing: KeyedCheck[];
  /** Switched off, ignored, or could not look: what makes the number less sure. */
  leftOut: KeyedCheck[];
  passing: KeyedCheck[];
  /** Nothing to look at: they do not apply to this home. */
  notApplying: KeyedCheck[];
}

/**
 * The scored checks of a lens, grouped. Noticed checks are left out: they
 * never count, and are listed on their own.
 *
 * Failing checks go by what they would add to the number, then by weight.
 * The others keep the catalogue's order, which is how the backend sends
 * them. A state this panel does not know yet counts as left out.
 */
export const lensChecks = (
  happiness: SpookHappiness,
  lens: HappinessLens,
): LensChecks => {
  const checks = Object.entries(happiness.checks)
    .filter(([, check]) => check.lens === lens && !check.noticed)
    .map(([key, check]) => ({ key, check }));
  const inState = (state: HappinessCheck["state"]) =>
    checks.filter(({ check }) => check.state === state);

  return {
    // A sort keeps the order of equals, so ties stay in catalogue order.
    failing: inState("failed").sort(
      (one, other) =>
        (other.check.gain ?? 0) - (one.check.gain ?? 0) ||
        other.check.weight - one.check.weight,
    ),
    leftOut: checks.filter(
      ({ check }) =>
        !["failed", "passed", "nothing_to_look_at"].includes(check.state),
    ),
    passing: inState("passed"),
    notApplying: inState("nothing_to_look_at"),
  };
};

/** The checks that counted in a score: they passed, or they failed. */
export const counted = (counts: HappinessCounts): number =>
  counts.checks_passed + counts.checks_failed;

/**
 * The scored checks that apply to this home: every one but those with
 * nothing to look at. A check for Zigbee in a home without it says nothing
 * about how sure the number is.
 */
export const applying = (counts: HappinessCounts): number =>
  counted(counts) +
  counts.checks_off +
  counts.checks_ignored +
  counts.checks_could_not_look;

/**
 * What a credit of a failing check kept, as a whole percent, when it kept
 * anything at all. Only graded checks, like Home Assistant's age, keep some.
 */
export const keptPercent = (check: HappinessCheck): number | undefined => {
  if (check.state !== "failed" || !check.credit) {
    return undefined;
  }
  return Math.round(check.credit * 100);
};

/**
 * Every failing check that counts, across the lenses: what would cheer
 * Spook up most comes first. The same order as in a lens.
 */
export const cheerUp = (happiness: SpookHappiness): KeyedCheck[] =>
  Object.entries(happiness.checks)
    .filter(([, check]) => !check.noticed && check.state === "failed")
    .map(([key, check]) => ({ key, check }))
    // A sort keeps the order of equals, so ties stay in catalogue order.
    .sort(
      (one, other) =>
        (other.check.gain ?? 0) - (one.check.gain ?? 0) ||
        other.check.weight - one.check.weight,
    );

/** The noticed checks that found something: listed, never counted. */
export const noticedChecks = (happiness: SpookHappiness): KeyedCheck[] =>
  happiness.noticed
    .filter((key) => happiness.checks[key])
    .map((key) => ({ key, check: happiness.checks[key]! }));

/**
 * Scored checks with findings that do not count yet, the first to count
 * first. They are not secrets until their hours are up: a battery at 3
 * percent is shown the moment it is low. One without a time never counts
 * on its own, so it goes last.
 */
export const waitingChecks = (happiness: SpookHappiness): KeyedCheck[] =>
  Object.entries(happiness.checks)
    .filter(([, check]) => !check.noticed && (check.waiting ?? 0) > 0)
    .sort(([, one], [, other]) => {
      if (!one.counts_at || !other.counts_at) {
        return Number(!one.counts_at) - Number(!other.counts_at);
      }
      return one.counts_at.localeCompare(other.counts_at);
    })
    .map(([key, check]) => ({ key, check }));

/**
 * When a finding starts to count, the way the person looking reads a time:
 * the time alone today, "tomorrow" and the time the day after, the weekday
 * further on. Their language, time zone and clock.
 */
export const countsWhen = (
  countsAt: string,
  hass: Pick<HomeAssistant, "locale" | "config" | "language">,
  now: Date = new Date(),
): string => {
  const moment = new Date(countsAt);
  const language = hass.locale.language || hass.language || "en";
  const options = timeOptionsOf(hass as HomeAssistant);
  const timeZone = options.timeZone ?? "UTC";
  const time = new Intl.DateTimeFormat(language, {
    ...options,
    hour: "numeric",
    minute: "2-digit",
  }).format(moment);

  const daysAhead = dayNumber(moment, timeZone) - dayNumber(now, timeZone);
  if (daysAhead <= 0) {
    return time;
  }
  if (daysAhead === 1) {
    const tomorrow = new Intl.RelativeTimeFormat(language, {
      numeric: "auto",
    }).format(1, "day");
    return `${tomorrow}, ${time}`;
  }
  return new Intl.DateTimeFormat(language, {
    ...options,
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
  }).format(moment);
};

/** How many of the things behind a check show before the rest folds away. */
export const FOUND_SHOWN = 5;

const HOUR = 60 * 60 * 1000;

/**
 * How long something lasts so far, in words, like "26 hours" or "3 days":
 * hours for the first two days, whole ones that passed. Nothing under a
 * minute. The browser knows how every language says it.
 */
export const lastedFor = (
  since: string,
  language: string,
  now: Date = new Date(),
): string => {
  const lasted = now.getTime() - new Date(since).getTime();
  const [unit, length] =
    lasted >= 48 * HOUR
      ? ["day", 24 * HOUR]
      : lasted >= HOUR
        ? ["hour", HOUR]
        : ["minute", HOUR / 60];
  const count = Math.floor(lasted / (length as number));
  if (count < 1) {
    return "";
  }

  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: unit as string,
    unitDisplay: "long",
  }).format(count);
};

/** A page of Home Assistant itself where a check gets solved. */
export type HomeAssistantPage =
  "repairs" | "backups" | "updates" | "integrations" | "devices" | "settings";

/** Where each page is. Every one of them is in Settings. */
export const HOME_ASSISTANT_PAGES: Record<HomeAssistantPage, string> = {
  repairs: "/config/repairs?historyBack=1",
  backups: "/config/backup/overview",
  updates: "/config/updates",
  integrations: "/config/integrations/dashboard",
  devices: "/config/devices/dashboard",
  settings: "/config/dashboard",
};

/**
 * Where the checks that are not Spook's own rules get solved. Most of them
 * read an issue Home Assistant, the Supervisor or an integration raised, so
 * that is where they go: its repair says what to do. The others go to the
 * page that shows the thing itself.
 */
const SOLVED_ON: Record<string, HomeAssistantPage> = {
  automations_not_loading: "repairs",
  scripts_not_loading: "repairs",
  integration_setup_failed: "integrations",
  integration_needs_reauth: "integrations",
  integration_missing: "repairs",
  repairs_from_integrations: "repairs",
  mesh_devices_offline: "devices",
  integration_retrying: "integrations",
  integration_failed_unload: "integrations",
  low_batteries: "devices",
  home_assistant_age: "updates",
  unsupported_versions: "repairs",
  firmware_rejected: "repairs",
  // Home Assistant's own flags, not repairs: restarting and rebooting are
  // in Settings. From Home Assistant 2027.1, a reboot has no repair at all.
  restart_waiting: "settings",
  reboot_waiting: "settings",
  automatic_backup_on: "backups",
  automatic_backup_works: "backups",
  backup_reached_every_location: "backups",
  backup_leaves_machine: "backups",
  leaked_password: "repairs",
  docker_exposed: "repairs",
  apps_unprotected: "repairs",
  thread_default_passphrase: "repairs",
  outdated_encryption: "repairs",
  supervisor_unhealthy: "repairs",
  low_disk_space: "repairs",
  storage_corruption: "repairs",
  disk_wearing_out: "repairs",
  database: "repairs",
  under_voltage: "repairs",
  app_failed_to_start: "repairs",
  deprecated_installation: "repairs",
  time_not_synchronised: "repairs",
};

/** The way from a check to the thing behind it. */
export type WayToTheThing =
  | { kind: "rule"; rule: string }
  | { kind: "home_assistant"; page: HomeAssistantPage; path: string };

/**
 * Where to go to solve a check: Spook's own rule, with its issues on the
 * Repairs page, or the page of Home Assistant that does it. None for a
 * check a newer Spook added that this panel does not know a page for.
 */
export const wayTo = (
  key: string,
  check: HappinessCheck,
): WayToTheThing | undefined => {
  if (check.spook_rule) {
    return { kind: "rule", rule: key };
  }

  const page = SOLVED_ON[key];
  return page
    ? { kind: "home_assistant", page, path: HOME_ASSISTANT_PAGES[page] }
    : undefined;
};
