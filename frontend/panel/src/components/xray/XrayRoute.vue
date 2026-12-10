<script setup lang="ts">
/**
 * The way home, as measured: the route the device's network says it takes,
 * hop by hop, Home Assistant on the left and the picked thing on the right,
 * like the walk. On a phone a stack, the picked thing on top.
 *
 * Every hop has its word on a pill and its own line: solid for strong and
 * okay, dotted for weak and for a message that did not get there, dashed
 * for a way worked out from who hears whom. Never a colour alone. An ordered
 * list in the order a screen reader hears it, a sentence per hop.
 */
import { keptQuery } from "../../composables/xray-lens";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { prefersLessMotion } from "../../composables/pan-zoom";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { focusPath, type FocusStop } from "../../xray-focus";
import { stopWords, type FocusNames } from "../../xray-focus-words";
import type { XraySignalStatus } from "@spook/shared/websocket/xray-links";
import type { RouteNode, RouteRead } from "../../xray-route";
import {
  routeNodeIcon,
  routerNamed,
  routeRoleSentence,
} from "../../xray-route-icons";
import {
  hopSentence,
  measuredWords,
  problemSentence,
  strengthWord,
} from "../../xray-route-words";
import XrayFocusTile from "./XrayFocusTile.vue";

const props = defineProps<{
  route: RouteRead;
  /** The name of the picked thing. */
  device: string;
  /** The device of this page: the route may start at another one. */
  picked: string | undefined;
  names: FocusNames;
  /** The language to say how long ago in. */
  language: string;
  now: Date;
  /** Writes a moment the way the person looking reads it. */
  when: (at: string) => string;
}>();
const t = useStrings();
const location = useRoute();

const toFocus = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(location.query),
});

const hops = computed(() => props.route.hops);

/** Every node, from the device toward Home Assistant. */
const nodes = computed((): RouteNode[] => {
  const [first] = hops.value;
  return first ? [first.from, ...hops.value.map((hop) => hop.to)] : [];
});

const last = computed(() => nodes.value[nodes.value.length - 1]);

/** How to read it, for a route that reaches home: one that stops short says so at its end. */
const intro = computed(() => {
  const [first, second] = hops.value;
  if (!first || props.route.state !== "home") {
    return undefined;
  }
  const values = { device: first.from.name, next: first.to.name };
  return second
    ? t("xray.focus.route.intro", values)
    : t("xray.focus.route.intro_one", values);
});

const age = computed(() =>
  measuredWords(props.route, props.language, props.now, t),
);

/** A bridge's word on a device, in a sentence. */
const sayReach = (
  status: XraySignalStatus,
  values: { by: string; device: string },
): string => {
  switch (status) {
    case "issue":
      return t("xray.focus.route.reach_issue", values);
    case "one_way":
      return t("xray.focus.route.reach_one_way", values);
    case "unreachable":
      return t("xray.focus.route.reach_unreachable", values);
    default:
      return t("xray.focus.route.reach", values);
  }
};

/**
 * What a bridge says of it, like a Hue Bridge: whether it reaches it, in
 * its own word. A bridge that cannot reach it says so plainly: switched off
 * at the wall looks the same to it.
 */
const reachSentence = computed(() => {
  const reach = props.route.reach;
  if (!reach) {
    return undefined;
  }
  const values = { by: reach.by, device: props.device };
  const said = sayReach(reach.status, values);
  // Not of now: the last word heard, and since when nobody knows.
  return reach.last
    ? `${said} ${t("xray.focus.route.reach_last", values)}`
    : said;
});

/**
 * What a box says of the signal between it and the device, like an
 * Overkiz box. The box measures it, and does not say who hears whom: the
 * sentence holds either way round.
 */
const betweenSentence = computed(() => {
  const between = props.route.between;
  if (!between) {
    return undefined;
  }
  const strength = between.strength ?? "unknown";
  return t(`xray.focus.route.between.${strength}`, {
    by: between.by,
    device: props.device,
  });
});

const unknownSentence = computed(() =>
  props.route.integration
    ? t("xray.focus.route.unknown", {
        integration: props.route.integration,
        device: props.device,
      })
    : t("xray.focus.route.unknown_no_name", { device: props.device }),
);

