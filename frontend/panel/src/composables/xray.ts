/**
 * The whole home in X-ray, followed live while a page shows it.
 *
 * Every tick asks `spook/xray/overview` for all of it again: under a
 * millisecond on a home of 400 devices. See `xray-follow.ts`.
 */
import { fetchXrayOverview } from "@spook/shared/websocket/xray-overview";
import { useXrayFollow } from "./xray-follow";

export const useXrayOverview = () => {
  const {
    answer: overview,
    problem,
    retrying,
    retry,
  } = useXrayFollow(fetchXrayOverview);
  return { overview, problem, retrying, retry };
};
