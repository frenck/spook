import { FileSystemError, workspace } from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { answerLost, errorCode } from "../../protocol/values.ts";

// How long VS Code waits for a dropped connection to say what became of a
// change. After that Spook looks when it is back.
const returnsWithin = 20_000;

// The connection something was prepared on. It is sent over that one or not at
// all: the next one can be of another person.
export type HeldConnection = { remote: Remote; expected: number };

export type ConnectionHost = {
  current(): Remote | undefined;
  startup?: () => Promise<unknown>;
};

// The way to the home of one configuration folder, and the errors for when
// there is none.
export class FolderConnection {
  readonly home: string;
  remote: Remote | undefined;
  // This home dropped. What it gave stays, until it is back or says goodbye.
  away: Away | undefined;
  private readonly host: ConnectionHost;
  // A window that starts, and waits for its first connection.
  private starting: Away | undefined;
  // Goes up when an answer that is still on its way is about another moment.
  private generation: number;
  private readonly returning: Set<() => void>;

  constructor(home: string, host: ConnectionHost) {
    this.home = home;
    this.host = host;
    this.generation = 0;
    this.returning = new Set();
  }

  get name() {
    return homeName(this.remote ?? this.starting ?? this.home);
  }

  // Not there while the connection is changing to another one.
  get live() {
    return this.host.current() === this.remote ? this.remote : undefined;
  }

  // Says what this means for the files.
  update(remote: Remote | undefined, dropped: Away | undefined) {
    const known = !!(this.away ?? this.remote);
    this.starting = dropped?.home === this.home ? dropped : undefined;
    if (this.starting && known) {
      // The text on the screen stays as it is. Every read and save looks at
      // the connection itself.
      this.remote = undefined;
      this.away = this.starting;
      this.generation++;
      return "away";
    }

    const mine = remote?.home === this.home ? remote : undefined;
    if (mine === this.remote && !this.away) return "same";
    this.remote = mine;
    this.away = undefined;
    this.generation++;
    if (!mine) return "gone";
    for (const resolve of [...this.returning]) resolve();
    return "back";
  }

  // What keeps the files off the screen.
  waitsFor(): "home" | "connection" | undefined {
    if (this.remote) return;
    return this.homeStarts ? "home" : "connection";
  }

  refuseUntrusted() {
    if (!workspace.isTrusted)
      throw FileSystemError.NoPermissions(
        t(
          "Trust this workspace to open the configuration folder of {0}.",
          this.name,
        ),
      );
  }

  async session(): Promise<HeldConnection> {
    this.refuseUntrusted();
    // Never let a save wait for a home that may not come back.
    if (this.away) throw this.waiting();
    if (!this.remote) await this.host.startup?.();
    const { live } = this;
    if (!live) throw this.waiting();
    return { remote: live, expected: this.generation };
  }

  // Who answers, and what an answer has to still be about when it arrives.
  check({ remote, expected }: HeldConnection) {
    if (!workspace.isTrusted) throw FileSystemError.NoPermissions();
    if (remote !== this.live || expected !== this.generation)
      throw this.remote ? this.dropped() : this.waiting();
  }

  // Asks the home something. Its answer is only for the one who asked.
  async ask<T>(question: (remote: Remote) => Promise<T>) {
    const held = await this.session();
    const answer = await question(held.remote);
    this.check(held);
    return answer;
  }

  // The home of a lost answer, once it is back. A question that took too long
  // still has its connection.
  back(within = returnsWithin) {
    if (this.live) return Promise.resolve(this.live);
    return new Promise<Remote | undefined>((resolve) => {
      const done = () => {
        clearTimeout(limit);
        this.returning.delete(done);
        resolve(this.remote);
      };
      const limit = setTimeout(done, within);
      this.returning.add(done);
    });
  }

  // No answer is not a no. It can have been done.
  lost(error: unknown) {
    return answerLost(error) || (errorCode(error) === "error" && !this.remote);
  }

  // It is not known what became of a change without an answer. Look, and never
  // send it again. What is there now can also be of another person: then there
  // is no yes or no.
  async afterLost<Done extends object | boolean>(
    error: unknown,
    finished: (remote: Remote) => Promise<Done | false | undefined>,
  ) {
    const remote = await this.back();
    if (!remote) throw this.unknown();
    let done: Done | false | undefined;
    try {
      done = await finished(remote);
    } catch {
      throw this.unknown();
    }
    if (done) return done;
    // It can still be busy with something that takes long.
    if (done === undefined || errorCode(error) === "timeout")
      throw this.unknown();
    throw this.dropped();
  }

  dropped() {
    return FileSystemError.Unavailable(
      t(
        "The connection dropped before this was done, and nothing changed on {0}. Try again.",
        this.name,
      ),
    );
  }

  private unknown() {
    return FileSystemError.Unavailable(
      t(
        "{0} did not answer, so this may or may not be done. Spook does not send it again. Look at how it is before you try again.",
        this.name,
      ),
    );
  }

  private get homeStarts() {
    return !!this.starting && this.starting.state !== "stopped";
  }

  private waiting() {
    if (this.away)
      return FileSystemError.Unavailable(
        t("{0} is not connected. Try again when it is back.", this.name),
      );
    return FileSystemError.Unavailable(
      this.homeStarts
        ? t(
            "Waiting for {0}. Its configuration folder opens when it answers.",
            this.name,
          )
        : t("Connect to {0} to open its configuration folder.", this.name),
    );
  }
}
