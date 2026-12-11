<script setup lang="ts">
/**
 * The switch of whether a floor is outside, like a garden or a yard, for
 * an administrator: the floor's own facts, as `XrayRoomOutside` is a
 * room's. Every area on it is outside then too.
 *
 * Beside the picture of a floor, and on a floor with no areas yet: a yard
 * is often empty, and is still outside.
 */
import { computed, onScopeDispose, ref, watch } from "vue";
import { useHass } from "../../hass";
import { markPlaceOnceLoaded } from "../../composables/places";
import { useStrings } from "../../composables/strings";
import type { DrawnFloor } from "../../xray";

const props = defineProps<{ floor: DrawnFloor }>();
const t = useStrings();
const hass = useHass();
const toast = useToast();

const isAdmin = computed(() => hass.value.user?.is_admin === true);

// What Spook answered, until the overview says it: Spook ticks a moment
// later.
const saved = ref<boolean>();
const saving = ref(false);
watch(
  () => props.floor.outside,
  () => (saved.value = undefined),
);
const outside = computed(() => saved.value ?? props.floor.outside);

// The page went: a mark asked too early is not asked again.
let gone = false;
onScopeDispose(() => (gone = true));

const markOutside = async (wanted: boolean) => {
  const floorId = props.floor.id;
  saving.value = true;
  try {
    const answer = await markPlaceOnceLoaded(
      hass,
      "floor",
      floorId,
      wanted,
      () => gone,
    );
    if (answer) {
      saved.value =
        answer.floors.find((floor) => floor.id === floorId)?.outside ?? wanted;
    }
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
  <section v-if="isAdmin" data-xray-floor-outside>
    <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
      {{ t("xray.floor.side.outside.title") }}
    </h3>
    <div class="flex items-start gap-3 py-2">
      <div class="min-w-0 flex-1 text-[13px] leading-snug">
        <label
          for="spook-xray-floor-outside"
          class="block font-semibold text-highlighted"
        >
          {{ t("xray.floor.side.outside.name") }}
        </label>
        <span
          id="spook-xray-floor-outside-why"
          class="text-muted"
          data-xray-floor-outside-why
        >
          {{ t("xray.floor.side.outside.description") }}
        </span>
      </div>
      <USwitch
        id="spook-xray-floor-outside"
        :model-value="outside"
        :loading="saving"
        loading-icon="i-mdi-loading"
        :disabled="saving"
        aria-describedby="spook-xray-floor-outside-why"
        class="mt-0.5"
        @update:model-value="markOutside"
      />
    </div>
  </section>
</template>
