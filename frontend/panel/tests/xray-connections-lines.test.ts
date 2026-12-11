/**
 * Where the backbone runs on the whole home through the Connections lens:
 * never through the words on the picture. On every whole home of
 * `tests/xray/connections/xray_connections_cases.json`, laid out as wide as a phone's pane
 * and as a desktop's, every line it draws keeps out of every box of words.
 */
import { describe, expect, it } from "vitest";
import { readHome, type DrawnArea } from "../src/xray";
import { connectionsFromAnswer } from "../src/xray-connections-answer";
import {
  connectionSizes,
  ICON,
  lineWords,
  placeConnections,
  type Words,
} from "../src/xray-connections-layout";
import { layoutLook } from "../src/xray-look-layout";
import { loadCases } from "./connections-cases";

const CASES = loadCases();

/** Panes from a small phone to a wide desktop beside the side. */
const WIDTHS = [320, 382, 390, 600, 844, 1000, 1280, 2000];

/** Every 2 pixels along a path of M, L, Q and C, the way the lens draws them. */
const pointsOf = (d: string): [number, number][] => {
  const points: [number, number][] = [];
  let at: [number, number] = [0, 0];
  for (const [, command, rest] of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const numbers = rest!
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    const ends: [number, number][] = [];
    for (let index = 0; index < numbers.length; index += 2) {
      ends.push([numbers[index]!, numbers[index + 1]!]);
    }
    if (command === "M") {
      at = ends[0]!;
      points.push(at);
      continue;
    }

    const controls = [at, ...ends];
    const length = controls
      .slice(1)
      .reduce(
        (sum, point, index) =>
          sum +
          Math.hypot(
            point[0] - controls[index]![0],
            point[1] - controls[index]![1],
          ),
        0,
      );
    const steps = Math.max(1, Math.ceil(length / 2));
    for (let step = 1; step <= steps; step++) {
      points.push(bezier(controls, step / steps));
    }
    at = ends[ends.length - 1]!;
  }
  return points;
};

/** A point on a Bézier curve of any order, by de Casteljau. */
const bezier = (
  controls: readonly [number, number][],
  t: number,
): [number, number] => {
  let row = [...controls];
  while (row.length > 1) {
    row = row
      .slice(1)
      .map((point, index) => [
        row[index]![0] + (point[0] - row[index]![0]) * t,
        row[index]![1] + (point[1] - row[index]![1]) * t,
      ]);
  }
  return row[0]!;
};

/** How far a point is from the stretch between two others. */
const toStretch = (
  [x, y]: [number, number],
  [ax, ay]: [number, number],
  [bx, by]: [number, number],
) => {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t =
    length === 0
      ? 0
      : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length));
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
};

const inside = ([x, y]: [number, number], words: Words) =>
  x > words.x &&
  x < words.x + words.width &&
  y > words.y &&
  y < words.y + words.height;

const homes = Object.entries(CASES.cases)
  .filter(([, each]) => each.scope.kind === "home" && each.answer !== null)
  .sort(([one], [other]) => (one < other ? -1 : 1));

/** Every whole home, laid out the way the page does at this width. */
const drawn = (key: string, width: number) => {
  const { answer, ...recorded } = CASES.cases[key]!;
  const overview = CASES.overviews[recorded.overview]!;
  const home = readHome(overview);
  const connections = connectionsFromAnswer(answer!, home, overview);
  const layout = layoutLook(
    home,
    connectionSizes(connections, home.noRoom),
    width,
    (area: DrawnArea) => area.devices.length > 0,
  );
  const picture = placeConnections(layout, connections, home.noRoom, {
    under: true,
  });
  // An empty room says so under its name, an empty floor across it: as
  // the page draws them, not as the lens counts its words, so a box the
  // lens forgets still fails.
  const empty = [
    ...layout.tiles.filter((tile) => tile.area.devices.length === 0),
    ...layout.emptyFloors,
  ].map((box) => ({
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
  }));
  return {
    picture,
    words: [...lineWords(layout, picture.corner, picture.nodes), ...empty],
  };
};