/** What the line under a node says: where it is. */
const sub = (node: RouteNode) =>
  node.stop ? props.names.area(node.stop.area) : undefined;

/**
 * The way last tried, said once above it: it is no way in use, and the
 * message did not get there.
 */
const triedSentence = computed(() =>
  props.route.integration
    ? t("xray.focus.route.tried", {
        integration: props.route.integration,
        device: props.device,
      })
    : t("xray.focus.route.tried_no_name", { device: props.device }),
);

/**
 * What a screen reader hears of a node: its name and its room, the way a
 * sighted reader sees them on the tile, then every mark.
 */
const label = (stop: FocusStop) => {
  const { label: words } = stopWords(stop, props.when, t);
  const name = t("xray.room.device.label", { device: stop.name });
  const where = t("xray.focus.route.tile", {
    device: stop.name,
    area: props.names.area(stop.area),
  });
  return words.startsWith(name)
    ? `${where}${words.slice(name.length)}`
    : `${where} ${words}`;
};

const isPicked = (node: RouteNode) =>
  node.stop !== undefined && node.stop.id === props.picked;

/*
 * A long way on a narrow screen scrolls sideways, and the stops past an
 * edge get a word, like the cards of a floor: More to the left, with how
 * many. On a phone it is a stack, nothing scrolls and nothing is said.
 */
const stops = useTemplateRef<HTMLElement>("stops");
const scrolls = ref(false);
const pastLeft = ref(0);
const pastRight = ref(0);
// The row's own room around its stops, `padding: 6px` in its style.
const ROW_PADDING = 6;

/** Where the row is, and where its stops are, as drawn now. */
const placed = () => {
  const row = stops.value;
  if (!row) {
    return undefined;
  }
  const edge = row.getBoundingClientRect();
  // A step is its stop and the link that leaves it: only the stop counts,
  // a link cut off by the edge hides nothing.
  const steps = [...row.children].map((step) =>
    (
      step.querySelector("[data-xray-route-stop]") ?? step
    ).getBoundingClientRect(),
  );

  // Half a pixel of slack: a stop that ends right at the edge is in view.
  return {
    edge,
    left: steps.filter((step) => step.left < edge.left - 0.5),
    right: steps.filter((step) => step.right > edge.right + 0.5),
  };
};

const measure = () => {
  const row = stops.value;
  scrolls.value = row !== null && row.scrollWidth > row.clientWidth;
  const now = scrolls.value ? placed() : undefined;
  pastLeft.value = now?.left.length ?? 0;
  pastRight.value = now?.right.length ?? 0;
};

/** Scrolls just far enough to show the next stop past that edge whole. */
const showNext = (side: "left" | "right") => {
  const now = placed();
  if (!now) {
    return;
  }
  const behavior = prefersLessMotion() ? "auto" : "smooth";
  if (side === "left") {
    const next = Math.max(...now.left.map((step) => step.left));
    stops.value?.scrollBy({
      left: next - now.edge.left - ROW_PADDING,
      behavior,
    });
    return;
  }
  const next = Math.min(...now.right.map((step) => step.right));
  stops.value?.scrollBy({
    left: next - now.edge.right + ROW_PADDING,
    behavior,
  });
};

// The row comes and goes with the hops: measured whenever it is there.
// Every stop is watched too, not only the row: a font that comes in late,
// or the words of a new language that arrive after it, make the stops
// wider while the row keeps its size.
let observer: ResizeObserver | undefined;
const observeStops = () => {
  const row = stops.value;
  observer?.disconnect();
  if (!row || !observer) {
    return;
  }
  observer.observe(row);
  for (const step of row.children) {
    observer.observe(step);
  }
};
watch(
  stops,
  (row, _, onCleanup) => {
    measure();
    if (!row || typeof ResizeObserver === "undefined") {
      return;
    }
    observer = new ResizeObserver(measure);
    observeStops();
    onCleanup(() => {
      observer?.disconnect();
      observer = undefined;
    });
  },
  { flush: "post" },
);
// Other hops are other stops to watch, and another measure.
watch(hops, () =>
  nextTick(() => {
    observeStops();
    measure();
  }),
);
</script>

