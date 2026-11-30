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
 * `spook.css` has no animations at all, and there is nothing to play.
 *
 * The browser makes the animations again whenever their style comes back:
 * when the element is put on the page again, or when reduced motion is
 * switched off. Those loop for ever too, so then they are picked up anew.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";

/** About how long he moves, before he rests. */
export const PLAY_FOR = 6000;

type Host = ReactiveControllerHost &
  HTMLElement & { renderRoot: ParentNode; hasUpdated: boolean };

export class GhostMotion implements ReactiveController {
  private readonly _host: Host;

  private _svg?: SVGSVGElement;

  // Held on to: a finished animation is not handed out by
  // `getAnimations()` any more, and hover plays those again.
  private _animations: Animation[] = [];

  private _observer?: IntersectionObserver;

  private _onScreen = true;

  private _reducedMotion?: MediaQueryList;

  public constructor(host: Host) {
    this._host = host;
    host.addController(this);
  }

  public hostConnected(): void {
    // Back on the page after a render: the drawing is the same, but its
    // animations are new. An update finds them again.
    if (this._host.hasUpdated) {
      this._host.requestUpdate();
    }

    if (typeof matchMedia === "function") {
      this._reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
      this._reducedMotion.addEventListener("change", this._motionChanged);
    }

    if (typeof IntersectionObserver === "undefined") {
      return;
    }

    this._observer = new IntersectionObserver((entries) => {
      this._onScreen = entries.some((entry) => entry.isIntersecting);

      // Under something hidden, like a conditional card or a view not
      // shown, he had no animations. Shown, he has new ones.
      if (this._onScreen) {
        this._adopt();
      }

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
    this._reducedMotion?.removeEventListener("change", this._motionChanged);
    this._reducedMotion = undefined;

    // Off the page, the browser ends the animations itself.
    this._forget();
  }

  /**
   * A new drawing means a new face, or the same one in another theme. Both
   * are worth a few rounds.
   */
  public hostUpdated(): void {
    // Hidden, like a badge without its sensors, the drawing has no
    // animations. Shown again, the same drawing gets new ones.
    if (this._host.hidden) {
      this._forget();
      return;
    }

    const svg =
      this._host.renderRoot.querySelector<SVGSVGElement>(".ghost svg") ??
      undefined;
    if (svg === this._svg) {
      return;
    }

    this._svg = svg;
    this._animations = [];
    this._adopt();
  }

  /**
   * Takes on the animations of the drawing not held yet: cut to whole
   * rounds, and played from the start.
   */
  private _adopt(): void {
    const svg = this._svg;
    if (!svg || typeof svg.getAnimations !== "function") {
      return;
    }

    // Hidden, the browser cancelled what it had: those are gone for good.
    // Finished ones stay, for hover to play again.
    this._animations = this._animations.filter(
      (animation) => animation.playState !== "idle",
    );

    const held = new Set(this._animations);
    const fresh = svg
      .getAnimations({ subtree: true })
      .filter((animation) => !held.has(animation));

    for (const animation of fresh) {
      const duration = Number(animation.effect?.getTiming().duration);
      if (duration > 0) {
        animation.effect!.updateTiming({
          iterations: Math.max(1, Math.round(PLAY_FOR / duration)),
        });
      }

      this._playFromStart(animation);
    }
    this._animations.push(...fresh);
  }

  /**
   * Switched on, reduced motion ends the animations held here. Switched
   * off, it brings new ones. Either way, what is held is gone.
   */
  private readonly _motionChanged = (): void => {
    this._forget();
    this._host.requestUpdate();
  };

  private _forget(): void {
    this._animations = [];
    this._svg = undefined;
  }

  /**
   * From the start, the way he did when he turned up. Only what has come
   * to rest: a part still moving would snap back to its start.
   */
  public readonly replay = (): void => {
    if (this._reducedMotion?.matches) {
      return;
    }

    for (const animation of this._animations) {
      if (animation.playState === "finished") {
        this._playFromStart(animation);
      }
    }
  };

  private _playFromStart(animation: Animation): void {
    animation.currentTime = 0;
    if (this._onScreen) {
      animation.play();
    } else {
      animation.pause();
    }
  }
}
