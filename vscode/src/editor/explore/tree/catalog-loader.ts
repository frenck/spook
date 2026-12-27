import { t } from "../../../i18n.ts";
import type { DomainTitles } from "../../home/domain-names.ts";
import type { HomeData } from "../../home/home-data.ts";
import type { StateLabel } from "../../watch/reading.ts";
import { type Catalog, inventory } from "./inventory.ts";

export type Registry = Awaited<ReturnType<HomeData["targets"]>>;
type Load = { result: Promise<Catalog | undefined>; explicit: boolean };
type Answer = {
  registry: Registry;
  states: Awaited<ReturnType<HomeData["entities"]>>;
  titles: DomainTitles;
};
type Listeners = {
  visible: () => boolean;
  loaded: (catalog: Catalog, registry: Registry) => void;
  // There is trouble, or it is over.
  settled: () => void;
};

// Translation responses expire independently of the entity and registry caches.
function sameTitles(before: DomainTitles, after: DomainTitles) {
  if (before === after) return true;
  if (!before || !after) return false;
  const keys = Object.keys(before);
  return (
    keys.length === Object.keys(after).length &&
    keys.every((key) => before[key] === after[key])
  );
}

// Reads all entities of the home, once for everyone who asks at the same time.
export class CatalogLoader {
  catalog?: Catalog;
  label?: StateLabel;
  // What the last read of the home had to say, if anything.
  trouble?: string;
  // The states are from before a lost connection, until fresh ones are in.
  past = false;
  private source?: HomeData;
  private away = false;
  private pending?: Load;
  private previous?: Answer;
  private readonly listeners: Listeners;

  constructor(listeners: Listeners) {
    this.listeners = listeners;
  }

  // Without `explicit`, only a visible tree needs the answer.
  load(explicit: boolean): Load["result"] | undefined {
    const { source, pending } = this;
    if (!source) return;
    if (this.away) return Promise.resolve(this.catalog);
    if (pending) {
      // Commands such as Find Entity may need the catalog even if Home closes.
      pending.explicit ||= explicit;
      return pending.result;
    }

    const request = Promise.all([
      source.targets(),
      source.entities(),
      source.domainTitles(),
      source.stateLabels?.(),
    ])
      .then(([registry, states, titles, label]) => {
        if (source !== this.source) return;
        // A registry event replaced this load. A command that waits for it
        // still gets its answer, also when nothing else asks for a new one.
        if (this.pending !== own)
          return own.explicit ? this.load(true) : undefined;
        if (!this.listeners.visible() && !own.explicit) {
          // A reveal can join before finally runs. Never share a skipped load.
          this.pending = undefined;
          return;
        }
        return this.accept({ registry, states, titles }, label);
      })
      .catch((error) => {
        if (this.pending === own && this.listeners.visible()) {
          this.trouble = t("Could not load entities. Refresh to try again.");
          this.listeners.settled();
        }
        throw error;
      })
      .finally(() => {
        if (this.pending === own) this.pending = undefined;
      });
    const own: Load = { result: request, explicit };
    this.pending = own;
    return request;
  }

  // The next one to ask gets a new answer.
  startOver() {
    this.pending = undefined;
  }

  lose() {
    this.away = true;
    this.past = true;
    this.pending = undefined;
  }

  // With `returned`, the same home is back, and its old rows wait for the
  // fresh ones to take over.
  connect(source: HomeData | undefined, returned: boolean) {
    this.source = source;
    this.away = false;
    this.past = returned;
    this.pending = undefined;
    this.previous = undefined;
    if (!returned) this.catalog = this.label = this.trouble = undefined;
  }

  dispose() {
    this.source = undefined;
    this.pending = undefined;
  }

  private accept(answer: Answer, label: StateLabel | undefined) {
    const { registry, states, titles } = answer;
    const { previous } = this;
    // The same answer keeps the rows, so nothing on the screen moves.
    if (
      previous?.states !== states ||
      previous.registry !== registry ||
      !sameTitles(previous.titles, titles)
    ) {
      this.past = false;
      this.label = label;
      this.catalog = inventory(registry, states, titles);
      this.listeners.loaded(this.catalog, registry);
    }
    this.previous = answer;
    this.trouble = registry?.complete
      ? undefined
      : t("Entity registry information is incomplete.");
    this.listeners.settled();
    return this.catalog;
  }
}