describe("the backbone on the whole home, laid out to read down", () => {
  it("has whole homes to hold to it", () => {
    expect(homes.length).toBeGreaterThan(10);
  });

  it.each(homes.flatMap(([key]) => WIDTHS.map((width) => [key, width])))(
    "case %s at %i wide runs no line through words",
    (key, width) => {
      const { picture, words } = drawn(key as string, width as number);

      const crossings = picture.lines.flatMap((line) =>
        pointsOf(line.d)
          .filter((point) => words.some((each) => inside(point, each)))
          .slice(0, 1)
          .map((point) => `${line.line.key} at ${point.join(",")}`),
      );
      expect(crossings).toEqual([]);
    },
  );

  it.each(homes.flatMap(([key]) => WIDTHS.map((width) => [key, width])))(
    "case %s at %i wide lays no network on another",
    (key, width) => {
      const { picture } = drawn(key as string, width as number);

      // Where two networks run the same stretch, one hides the other: the
      // two lines share point after point. Two lines that cross share a
      // point or two where they cross.
      const routed = picture.lines
        .filter((line) => line.d.includes("Q"))
        .map((line) => ({
          line,
          points: new Set(
            pointsOf(line.d).map(
              ([x, y]) => `${Math.round(x)},${Math.round(y)}`,
            ),
          ),
        }));
      const onAnother = routed.flatMap((one, index) =>
        routed
          .slice(index + 1)
          .filter(
            (other) =>
              other.line.line.protocol !== one.line.line.protocol &&
              [...one.points].filter((point) => other.points.has(point))
                .length > 4,
          )
          .map((other) => `${one.line.line.key} on ${other.line.line.key}`),
      );
      expect(onAnother).toEqual([]);
    },
  );

  it.each(homes.flatMap(([key]) => WIDTHS.map((width) => [key, width])))(
    "case %s at %i wide runs no line or trunk through the icon of another device",
    (key, width) => {
      const { picture } = drawn(key as string, width as number);

      // An icon over the middle of a line hides it there, and looks like a
      // hop on the way: straight, around, down out of its room past the row
      // under it, or along a trunk. Its own ends it may run out of, and a
      // trunk those of every line on it.
      const through = (d: string, ends: Set<string>, what: string) =>
        picture.icons
          .filter((icon) => !ends.has(icon.device.id))
          .filter((icon) =>
            pointsOf(d).some((point) =>
              inside(point, {
                x: icon.x - ICON / 2,
                y: icon.y - ICON / 2,
                width: ICON,
                height: ICON,
              }),
            ),
          )
          .map((icon) => `${what} through ${icon.device.id}`);
      const byKey = new Map(
        picture.lines.map((placed) => [placed.line.key, placed.line]),
      );
      const endsOf = (key: string) => {
        const line = byKey.get(key)!;
        return line.to === undefined ? [line.from] : [line.from, line.to];
      };

      expect([
        ...picture.lines.flatMap((placed) =>
          through(placed.d, new Set(endsOf(placed.line.key)), placed.line.key),
        ),
        ...picture.trunks.flatMap((trunk) =>
          through(
            trunk.d,
            new Set([trunk.hub, ...trunk.lines.flatMap(endsOf)]),
            trunk.key,
          ),
        ),
      ]).toEqual([]);
    },
    // Every point of every path past every icon: the biggest home takes a while.
    30_000,
  );

  it.each(homes.flatMap(([key]) => WIDTHS.map((width) => [key, width])))(
    "case %s at %i wide puts each mark on its line, its arrow along it",
    (key, width) => {
      const { picture } = drawn(key as string, width as number);

      // What the network says of a line sits at its device end: on the
      // line as drawn, where it is off the icon, and a one way arrow heads
      // where the line heads there. A first turn near the icon, out of a
      // detour or to a lane, is followed, never cut across, and a curve
      // straight to the other end is followed as it bends.
      const off = picture.lines.flatMap((placed) => {
        const points = pointsOf(placed.d);
        const at: [number, number] = [placed.end.x, placed.end.y];
        let nearest = Infinity;
        let heading = 0;
        for (let index = 1; index < points.length; index++) {
          const from = points[index - 1]!;
          const to = points[index]!;
          const distance = toStretch(at, from, to);
          if (distance < nearest) {
            nearest = distance;
            heading = Math.atan2(to[1] - from[1], to[0] - from[0]);
          }
        }
        const turned = Math.abs(
          ((((placed.end.angle * Math.PI) / 180 - heading + 3 * Math.PI) %
            (2 * Math.PI)) -
            Math.PI) *
            (180 / Math.PI),
        );
        return nearest > 0.5 || turned > 10
          ? [
              `${placed.line.key}: ${nearest.toFixed(1)} off, ${turned.toFixed(0)}° turned`,
            ]
          : [];
      });
      expect(off).toEqual([]);
    },
  );

  it("follows a curve that bends near the icon in some of them", () => {
    // A diagonal straight to the other end: not only straight legs.
    const bent = homes.flatMap(([key]) =>
      WIDTHS.flatMap((width) =>
        drawn(key, width).picture.lines.filter((placed) => {
          const [, x1, y1, cx, cy] = /^M(\S+) (\S+)C(\S+) (\S+)/
            .exec(placed.d)
            ?.map(Number) ?? [0, 0, 0, 0, 0];
          const [ex, ey] = placed.d.split(" ").slice(-2).map(Number);
          // Its first control point off the line to its other end.
          const cross = (cx! - x1!) * (ey! - y1!) - (cy! - y1!) * (ex! - x1!);
          return placed.d.includes("C") && Math.abs(cross) > 1;
        }),
      ),
    );

    expect(bent.length).toBeGreaterThan(0);
  });

  it("follows a first turn near the icon in some of them", () => {
    // Not only straight legs: the rule above is not kept by luck.
    const near = homes.flatMap(([key]) =>
      WIDTHS.flatMap((width) =>
        drawn(key, width).picture.lines.filter((placed) => {
          const [start, ...rest] = pointsOf(placed.d);
          const turn = rest.findIndex(
            (point, index) =>
              index > 0 &&
              Math.abs(
                Math.atan2(
                  point[1] - rest[index - 1]![1],
                  point[0] - rest[index - 1]![0],
                ) -
                  Math.atan2(rest[0]![1] - start![1], rest[0]![0] - start![0]),
              ) > 0.1,
          );
          return (
            placed.d.includes("Q") &&
            turn > 0 &&
            Math.hypot(rest[turn]![0] - start![0], rest[turn]![1] - start![1]) <
              17
          );
        }),
      ),
    );

    expect(near.length).toBeGreaterThan(0);
  });

  it("never squeezes the box of nodes under its narrowest", () => {
    // 210 wide, as beside the house: "Reaches Home Assistant" and a short
    // name each keep to one line, as its rows are measured.
    const squeezed = homes.flatMap(([key]) =>
      WIDTHS.flatMap((width) => {
        const { nodes } = drawn(key, width).picture;
        return nodes && nodes.box.width < 210 ? [`${key} at ${width}`] : [];
      }),
    );

    expect(squeezed).toEqual([]);
  });

  it("goes around in some of them: the rule is not only kept by luck", () => {
    const around = homes.flatMap(([key]) =>
      WIDTHS.flatMap((width) =>
        drawn(key, width).picture.lines.filter((line) => line.d.includes("Q")),
      ),
    );

    expect(around.length).toBeGreaterThan(0);
  });
});
