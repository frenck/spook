import { t } from "../../../i18n.ts";
import { scriptValue } from "../../../webview-text.ts";
export type ChartHistory = {
  items: { state: string; timestamp: number }[];
  start: number;
  end: number;
  unit?: string;
  message?: string;
  limited?: boolean;
};

export const chartStyles = `
#chart {font-variant-numeric:tabular-nums; color:var(--muted)}
#chart svg {display:block;width:100%;overflow:visible;cursor:crosshair;touch-action:pan-y}
#chart text {fill:currentColor;font:12px var(--vscode-font-family)}
#chart .reading {display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin:12px 0}
#chart b {font-weight:600;color:var(--vscode-editor-foreground);font-size:1.2em}
#chart .guide {stroke:var(--line)}
#chart .trace {stroke:var(--accent); stroke-width:2;fill:none;stroke-linejoin:round}
#chart .cursor {stroke:currentColor;stroke-dasharray:3 3}
#chart .segment {stroke:var(--vscode-editor-background);stroke-width:1}
#chart .gap {fill:var(--muted);opacity:.12}
#chart .hint {font-size:.92em;margin-top:6px}
`;

// Recorder states stay in effect up to the next change. Gaps in the trace
// are explicit unknown/unavailable transitions, never interpolated values.
export function chartSeries({ items, start, end }: ChartHistory) {
  if (!(end > start)) return [];
  const states = new Map<number, string>();
  for (const { state, timestamp } of [...items].sort(
    (a, b) => a.timestamp - b.timestamp,
  )) {
    if (Number.isFinite(timestamp) && timestamp <= end)
      states.set(Math.max(start, timestamp), state);
  }
  return Array.from(states, ([timestamp, state]) => {
    const missing = ["unknown", "unavailable", ""].includes(state.trim());
    const number = Number(state);
    return {
      timestamp,
      state,
      missing,
      value: !missing && Number.isFinite(number) ? number : undefined,
    };
  });
}

