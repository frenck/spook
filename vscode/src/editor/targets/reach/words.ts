import { countText, t } from "../../../i18n.ts";

type Words = [one: string, other: string, none: string];

const entities: Words = ["{0} entity", "{0} entities", "no entities here"];

// Whole phrases, because "no" bends along with the word behind it in most
// languages. A kind that is not here is called an entity.
export const kinds: Record<string, Words> = {
  alarm_control_panel: [
    "{0} alarm panel",
    "{0} alarm panels",
    "no alarm panels here",
  ],
  assist_satellite: [
    "{0} voice satellite",
    "{0} voice satellites",
    "no voice satellites here",
  ],
  automation: ["{0} automation", "{0} automations", "no automations here"],
  binary_sensor: [
    "{0} binary sensor",
    "{0} binary sensors",
    "no binary sensors here",
  ],
  button: ["{0} button", "{0} buttons", "no buttons here"],
  calendar: ["{0} calendar", "{0} calendars", "no calendars here"],
  camera: ["{0} camera", "{0} cameras", "no cameras here"],
  climate: [
    "{0} climate device",
    "{0} climate devices",
    "no climate devices here",
  ],
  counter: ["{0} counter", "{0} counters", "no counters here"],
  cover: ["{0} cover", "{0} covers", "no covers here"],
  device_tracker: [
    "{0} device tracker",
    "{0} device trackers",
    "no device trackers here",
  ],
  fan: ["{0} fan", "{0} fans", "no fans here"],
  humidifier: ["{0} humidifier", "{0} humidifiers", "no humidifiers here"],
  lawn_mower: ["{0} lawn mower", "{0} lawn mowers", "no lawn mowers here"],
  light: ["{0} light", "{0} lights", "no lights here"],
  lock: ["{0} lock", "{0} locks", "no locks here"],
  media_player: [
    "{0} media player",
    "{0} media players",
    "no media players here",
  ],
  number: ["{0} number", "{0} numbers", "no numbers here"],
  remote: ["{0} remote", "{0} remotes", "no remotes here"],
  scene: ["{0} scene", "{0} scenes", "no scenes here"],
  script: ["{0} script", "{0} scripts", "no scripts here"],
  select: ["{0} select", "{0} selects", "no selects here"],
  sensor: ["{0} sensor", "{0} sensors", "no sensors here"],
  siren: ["{0} siren", "{0} sirens", "no sirens here"],
  switch: ["{0} switch", "{0} switches", "no switches here"],
  timer: ["{0} timer", "{0} timers", "no timers here"],
  todo: ["{0} to-do list", "{0} to-do lists", "no to-do lists here"],
  update: ["{0} update", "{0} updates", "no updates here"],
  vacuum: ["{0} vacuum", "{0} vacuums", "no vacuums here"],
  valve: ["{0} valve", "{0} valves", "no valves here"],
  water_heater: [
    "{0} water heater",
    "{0} water heaters",
    "no water heaters here",
  ],
};

export type ReachedEntities = {
  // The entities the step gets to and can use.
  ids: string[];
  // What kind they are, when they are all the same.
  domain?: string;
  // Something of that kind is there, but not for this step.
  unfit?: boolean;
};

export function countWords({ ids, domain, unfit }: ReachedEntities) {
  if (unfit) return t("nothing here for this step");
  const [one, other, none] =
    domain && Object.hasOwn(kinds, domain) ? kinds[domain] : entities;
  return ids.length ? countText(ids.length, one, other) : t(none);
}
