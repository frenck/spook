import type { TerminalDimensions } from "vscode";
import { WebSocket } from "ws";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { passOptions } from "../pass.ts";

// The name of an app starts with a hash of the repository it comes from. So the
// same app has another name from the beta and the edge repository.
const apps = [
  { slug: "core_ssh", label: "Terminal & SSH" },
  { slug: "a0d7b954_ssh", label: "Advanced SSH & Web Terminal" },
  { slug: "df843657_ssh", label: "Advanced SSH & Web Terminal (beta)" },
  { slug: "40817795_ssh", label: "Advanced SSH & Web Terminal (edge)" },
];

async function terminalInfo(
  { client }: Remote,
  app: (typeof apps)[number],
  stopped?: string[],
) {
  // Home Assistant gives an error for an app that is not installed.
  const info = await client
    .request("supervisor/ingress/info", { slug: app.slug })
    .catch(() => undefined);
  if (mapping(info) && info.slug === app.slug && info.state === "stopped")
    stopped?.push(app.label);
  if (
    !mapping(info) ||
    info.slug !== app.slug ||
    info.state !== "started" ||
    typeof info.ingress_url !== "string" ||
    !/^\/api\/hassio_ingress\/[a-zA-Z0-9_-]+\/$/.test(info.ingress_url)
  )
    return;
  return { slug: app.slug, label: app.label, route: info.ingress_url };
}

export async function terminals(remote: Remote, stopped: string[] = []) {
  const available = await Promise.all(
    apps.map((app) => terminalInfo(remote, app, stopped)),
  );
  return available.filter((app) => app !== undefined);
}

type App = Awaited<ReturnType<typeof terminals>>[number];

function size({ columns, rows }: TerminalDimensions) {
  return { columns, rows };
}

type Terminal = {
  dimensions: () => TerminalDimensions;
  write: (data: string) => void;
  ended: (failed: boolean) => void;
};

// Both apps run writable ttyd behind Supervisor authentication. Their shared
// tmux session may already be running a command, so never inject startup text.
export async function openShell(
  remote: Remote,
  app: App,
  signal: AbortSignal,
  { dimensions, write, ended }: Terminal,
) {
  const url = new URL(remote.address);
  const origin = url.origin;
  url.pathname += app.route.slice(1) + "ws";
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  signal.throwIfAborted();
  const result = await remote.client.request("supervisor/ingress/session", {
    slug: app.slug,
  });
  signal.throwIfAborted();
  if (
    !mapping(result) ||
    typeof result.session !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(result.session)
  )
    throw new Error(t("Missing Ingress session"));
  const pass = passOptions(url);
  const socket = new WebSocket(url, "tty", {
    ...pass,
    origin,
    headers: { ...pass?.headers, Cookie: "ingress_session=" + result.session },
    followRedirects: false,
    handshakeTimeout: 15000,
    perMessageDeflate: false,
    maxPayload: 4 * 1024 * 1024,
  });
  const abort = () => socket.terminate();
  signal.addEventListener("abort", abort, { once: true });
  const decoder = new TextDecoder();
  // The Core proxy can accept a WebSocket before the app answers.
  const startup = setTimeout(abort, 20000);
  let ready = false;
  // Core checks the current user's app access on ingress/info. An upgraded
  // socket can outlive that permission, the app or its original route.
  let checking = false;
  async function checkAccess() {
    if (checking || signal.aborted || socket.readyState !== WebSocket.OPEN)
      return;
    checking = true;
    const info = await terminalInfo(remote, app);
    checking = false;
    if (!signal.aborted && info?.route !== app.route) abort();
  }
  const access = setInterval(() => void checkAccess(), 30_000);
  socket.on("open", () => {
    if (signal.aborted || socket.protocol !== "tty") return abort();
    socket.send(Buffer.from(JSON.stringify(size(dimensions()))));
  });
  socket.on("message", (data, binary) => {
    if (signal.aborted || !binary || !Buffer.isBuffer(data) || !data.length)
      return;
    // Ignore ttyd's window title and browser preference frames.
    if (data[0] !== 48) return;
    clearTimeout(startup);
    ready = true;
    write(decoder.decode(data.subarray(1), { stream: true }));
  });
  socket.on("error", abort);
  socket.on("close", (code) => {
    clearTimeout(startup);
    clearInterval(access);
    signal.removeEventListener("abort", abort);
    if (!signal.aborted) ended(!ready || code !== 1000);
  });
  function send(frame: string) {
    if (signal.aborted || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 1024 * 1024) return abort();
    socket.send(Buffer.from(frame));
  }
  return {
    input(text: string) {
      if (ready) send("0" + text);
    },
    resize() {
      send("1" + JSON.stringify(size(dimensions())));
    },
  };
}
