import type { TextDocument } from "vscode";
import { isMap, isScalar, isSeq } from "yaml";

import { t } from "../../../i18n.ts";
import type { HomeData } from "../../home/home-data.ts";
import { pairOf } from "../../yaml/plain.ts";
import type { BlueprintHome } from "../blueprints/editor.ts";
import { sectionDomain } from "../package-scope.ts";
import { configurationYaml } from "../sections.ts";
import type { ConfigurationSource } from "../workspace.ts";
import {
  catalogVersion,
  integrationRoots,
  platformDomains,
} from "./integration-scopes.ts";
import history from "./migrations.json" with { type: "json" };
import platforms from "./platform-migrations.json" with { type: "json" };

type Migration = {
  version: string;
  source: string;
  deprecated?: string;
  deprecatedSource?: string;
  moved?: string;
  movedSource?: string;
};
const removals: Record<string, Migration> = history;
const retired: Record<string, Migration> = platforms;

type Candidate = {
  domain: string;
  start: number;
  end: number;
  history: Migration;
  platform?: string;
  canRemove?: boolean;
};

function* platformMigrations(
  section: string,
  node: unknown,
  sectionRange?: [number, number, number],
): Generator<Candidate> {
  if (!platformDomains.has(section)) return;
  const list = isSeq(node) && !node.tag && !node.anchor;
  for (const entry of list ? node.items : [node]) {
    if (!isMap(entry) || entry.tag || entry.anchor || entry.has("<<")) continue;
    const pair = pairOf(entry, "platform");
    if (
      !pair ||
      !isScalar(pair.key) ||
      pair.key.anchor ||
      pair.key.tag ||
      !pair.key.range ||
      !isScalar(pair.value) ||
      pair.value.anchor ||
      pair.value.tag ||
      typeof pair.value.value !== "string"
    )
      continue;
    const domain = pair.value.value;
    const platform = section + "." + domain;
    if (!Object.hasOwn(retired, platform)) continue;
    const [start, end] = !list && sectionRange ? sectionRange : pair.key.range;
    yield {
      domain,
      start,
      end,
      history: retired[platform],
      platform,
      canRemove: list || !!sectionRange,
    };
  }
}

// Before 2020.12 Home Assistant used 0.XXX versions. Compare numeric parts,
// never lexicographic strings, and don't assume a beta has a final change.
export function removedBy(home: string, release: string) {
  const match = /^(0|\d{4})\.(\d{1,3})(?:\.(\d+))?(b\d+|\.dev\d+)?$/.exec(home);
  if (!match || +match[2] < 1 || (+match[1] !== 0 && +match[2] > 12))
    return false;
  const [major, minor] = release.split(".").map(Number);
  if (+match[1] !== major) return +match[1] > major;
  if (+match[2] !== minor) return +match[2] > minor;
  return !match[4] || Number(match[3]) > 0;
}

export async function migrationsAt(
  doc: TextDocument,
  source: ConfigurationSource,
  live: BlueprintHome,
  observe?: (data: HomeData) => void,
) {
  const area = source.data.area(source.path);
  if (!area || !source.current()) return [];
  const syntax = configurationYaml(doc);
  if (syntax.errors.length) return [];
  const candidates = [...platformMigrations(area, syntax.contents)];
  for (const map of integrationRoots(syntax.contents, area)) {
    for (const { key, value } of map.items) {
      if (
        !isScalar(key) ||
        key.tag ||
        key.anchor ||
        !key.range ||
        typeof key.value !== "string"
      )
        continue;
      const domain = sectionDomain(key.value);
      if (!Object.hasOwn(removals, domain)) {
        candidates.push(...platformMigrations(domain, value, key.range));
        continue;
      }
      const [start, end] = key.range;
      candidates.push({ domain, start, end, history: removals[domain] });
    }
  }
  if (!candidates.length) return [];
  const version = doc.version;
  const linked = await live(doc);
  const current = () =>
    !doc.isClosed &&
    doc.version === version &&
    source.current() &&
    (!linked || linked.current());
  const home = linked ? linked.data.homeAssistantVersion : catalogVersion;
  if (!home || !current()) return [];
  const findings = candidates.flatMap((item) => {
    const { version, deprecated } = item.history;
    if (removedBy(home, version)) return [{ ...item, warning: false }];
    if (!deprecated || !removedBy(home, deprecated)) return [];
    return [{ ...item, warning: true, canRemove: false }];
  });
  const needsImports = findings.some((item) => !item.warning);
  if (linked && needsImports) observe?.(linked.data);
  const imports = needsImports
    ? await linked?.data.importedDomains()
    : undefined;
  if (!current()) return [];
  return findings.map((item) => {
    const {
      domain,
      history: { version: release, moved, deprecated },
    } = item;
    const target = linked
      ? t("Linked Home Assistant {0}", home)
      : t("Offline catalog for Home Assistant {0}", home);
    const name = item.platform ?? domain;
    if (item.warning && deprecated)
      return {
        ...item,
        current,
        message: t(
          "{0} YAML was deprecated in Home Assistant {1} and is scheduled for removal in Home Assistant {2}. {3}. Check the release notes before migrating.",
          name,
          deprecated,
          release,
          target,
        ),
      };
    const evidence = imports?.has(domain)
      ? t(
          "This home has a loaded import for this integration. Verify this section before removing it.",
        )
      : t(
          "Verify the settings in Home Assistant before removing this section.",
        );
    return {
      ...item,
      current,
      message: moved
        ? t(
            "{0} moved to the UI in Home Assistant {1} and stopped accepting YAML in Home Assistant {2}. {3}. {4}",
            name,
            moved,
            release,
            target,
            evidence,
          )
        : t(
            "{0} stopped accepting YAML in Home Assistant {1}. {2}. {3}",
            name,
            release,
            target,
            evidence,
          ),
    };
  });
}
