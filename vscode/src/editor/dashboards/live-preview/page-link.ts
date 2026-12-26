import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";

// Why the page has nothing more to show. It has the words for it.
export type End = "closed" | "home" | "unsupported";

// Signing in can take a while. A page that reloads is back in seconds.
const opening = 10 * 60_000;
const reloading = 60_000;

type Page = {
  // The page is there, and knows nothing yet.
  opened: () => void;
  received: (message: unknown) => void;
  // It stayed away too long, or may not be there anymore.
  gone: () => void;
};

// The way to the page that shows a draft, through Spook in Home Assistant.
export class PageLink {
  private readonly session: string;
  private readonly page: Page;
  private currentRemote: Remote | undefined;
  private unsubscribe: (() => void) | undefined;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  private hasPage = false;
  private hasEnded = false;

  constructor(session: string, page: Page) {
    this.session = session;
    this.page = page;
  }

  get remote() {
    return this.currentRemote;
  }

  // Whether a page is there to get something.
  get isOpen() {
    return this.hasPage;
  }

  // For good. A page that is away for a moment is not closed.
  get isClosed() {
    return this.hasEnded;
  }

  async connect(next: Remote) {
    this.currentRemote = next;
    this.hasPage = false;
    this.unsubscribe = undefined;
    this.waitFor(opening);
    const stop = await next.client.subscribe(
      "spook/editor/inspect",
      { session: this.session, side: "editor", preview: true },
      (event) => this.receive(event, next),
    );
    if (this.hasEnded || this.currentRemote !== next) stop();
    else this.unsubscribe = stop;
  }

  reconnect(next: Remote) {
    this.connect(next).catch(() => this.retry(next));
  }

  // The connection dropped. The page stays as it is.
  disconnect() {
    this.hasPage = false;
  }

  async send(message: Record<string, unknown>) {
    if (!this.hasPage || !this.currentRemote) return;
    try {
      await this.currentRemote.client.request("spook/editor/preview_send", {
        session: this.session,
        side: "editor",
        message,
      });
    } catch {
      // The page left just now. It gets everything again once it is back.
    }
  }

  close(why?: End) {
    const goodbye = why && this.send({ end: why });
    this.hasEnded = true;
    clearTimeout(this.waiting);
    const stop = this.unsubscribe;
    // The page hears why first, and only then that VS Code is gone.
    void Promise.resolve(goodbye).then(() => stop?.());
  }

  private receive(event: unknown, from: Remote) {
    if (this.hasEnded || this.currentRemote !== from || !mapping(event)) return;
    if ("message" in event) this.page.received(event.message);
    else if (event.ready === true) {
      clearTimeout(this.waiting);
      this.hasPage = true;
      this.page.opened();
    } else if (event.ready === false) {
      this.hasPage = false;
      this.waitFor(reloading);
    } else if (event.not_loaded === true) {
      // Spook reloads in Home Assistant. It forgot about this preview.
      this.hasPage = false;
      this.unsubscribe = undefined;
      this.retry(from);
    } else if (event.ended === true) {
      // This account lost the rights for it. The page knows.
      this.hasPage = false;
      this.page.gone();
    }
  }

  // A page that closes does not say so. When it stays away, it is gone.
  private waitFor(time: number) {
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => this.page.gone(), time);
  }

  private retry(next: Remote) {
    // The clock can be the one of a newer connection by now.
    if (this.hasEnded || this.currentRemote !== next) return;
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => {
      if (!this.hasEnded && this.currentRemote === next) this.reconnect(next);
    }, 3000);
  }
}
