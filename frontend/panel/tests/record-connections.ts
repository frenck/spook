/**
 * Records what today's readers of the Connections lens answer, for the
 * backend to match: `XRAY_RECORD=<dir> npx vitest run --project panel`.
 * Without `XRAY_RECORD`, the readers are the readers and nothing happens.
 *
 * Every call to `readConnections`, `readFloor` and `readRoom` in any test
 * goes to `<dir>/<pid>.jsonl`: the overview and links it read, the scope,
 * and its answer the way `spook/xray/connections` says it.
 * `script/xray_connections_cases.py` folds them into
 * `tests/xray_connections_cases.json`.
 *
 * Goes with the readers, when the panel reads the backend.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";

const target = process.env.XRAY_RECORD;

const record = (
  scope: { kind: string; id: string | null },
  overview: XrayOverview,
  links: XrayLinks,
  answer: unknown,
) => {
  if (!target) {
    return;
  }
  mkdirSync(target, { recursive: true });
  appendFileSync(
    join(target, `${process.pid}.jsonl`),
    `${JSON.stringify({ scope, overview, links, answer })}\n`,
  );
};

vi.mock("../src/xray-connections", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/xray-connections")>();
  if (!target) {
    return original;
  }
  const { homeWire } = await import("./connections-wire");
  return {
    ...original,
    readConnections: (...args: Parameters<typeof original.readConnections>) => {
      const [home, overview, links] = args;
      const snapshot = JSON.parse(JSON.stringify({ overview, links }));
      const answer = original.readConnections(...args);
      record(
        { kind: "home", id: null },
        snapshot.overview,
        snapshot.links,
        homeWire(answer, home),
      );
      return answer;
    },
  };
});

vi.mock("../src/xray-connections-floor", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/xray-connections-floor")>();
  if (!target) {
    return original;
  }
  const { floorWire } = await import("./connections-wire");
  return {
    ...original,
    readFloor: (...args: Parameters<typeof original.readFloor>) => {
      const [home, overview, links, , floorId] = args;
      const snapshot = JSON.parse(JSON.stringify({ overview, links }));
      const answer = original.readFloor(...args);
      record(
        { kind: "floor", id: floorId },
        snapshot.overview,
        snapshot.links,
        answer === undefined ? null : floorWire(answer, home),
      );
      return answer;
    },
  };
});

vi.mock("../src/xray-connections-room", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/xray-connections-room")>();
  if (!target) {
    return original;
  }
  const { roomWire } = await import("./connections-wire");
  return {
    ...original,
    readRoom: (...args: Parameters<typeof original.readRoom>) => {
      const [home, overview, links, , areaId] = args;
      const snapshot = JSON.parse(JSON.stringify({ overview, links }));
      const answer = original.readRoom(...args);
      record(
        { kind: "area", id: areaId },
        snapshot.overview,
        snapshot.links,
        answer === undefined ? null : roomWire(answer, home),
      );
      return answer;
    },
  };
});
