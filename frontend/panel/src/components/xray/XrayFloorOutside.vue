<script setup lang="ts">
/**
 * The switch of whether a floor is outside, like a garden or a yard, for
 * an administrator: the floor's own facts, as `XrayRoomOutside` is a
 * room's. Every area on it is outside then too. The mark is the floor
 * page's: see `floor-outside.ts`.
 *
 * Beside the picture of a floor, and on a floor with no areas yet: a yard
 * is often empty, and is still outside.
 */
import { computed } from "vue";
import { useHass } from "../../hass";
import { useFloorOutside } from "../../composables/floor-outside";
import { useStrings } from "../../composables/strings";

const t = useStrings();
const hass = useHass();
const toast = useToast();
const { outside, saving, markOutside: mark } = useFloorOutside();

const isAdmin = computed(() => hass.value.user?.is_admin === true);

const markOutside = async (wanted: boolean) => {
  try {
    await mark(wanted);
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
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
