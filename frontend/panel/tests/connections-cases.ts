/**
 * What `spook/xray/connections` answers for the homes the tests build:
 * looked up in the backend's own cases, `tests/xray/connections/xray_connections_cases.json`.
 * The backend's tests answer every one of them, so a page test draws what
 * the backend says of that home.
 *
 * A home no case has fails, and says how to add it. With `XRAY_RECORD=<dir>`
 * every ask is written down, and
 * `uv run python script/xray_connections_cases.py fold <dir>` has the
 * backend answer them all: the cases are then what the tests ask, no more.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  XrayConnections,
  XrayConnectionsScope,
} from "@spook/shared/websocket/xray-connections";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type { Home } from "../src/xray";
import type { Connections } from "../src/xray-connections";
import {
  connectionsFromAnswer,
  floorFromAnswer,
  roomFromAnswer,
} from "../src/xray-connections-answer";
import type { FloorConnections } from "../src/xray-connections-floor";
import type { RoomConnections } from "../src/xray-connections-room";

/** A scope the way the cases write it. */
interface CaseScope {
  kind: "home" | "floor" | "area";
  id: string | null;
}

export interface Cases {
  overviews: Record<string, XrayOverview>;
  links: Record<string, XrayLinks>;
  cases: Record<
    string,
    {
      overview: string;
      links: string;
      scope: CaseScope;
      answer: XrayConnections | null;
    }
  >;
}

let cases: Cases | undefined;

/** Every case, read once, the first time a test asks. */
export const loadCases = (): Cases =>
  (cases ??= JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        "../../../tests/xray/connections/xray_connections_cases.json",
      ),
      "utf8",
    ),
  ));

/** JSON with its keys sorted: the same home is the same text. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([one], [other]) =>
            one < other ? -1 : one > other ? 1 : 0,
          ),
        )
      : inner,
  );

const keyOf = (overview: unknown, links: unknown, scope: CaseScope): string =>
  // Through JSON first, the way the cases were written: no undefined.
  canonical(JSON.parse(JSON.stringify({ overview, links, scope })));

let answers: Map<string, XrayConnections | null> | undefined;

const answersByHome = () =>
  (answers ??= new Map(
    Object.values(loadCases().cases).map((each) => [
      keyOf(
        loadCases().overviews[each.overview],
        loadCases().links[each.links],
        each.scope,
      ),
      each.answer,
    ]),
  ));

const caseScope = (scope: XrayConnectionsScope): CaseScope =>
  scope.kind === "home"
    ? { kind: "home", id: null }
    : { kind: scope.kind, id: scope.id };

/**
 * What the backend answers for this home and scope; null for a floor or
 * room that is not there.
 */
export const recordedAnswer = (
  overview: XrayOverview,
  links: XrayLinks,
  scope: XrayConnectionsScope,
): XrayConnections | null => {
  const asked = caseScope(scope);
  const target = process.env.XRAY_RECORD;
  if (target) {
    mkdirSync(target, { recursive: true });
    appendFileSync(
      join(target, `${process.pid}.jsonl`),
      `${JSON.stringify({ scope: asked, overview, links })}\n`,
    );
  }

  const answer = answersByHome().get(keyOf(overview, links, asked));
  if (answer !== undefined) {
    return structuredClone(answer);
  }
  const miss =
    "No case of tests/xray/connections/xray_connections_cases.json has this home: run the " +
    "tests with XRAY_RECORD=<dir>, then " +
    "`uv run python script/xray_connections_cases.py fold <dir>`.";
  misses.push(miss);
  throw new Error(miss);
};

/**
 * The asks no case answered, for `tests/connections-cases-setup.ts` to fail
 * the test on. A page swallows the error into its own "could not ask"
 * state, so a test that only counts asks would pass without a case.
 */
export const misses: string[] = [];

/** The whole home through the Connections lens, as the backend says it. */
export const recordedConnections = (
  home: Home,
  overview: XrayOverview,
  links: XrayLinks,
): Connections =>
  connectionsFromAnswer(
    recordedAnswer(overview, links, { kind: "home" })!,
    home,
    overview,
  );

/** One floor through the Connections lens; undefined for one not there. */
export const recordedFloor = (
  home: Home,
  overview: XrayOverview,
  links: XrayLinks,
  floorId: string,
): FloorConnections | undefined => {
  const answer = recordedAnswer(overview, links, {
    kind: "floor",
    id: floorId,
  });
  return answer ? floorFromAnswer(answer, home, overview, floorId) : undefined;
};

/** One room through the Connections lens; undefined for one not there. */
export const recordedRoom = (
  home: Home,
  overview: XrayOverview,
  links: XrayLinks,
  areaId: string,
  noRoomName: string,
): RoomConnections | undefined => {
  const answer = recordedAnswer(overview, links, { kind: "area", id: areaId });
  return answer
    ? roomFromAnswer(answer, home, overview, areaId, noRoomName)
    : undefined;
};