<template>
  <section
    class="flex flex-col gap-3"
    :aria-label="t('xray.focus.route.label', { device })"
    data-xray-route
    :data-state="route.state"
  >
    <header class="flex flex-col gap-1">
      <h3 class="font-display text-lg font-bold text-(--xray-highlighted)">
        {{ t("xray.focus.route.title") }}
      </h3>
      <p
        v-if="intro"
        class="text-[13px] text-(--xray-muted)"
        data-xray-route-intro
      >
        {{ intro }}
      </p>
      <p
        v-if="hops.length > 0"
        class="text-[12px] text-(--xray-dimmed)"
        data-xray-route-age
      >
        {{ age }}
      </p>
    </header>

    <p
      v-for="source in route.problems"
      :key="source.entry_id"
      class="xray-route-note"
      data-tone="bad"
      data-xray-route-problem
    >
      <UIcon name="i-mdi-alert-circle-outline" class="size-4 shrink-0" />
      <span>{{ problemSentence(source, t) }}</span>
    </p>

    <p
      v-if="route.state === 'tried'"
      class="xray-route-note"
      data-tone="bad"
      data-xray-route-tried
    >
      <UIcon name="i-mdi-close-circle-outline" class="size-4 shrink-0" />
      <span>{{ triedSentence }}</span>
    </p>

    <p
      v-if="route.state === 'reach' && reachSentence"
      class="xray-route-note"
      :data-tone="route.reach?.status === 'one_way' ? 'warn' : undefined"
      :data-reach="route.reach?.status"
      data-xray-route-reach
    >
      <UIcon
        :name="
          route.reach?.status === 'reached'
            ? 'i-mdi-check-circle-outline'
            : 'i-mdi-information-outline'
        "
        class="size-4 shrink-0"
      />
      <span>{{ reachSentence }}</span>
    </p>

    <p
      v-if="route.state === 'between' && betweenSentence"
      class="xray-route-note"
      :data-tone="
        route.between?.strength === 'weak' || route.between?.strength === 'none'
          ? 'warn'
          : undefined
      "
      :data-strength="route.between?.strength ?? 'unknown'"
      data-xray-route-between
    >
      <UIcon name="i-mdi-information-outline" class="size-4 shrink-0" />
      <span>{{ betweenSentence }}</span>
    </p>

    <!-- How RTS works, never a problem: no tone of its own. -->
    <p
      v-if="route.state === 'listen_only'"
      class="xray-route-note"
      data-xray-route-listen-only
    >
      <UIcon name="i-mdi-information-outline" class="size-4 shrink-0" />
      <span>{{ t("xray.focus.route.listen_only", { device }) }}</span>
    </p>

    <p
      v-if="route.state === 'unknown' && route.problems.length === 0"
      class="xray-route-note"
      data-xray-route-unknown
    >
      <UIcon name="i-mdi-help-circle-outline" class="size-4 shrink-0" />
      <span>{{ unknownSentence }}</span>
    </p>

    <ol
      v-if="hops.length > 0"
      ref="stops"
      class="xray-route"
      :tabindex="scrolls ? 0 : undefined"
      :aria-label="
        scrolls ? t('xray.focus.route.stops', { device }) : undefined
      "
      data-xray-route-hops
      @scroll.passive="measure"
    >
      <li
        v-for="(node, index) in nodes"
        :key="`${index}-${node.address}`"
        class="xray-route-step"
        data-xray-route-step
      >
        <!-- The way tried ends where the try did: the note above says it. -->
        <p
          v-if="index < hops.length || route.state !== 'tried'"
          class="sr-only"
        >
          {{
            index < hops.length
              ? `${hopSentence(hops[index]!, t)} ${routeRoleSentence(hops, index, picked, t)}`.trim()
              : route.state === "home"
                ? t("xray.focus.route.home", { device: node.name })
                : t("xray.focus.route.not_home", { device: node.name })
          }}
        </p>

        <XrayFocusTile
          v-if="node.stop"
          :stop="node.stop"
          :sub="sub(node)"
          :label="label(node.stop)"
          :to="isPicked(node) ? undefined : toFocus(node.stop.id)"
          :picked="isPicked(node)"
          :icon="routeNodeIcon(hops, index, picked)"
          data-xray-route-stop
        />
        <div
          v-else
          class="xray-node xray-focus-node"
          data-no-device
          data-xray-route-stop
          :data-xray-route-address="node.address"
          :data-named="routerNamed(hops, index) || undefined"
        >
          <span class="xray-node-box" aria-hidden="true">
            <UIcon :name="routeNodeIcon(hops, index, picked)" class="size-6" />
          </span>
          <span class="xray-node-name" aria-hidden="true">{{ node.name }}</span>
          <span class="sr-only">
            {{ t("xray.focus.route.no_device", { address: node.address }) }}
          </span>
        </div>

        <span
          v-if="index < hops.length"
          class="xray-route-link"
          :data-strength="hops[index]!.strength ?? 'unknown'"
          :data-probably="hops[index]!.probably || undefined"
          :data-tried="hops[index]!.tried || undefined"
          aria-hidden="true"
        >
          <span class="xray-route-pill">
            <!-- A cross only where a message did not get there. -->
            <UIcon
              v-if="hops[index]!.strength === 'none' && hops[index]!.tried"
              name="i-mdi-close"
              class="size-3.5"
            />
            <UIcon
              v-else-if="
                hops[index]!.strength === null &&
                hops[index]!.protocol !== 'wired'
              "
              name="i-mdi-help"
              class="size-3.5"
            />
            <span>
              <template v-if="hops[index]!.tried">
                {{
                  t("xray.focus.route.tried_pill", {
                    strength: strengthWord(hops[index]!.strength, t, true),
                  })
                }}
              </template>
              <template v-else>
                <template v-if="hops[index]!.probably">
                  {{ t("xray.focus.route.probably") }} ·
                </template>
                {{
                  strengthWord(
                    hops[index]!.strength,
                    t,
                    false,
                    hops[index]!.protocol,
                  )
                }}
              </template>
            </span>
          </span>
        </span>
      </li>

      <!-- The end of the way, drawn: the hop before it says it in words. -->
      <li
        v-if="route.state === 'home'"
        class="xray-route-step"
        aria-hidden="true"
        data-xray-route-home
      >
        <span class="xray-route-link" data-strength="home" />
        <div class="xray-walk-home" data-xray-route-stop>
          <span class="xray-walk-home-mark">
            <UIcon name="i-mdi-home-assistant" class="size-5" />
          </span>
          <span>{{ t("xray.focus.walk.home_short") }}</span>
        </div>
      </li>
      <li
        v-else-if="route.state === 'short'"
        class="xray-route-step"
        aria-hidden="true"
        data-xray-route-short
      >
        <span class="xray-route-link" data-strength="gap" />
        <p class="xray-route-note max-w-60" data-xray-route-stop>
          <UIcon name="i-mdi-help-circle-outline" class="size-4 shrink-0" />
          <span>
            {{ t("xray.focus.route.not_home", { device: last?.name ?? "" }) }}
          </span>
        </p>
      </li>
    </ol>

    <!-- Under the row, so they cover no stop: which end has more, and how much. -->
    <div v-if="pastLeft > 0 || pastRight > 0" class="mt-2 flex items-center">
      <UButton
        v-if="pastLeft > 0"
        class="xray-float"
        icon="i-mdi-chevron-left"
        color="neutral"
        variant="ghost"
        data-xray-route-more-left
        @click="showNext('left')"
      >
        {{ t("xray.room.more_left", { count: pastLeft }) }}
      </UButton>
      <UButton
        v-if="pastRight > 0"
        class="xray-float ms-auto"
        icon="i-mdi-chevron-right"
        color="neutral"
        variant="ghost"
        data-xray-route-more-right
        @click="showNext('right')"
      >
        {{ t("xray.room.more_right", { count: pastRight }) }}
      </UButton>
    </div>
  </section>
</template>
