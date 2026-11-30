/**
 * How much the ghost moves on a dashboard that sits open all day.
 *
 * Every face in `spook.css` loops for ever. Fine on a page somebody opens to
 * look at; on a wall tablet it is a ghost bouncing in the corner of your eye
 * from morning to night. So here he plays his mood for a few rounds when he
 * turns up, and when his mood changes, and then rests in its pose. Hovering
 * him plays it again.
 *
 * Every animation is cut to a whole number of its own rounds, so each part
 * stops on its last frame, where it started, and nothing snaps. While he is
 * off screen, whatever is left of it waits. With reduced motion asked for,
 * `spook.css` has no animations at all, and there is nothing to do here.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";

/** About how long he moves, before he rests. */
export const PLAY_FOR = 6000;

type Host = ReactiveControllerHost & HTMLElement & { renderRoot: ParentNode };

export class GhostMotion implements ReactiveController {
  private readonly _host: Host;

  private _svg?: SVGSVGElement;

  // Held on to: a finished animation is not handed out by
  // `getAnimations()` any more, and hover plays those again.
  private _animations: Animation[] = [];

  private _observer?: IntersectionObserver;

  private _onScreen = true;

  public constructor(host: Host) {
    this._host = host;
    host.addController(this);
  }

  public hostConnected(): void {
    if (typeof IntersectionObserver === "undefined") {
      return;
    }

    this._observer = new IntersectionObserver((entries) => {
      this._onScreen = entries.some((entry) => entry.isIntersecting);
      for (const animation of this._animations) {
        if (this._onScreen && animation.playState === "paused") {
          animation.play();
        } else if (!this._onScreen && animation.playState === "running") {
          animation.pause();
        }
      }
    });
    this._observer.observe(this._host);
  }

  public hostDisconnected(): void {
    this._observer?.disconnect();
    this._observer = undefined;
    for (const animation of this._animations) {
      animation.cancel();
    }
    this._animations = [];
    this._svg = undefined;
  }

  /**
   * A new drawing means a new face, or the same one in another theme. Both
   * are worth a few rounds.
   */
  public hostUpdated(): void {
    const svg =
      this._host.renderRoot.querySelector<SVGSVGElement>(".ghost svg") ??
      undefined;
    if (svg === this._svg) {
      return;
    }

    this._svg = svg;
    this._animations =
      svg && typeof svg.getAnimations === "function"
        ? svg.getAnimations({ subtree: true })
        : [];

    for (const animation of this._animations) {
      const duration = Number(animation.effect?.getTiming().duration);
      if (!(duration > 0)) {
        continue;
      }

      animation.effect!.updateTiming({
        iterations: Math.max(1, Math.round(PLAY_FOR / duration)),
      });
    }
    this.replay();
  }

  /** From the start, the way he did when he turned up. */
  public readonly replay = (): void => {
    for (const animation of this._animations) {
      animation.currentTime = 0;
      if (this._onScreen) {
        animation.play();
      } else {
        animation.pause();
      }
    }
  };
}
