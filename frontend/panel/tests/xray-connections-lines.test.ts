/**
 * Where the backbone runs on the whole home through the Connections lens:
 * never through the words on the picture. On every whole home of
 * `tests/xray_connections_cases.json`, laid out as wide as a phone's pane
 * and as a desktop's, every line it draws keeps out of every box of words.
 */
import { describe, expect, it } from "vitest";
import { readHome, type DrawnArea } from "../src/xray";
import { connectionsFromAnswer } from "../src/xray-connections-answer";
import {
  connectionSizes,
  lineWords,
  placeConnections,
  type Words,
} from "../src/xray-connections-layout";
import { layoutLook } from "../src/xray-look-layout";
import { loadCases } from "./connections-cases";

const CASES = loadCases();

/** The pane of a phone, 390 wide, and of a desktop beside the side. */
const WIDTHS = [390, 844];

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
  return { picture, words: lineWords(layout, picture.corner, picture.nodes) };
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
          .map((point) => `${line.backbone.key} at ${point.join(",")}`),
      );
      expect(crossings).toEqual([]);
    },
  );

  it("goes around in some of them: the rule is not only kept by luck", () => {
    const around = homes.flatMap(([key]) =>
      WIDTHS.flatMap((width) =>
        drawn(key, width).picture.lines.filter((line) => line.d.includes("Q")),
      ),
    );

    expect(around.length).toBeGreaterThan(0);
  });
});