// These functions run in the nonce-protected webview. Keep their inputs
// separate from the script and render all text through DOM APIs.
function chartView(series: typeof chartSeries, labels: Record<string, string>) {
  const root = document.getElementById("chart");
  if (!root) return () => {};
  const reading = document.createElement("div");
  reading.className = "reading";
  const value = document.createElement("b");
  const time = document.createElement("span");
  reading.append(value, time);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("role", "slider");
  svg.setAttribute("aria-label", labels.recordedStates);
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("aria-valuemin", "0");
  const hint = document.createElement("div");
  hint.className = "hint";
  hint.id = "history-hint";
  svg.setAttribute("aria-describedby", hint.id);

  function attr(node: Element, props: Record<string, string | number>) {
    for (const [key, val] of Object.entries(props))
      node.setAttribute(key, String(val));
  }
  function draw(
    tag: string,
    props: Record<string, string | number>,
    label?: string,
  ) {
    const node = document.createElementNS(ns, tag);
    attr(node, props);
    if (label !== undefined) node.textContent = label;
    svg.append(node);
    return node;
  }
  const clock = new Intl.DateTimeFormat(
    document.documentElement.lang || undefined,
    {
      hour: "2-digit",
      minute: "2-digit",
    },
  );
  let redraw: () => void = () => {};
  let selected: number | undefined;
  new ResizeObserver(() => redraw()).observe(root);

  return (history?: ChartHistory) => {
    if (!history) return;
    const points = series(history);
    const { start, end, unit, message } = history;
    if (!points.length) {
      selected = undefined;
      redraw = () => {};
      root.textContent = message || labels.emptyHistory;
      return;
    }
    hint.textContent =
      points.length === 1 ? labels.singleReading : labels.navigationHint;
    const numbers = points.flatMap((p) =>
      p.value === undefined ? [] : [p.value],
    );
    const low = Math.min(...numbers),
      high = Math.max(...numbers);
    const numeric =
      numbers.length > 0 &&
      Number.isFinite(high - low) &&
      points.every((p) => p.missing || p.value !== undefined);
    const values = high === low ? [low] : [low, low + (high - low) / 2, high];
    // A meter can count far and still move little. The precision follows what
    // is between the lines, so that each of them gets its own number.
    const fractionDigits =
      high === low ? 2 : Math.max(0, 2 - Math.floor(Math.log10(high - low)));
    const format = new Intl.NumberFormat(
      document.documentElement.lang || undefined,
      high === low && Math.abs(low) < 1000
        ? { maximumSignificantDigits: 5 }
        : {
            maximumFractionDigits: numeric ? Math.min(20, fractionDigits) : 0,
          },
    );
    if (!root.contains(svg)) root.replaceChildren(reading, svg, hint);
    redraw = () => {
      svg.replaceChildren();
      const last = points.length - 1;
      const width = root.clientWidth;
      const top = 12,
        bottom = numeric && high !== low ? 164 : 52;
      const left = numeric
        ? Math.min(
            width * 0.3,
            Math.max(32, ...values.map((v) => format.format(v).length * 8 + 9)),
          )
        : 0;
      const span = Math.max(1, width - left);
      const x = (t: number) => left + span * ((t - start) / (end - start));
      const y = (n: number) =>
        high === low
          ? (top + bottom) / 2
          : top + (bottom - top) * ((high - n) / (high - low));
      attr(svg, { height: bottom + 32, "aria-valuemax": last });
      const ticks = Math.min(8, Math.max(1, Math.floor(span / 92)));
      for (let i = 0; i <= ticks; i++) {
        const t = start + ((end - start) * i) / ticks;
        draw("line", {
          class: "guide",
          x1: x(t),
          x2: x(t),
          y1: top,
          y2: bottom,
        });
        draw(
          "text",
          {
            x: x(t),
            y: bottom + 21,
            "text-anchor": i === 0 ? "start" : i === ticks ? "end" : "middle",
          },
          clock.format(t),
        );
      }
      if (numeric) {
        for (const n of values) {
          draw("line", {
            class: "guide",
            x1: left,
            x2: width,
            y1: y(n),
            y2: y(n),
          });
          draw(
            "text",
            { x: left - 8, y: y(n) + 4, "text-anchor": "end" },
            format.format(n),
          );
        }
      }
      const colors = new Map<string, string>();
      const palette = [
        "var(--accent)",
        "var(--vscode-charts-orange)",
        "var(--vscode-charts-green)",
        "var(--vscode-charts-purple)",
        "var(--vscode-charts-yellow)",
      ];
      let path = "",
        shading = "";
      for (const [index, p] of points.entries()) {
        const a = x(p.timestamp),
          b = x(points[index + 1]?.timestamp ?? end);
        if (numeric && p.value !== undefined) {
          path +=
            (index && !points[index - 1].missing ? "V" : "M" + a + " ") +
            y(p.value) +
            "H" +
            b;
          shading +=
            "M" +
            a +
            " " +
            bottom +
            "V" +
            y(p.value) +
            "H" +
            b +
            "V" +
            bottom +
            "Z";
        } else {
          if (!colors.has(p.state))
            colors.set(p.state, palette[colors.size % palette.length]);
          draw("rect", {
            class: p.missing ? "gap" : "segment",
            x: a,
            y: top,
            width: b - a,
            height: bottom - top,
            rx: 3,
            fill: colors.get(p.state)!,
            opacity: 0.28,
          });
          if (b - a > p.state.length * 8 + 14)
            draw(
              "text",
              {
                x: (a + b) / 2,
                y: (top + bottom) / 2 + 4,
                "text-anchor": "middle",
              },
              p.state,
            );
        }
      }
      if (path) {
        draw("path", { fill: "var(--tint)", d: shading });
        draw("path", { class: "trace", d: path });
      }
      const cursor = draw("line", {
        class: "cursor",
        y1: top - 4,
        y2: bottom + 4,
      });
      const dot = draw("circle", {
        r: 4,
        fill: "var(--accent)",
        stroke: "var(--vscode-editor-background)",
        "stroke-width": 2,
      });
      let index = last;
      function choose(i: number) {
        index = Math.min(last, Math.max(0, i));
        const p = points[index];
        selected = index === last ? undefined : p.timestamp;
        const pos = x(p.timestamp);
        attr(cursor, { x1: pos, x2: pos });
        attr(dot, {
          cx: pos,
          cy: numeric && p.value !== undefined ? y(p.value) : top,
          visibility: numeric && !p.missing ? "visible" : "hidden",
        });
        value.textContent =
          (p.state || labels.unknown) +
          (unit && numeric && !p.missing ? " " + unit : "");
        time.textContent = new Date(p.timestamp).toLocaleString(
          document.documentElement.lang || undefined,
        );
        attr(svg, {
          "aria-valuenow": index,
          "aria-valuetext": value.textContent + " · " + time.textContent,
        });
      }
      function at(timestamp: number) {
        if (timestamp < points[0].timestamp) {
          index = 0;
          attr(svg, {
            "aria-valuenow": index,
            "aria-valuetext": labels.noEarlierReading,
          });
          value.textContent = labels.noEarlierReading;
          time.textContent = "";
          attr(dot, { visibility: "hidden" });
          attr(cursor, { x1: x(start), x2: x(start) });
          return;
        }
        let i = last;
        while (i > 0 && points[i].timestamp > timestamp) i--;
        choose(i);
      }
      at(Math.max(points[0].timestamp, Math.min(end, selected ?? end)));
      svg.onpointermove = svg.onpointerdown = (event) => {
        const local = event.clientX - svg.getBoundingClientRect().left;
        at(start + ((end - start) * (local - left)) / span);
      };
      svg.onpointerleave = () => {
        if (document.activeElement !== svg) choose(last);
      };
      svg.onkeydown = (event) => {
        switch (event.key) {
          case "ArrowLeft":
          case "ArrowDown":
            choose(index - 1);
            break;
          case "ArrowRight":
          case "ArrowUp":
            choose(index + 1);
            break;
          case "Home":
            choose(0);
            break;
          case "End":
            choose(last);
            break;
          default:
            return;
        }
        event.preventDefault();
      };
    };
    redraw();
  };
}

export function chartScript() {
  const labels = {
    recordedStates: t("Recorded states"),
    emptyHistory: t("No recorded states in this period."),
    singleReading: t("One reading in this period."),
    navigationHint: t("Hover or use the arrow keys to inspect changes."),
    unknown: t("Unknown"),
    noEarlierReading: t("No earlier reading"),
  };
  return `const renderChart = (${chartView.toString()})(${chartSeries.toString()},${scriptValue(labels)});`;
}
