/**
 * What Spook keeps out, kept up to date while a page shows it, and the
 * buttons that change Spook's own list.
 *
 * `spook/exclusions/list` is a list, not a subscription. So it is asked
 * again whenever a registry says something changed that could move the
 * label: an entity, a device or an area got it or lost it, or a label came,
 * went or got renamed. Home Assistant's own events, the ones the frontend
 * follows to keep `hass` up to date. Not `hass` itself: it leaves disabled
 * entities out, and a disabled entity can carry the label.
 *
 * A change to the list made here answers with the list, so it shows at
 * once. One made in another tab fires no event: the page asks again when
 * it is looked at again.
 */
import {
  fetchSpookExclusions,
  type SpookExclusionKind,
  type SpookExclusionsAnswer,
} from "@spook/shared/websocket/exclusions-list";
import { addSpookExclusion } from "@spook/shared/websocket/exclusions-add";
import { makeSpookExclusionLabel } from "@spook/shared/websocket/exclusions-make-label";
import { removeSpookExclusion } from "@spook/shared/websocket/exclusions-remove";
import type { HomeAssistant } from "@spook/shared/hass";
import { onScopeDispose, ref, shallowRef } from "vue";
import {
  LIST_KEYS,
  NAMED_KINDS,
  type Named,
  type NamedKind,
  type Names,
} from "../exclusions";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";
import { useStrings } from "./strings";

/** The registry events that can change what carries the label, or a name. */
export const REGISTRY_EVENTS = [
  "entity_registry_updated",
  "device_registry_updated",
  "area_registry_updated",
  "floor_registry_updated",
  "label_registry_updated",
] as const;

/**
 * How long to wait after a registry event before asking. A label put on 50
 * entities at once is 50 events, and one ask.
 */
export const SETTLE_FOR = 250;

/** The URL path Home Assistant gives the default dashboard. */
export const DEFAULT_DASHBOARD = "lovelace";

interface LabelEntry {
  label_id: string;
  name: string;
}

interface FloorEntry {
  floor_id: string;
  name: string;
}

interface DashboardEntry {
  url_path: string;
  title: string;
}

interface ConfigEntry {
  entry_id: string;
  domain: string;
  title: string;
}

interface PipelineList {
  pipelines: { id: string; name: string }[];
}

type BlueprintList = Record<string, { metadata?: { name?: string } }>;

/** The domains that have blueprints, for the rule about unused ones. */
const BLUEPRINT_DOMAINS = ["automation", "script"];

const asMap = <Entry>(
  entries: Entry[],
  of: (entry: Entry) => [string, Named],
): ReadonlyMap<string, Named> => new Map(entries.map(of));

/** Asks Home Assistant what the things of one kind are called. */
export const fetchNames = async (
  hass: HomeAssistant,
  kind: NamedKind,
  defaultDashboard: string,
): Promise<ReadonlyMap<string, Named>> => {
  switch (kind) {
    case "floor":
      return asMap(
        await hass.callWS<FloorEntry[]>({ type: "config/floor_registry/list" }),
        (floor) => [floor.floor_id, { name: floor.name }],
      );
    case "label":
      return asMap(
        await hass.callWS<LabelEntry[]>({ type: "config/label_registry/list" }),
        (label) => [label.label_id, { name: label.name }],
      );
    case "dashboard": {
      const dashboards = await hass.callWS<DashboardEntry[]>({
        type: "lovelace/dashboards/list",
      });
      return asMap(
        [
          { url_path: DEFAULT_DASHBOARD, title: defaultDashboard },
          ...dashboards,
        ],
        (dashboard) => [
          dashboard.url_path,
          { name: dashboard.title, detail: `/${dashboard.url_path}` },
        ],
      );
    }
    case "config_entry":
      return asMap(
        await hass.callWS<ConfigEntry[]>({ type: "config_entries/get" }),
        (entry) => [
          entry.entry_id,
          { name: entry.title, detail: entry.domain },
        ],
      );
    case "assist_pipeline": {
      const { pipelines } = await hass.callWS<PipelineList>({
        type: "assist_pipeline/pipeline/list",
      });
      return asMap(pipelines, (pipeline) => [
        pipeline.id,
        { name: pipeline.name },
      ]);
    }
    case "blueprint": {
      const lists = await Promise.all(
        BLUEPRINT_DOMAINS.map((domain) =>
          hass.callWS<BlueprintList>({ type: "blueprint/list", domain }),
        ),
      );
      return new Map(
        lists.flatMap((list, index) =>
          Object.entries(list).map(([path, blueprint]): [string, Named] => [
            `${BLUEPRINT_DOMAINS[index]}:${path}`,
            { name: blueprint.metadata?.name || path, detail: path },
          ]),
        ),
      );
    }
  }
};

/** The named kinds something on the list is of, the label's always. */
const namedKindsIn = (answer: SpookExclusionsAnswer): NamedKind[] =>
  NAMED_KINDS.filter(
    (kind) => kind === "label" || answer.excluded[LIST_KEYS[kind]].length > 0,
  );

/** The key a thing is busy under, while its button waits for an answer. */
export const busyKey = (kind: SpookExclusionKind, thingId: string) =>
  `${kind}\u0000${thingId}`;

// Every page showing the list, to hear about a change made elsewhere in the
// panel, like an undo from a toast the Repairs page left behind.
const changeListeners = new Set<() => void>();

