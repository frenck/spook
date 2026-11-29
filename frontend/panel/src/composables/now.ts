/**
 * The time, for "5 minutes ago" that keeps up while a page stays open.
 *
 * One clock for the whole panel, however many rows show a time: it ticks
 * while anything uses it, and stops once nothing does.
 */
import { onScopeDispose, shallowRef, type Ref } from "vue";

/** How often the clock ticks. "5 minutes ago" needs no seconds. */
export const TICK = 30_000;

const now = shallowRef(new Date());
let users = 0;
let timer: ReturnType<typeof setInterval> | undefined;

export const useNow = (): Readonly<Ref<Date>> => {
  if (users++ === 0) {
    now.value = new Date();
    timer = setInterval(() => {
      now.value = new Date();
    }, TICK);
  }

  onScopeDispose(() => {
    if (--users === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  });

  return now;
};
