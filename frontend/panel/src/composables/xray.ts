/**
 * The whole home in X-ray, followed live while a page shows it.
 *
 * Every tick asks `spook/xray/overview` for all of it again: under a
 * millisecond on a home of 400 devices. See `xray-follow.ts`.
 *
 * While a page follows it, the home is shared with the search in the bar:
 * it searches the home the page shows, not a copy of its own.
 */
import {
  fetchXrayOverview,
  type XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { onScopeDispose, shallowRef, watch, type ShallowRef } from "vue";
import { useXrayFollow } from "./xray-follow";

const followed = shallowRef<XrayOverview>();

/** The home a page follows right now, undefined when none does. */
export const useFollowedXrayOverview = (): Readonly<
  ShallowRef<XrayOverview | undefined>
> => followed;

export const useXrayOverview = () => {
  const {
    answer: overview,
    problem,
    retrying,
    retry,
  } = useXrayFollow(fetchXrayOverview);

  watch(overview, (answer) => (followed.value = answer), { immediate: true });

  // Gone with the page. Unless the next page already shares its own.
  onScopeDispose(() => {
    if (followed.value === overview.value) {
      followed.value = undefined;
    }
  });

  return { overview, problem, retrying, retry };
};