/** Tells every page showing the list that it changed under it. */
export const exclusionsChanged = () => {
  for (const listener of changeListeners) {
    listener();
  }
};

export const useSpookExclusions = () => {
  const hass = useHass();
  const t = useStrings();
  const exclusions = shallowRef<SpookExclusionsAnswer>();
  const names = shallowRef<Names>({});
  const loaded = ref(false);
  const problem = ref<RulesProblem>();
  // What has a button under way: a thing going on or off the list, or the
  // label being made again.
  const busy = shallowRef<ReadonlySet<string>>(new Set());
  const makingLabel = ref(false);

  let stopped = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts up for every ask, so an answer that arrives after a newer ask
  // started is recognised and dropped.
  let generation = 0;

  // Which ask of names was the last for each kind. Two asks overlap, like
  // the dialog's and one after a registry event: what the older one got
  // must not win over what the newer one got.
  const lastNameAsk: Partial<Record<NamedKind, number>> = {};
  let nameAskCount = 0;

  /**
   * Asks the names of these kinds, and returns what it got, for the caller
   * to keep straight away. A kind whose ask fails forgets what it had:
   * names from before could call something gone that came since. Its
   * things go by their ID then, and are not said to be gone. A kind asked
   * again meanwhile is left out: the newer ask has it.
   */
  const fetchAllNames = async (kinds: readonly NamedKind[]) => {
    const ask = ++nameAskCount;
    for (const kind of kinds) {
      lastNameAsk[kind] = ask;
    }

    const fetched = await Promise.all(
      kinds.map(async (kind) => {
        try {
          return [
            kind,
            await fetchNames(
              hass.value,
              kind,
              t("exclusions_page.default_dashboard"),
            ),
          ] as const;
        } catch {
          return [kind, undefined] as const;
        }
      }),
    );
    return Object.fromEntries(
      fetched.filter(([kind]) => lastNameAsk[kind] === ask),
    ) as Names;
  };

  const read = async () => {
    const current = ++generation;
    clearTimeout(retryTimer);
    retryTimer = undefined;

    let answer: SpookExclusionsAnswer;
    let fetched: Names;
    try {
      answer = await fetchSpookExclusions(hass.value);
      fetched = await fetchAllNames(namedKindsIn(answer));
    } catch (error) {
      if (current !== generation || stopped) {
        return;
      }
      problem.value = problemOf(error);
      loaded.value = true;
      if (problem.value !== "failed") {
        retryTimer = setTimeout(() => void read(), RETRY_AFTER);
      }
      return;
    }

    if (current !== generation || stopped) {
      return;
    }
    exclusions.value = answer;
    names.value = { ...names.value, ...fetched };
    problem.value = undefined;
    loaded.value = true;
  };

  const readSoon = () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      void read();
    }, SETTLE_FOR);
  };

  /**
   * Names for the dialog: every named kind, asked again, since what the
   * house has may have changed since the page asked.
   */
  const loadAllNames = async () => {
    const fetched = await fetchAllNames(NAMED_KINDS);
    if (!stopped) {
      names.value = { ...names.value, ...fetched };
    }
  };

  /**
   * Changes the list, and shows what Home Assistant answers. A read that
   * was under way is dropped: this answer is newer.
   */
  const change = async (
    kind: SpookExclusionKind,
    thingId: string,
    call: typeof addSpookExclusion,
  ) => {
    const key = busyKey(kind, thingId);
    busy.value = new Set([...busy.value, key]);
    try {
      const answer = await call(hass.value, kind, thingId);
      if (stopped) {
        return;
      }
      ++generation;
      exclusions.value = answer;
    } finally {
      const next = new Set(busy.value);
      next.delete(key);
      busy.value = next;
    }
  };

  const add = (kind: SpookExclusionKind, thingId: string) =>
    change(kind, thingId, addSpookExclusion);

  const remove = (kind: SpookExclusionKind, thingId: string) =>
    change(kind, thingId, removeSpookExclusion);

  /** Makes the label again, and asks what carries it: a taken one may. */
  const makeLabel = async () => {
    makingLabel.value = true;
    try {
      await makeSpookExclusionLabel(hass.value);
      await read();
    } finally {
      makingLabel.value = false;
    }
  };

  const connection = hass.value.connection;
  const unsubscribes = REGISTRY_EVENTS.map((eventType) =>
    connection.subscribeEvents(readSoon, eventType).catch(() => undefined),
  );

  // The connection is back, after Home Assistant restarted or the network
  // dropped. What changed meanwhile, no event told.
  const reconnected = () => void read();
  connection.addEventListener("ready", reconnected);

  // Back on this tab. The list changed in another one, or a label was
  // taken as Spook's: neither fires an event this page hears.
  const lookedAt = () => {
    if (document.visibilityState === "visible") {
      readSoon();
    }
  };
  document.addEventListener("visibilitychange", lookedAt);

  changeListeners.add(readSoon);

  onScopeDispose(() => {
    changeListeners.delete(readSoon);
    stopped = true;
    clearTimeout(settleTimer);
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
    document.removeEventListener("visibilitychange", lookedAt);
    for (const unsubscribe of unsubscribes) {
      unsubscribe
        .then((stop) => stop?.())
        .catch(() => {
          // Gone with the connection already.
        });
    }
  });

  void read();

  return {
    loaded,
    problem,
    exclusions,
    names,
    busy,
    makingLabel,
    add,
    remove,
    makeLabel,
    loadAllNames,
  };
};
