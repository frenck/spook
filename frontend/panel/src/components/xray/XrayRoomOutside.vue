<script setup lang="ts">
/**
 * Whether a room is outside, like a garden or a porch, for an
 * administrator: read from the overview the page has, written with
 * `spook/places/update`. Spook ticks then, and the overview says it.
 *
 * Beside the picture of a room, and in a room with nothing to draw: a
 * garden or a shed is often empty, and is still outside.
 */
import type { XrayArea as XrayOverviewArea } from "@spook/shared/websocket/xray-overview";
import { computed, onScopeDispose, ref, watch } from "vue";
import { useHass } from "../../hass";
import { markPlaceOnceLoaded } from "../../composables/places";
import { useStrings } from "../../composables/strings";

const props = defineProps<{
  /** The room in the overview, for whether it is outside. */
  place: XrayOverviewArea;
}>();
const t = useStrings();
const hass = useHass();
const toast = useToast();

const isAdmin = computed(() => hass.value.user?.is_admin === true);
// What Spook answered, until the overview says it: Spook ticks a moment
// later. Its answer, not the wish: taking back an area on a floor that is
// outside leaves it outside, by its floor.
const saved = ref<Pick<XrayOverviewArea, "outside" | "outside_from">>();
const saving = ref(false);
// The room went: a mark asked too early is not asked again.
let gone = false;
onScopeDispose(() => (gone = true));
watch(
  () => [props.place.outside, props.place.outside_from],
  () => (saved.value = undefined),
);
const outside = computed(() => saved.value?.outside ?? props.place.outside);
const byFloor = computed(
  () => (saved.value ?? props.place).outside_from === "floor",
);

const markOutside = async (wanted: boolean) => {
  const place = props.place;
  saving.value = true;
  try {
    const answer = await markPlaceOnceLoaded(
      hass,
      "area",
      place.id,
      wanted,
      () => gone,
    );
    // The room went, or another one is open now: its switch says nothing
    // of this one.
    if (!answer || props.place.id !== place.id) {
      return;
    }

    const area = answer.areas.find((one) => one.id === place.id);
    saved.value = area
      ? { outside: area.outside, outside_from: area.outside_from }
      : { outside: wanted, outside_from: wanted ? "area" : null };
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <section v-if="isAdmin" data-xray-outside>
    <h3 class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase">
      {{ t("xray.room.side.outside.title") }}
    </h3>
    <div class="flex items-start gap-3 py-2">
      <div class="min-w-0 flex-1 text-[13px] leading-snug">
        <label
          for="spook-xray-outside"
          class="block font-semibold text-highlighted"
        >
          {{ t("xray.room.side.outside.name") }}
        </label>
        <span
          id="spook-xray-outside-why"
          class="text-muted"
          data-xray-outside-why
        >
          {{
            byFloor
              ? t("xray.room.side.outside.by_floor")
              : t("xray.room.side.outside.description")
          }}
        </span>
      </div>
      <USwitch
        id="spook-xray-outside"
        :model-value="outside"
        :loading="saving"
        loading-icon="i-mdi-loading"
        :disabled="byFloor || saving"
        aria-describedby="spook-xray-outside-why"
        class="mt-0.5"
        @update:model-value="markOutside"
      />
    </div>
  </section>
</template>
