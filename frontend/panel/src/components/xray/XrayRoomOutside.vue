<script setup lang="ts">
/**
 * The switch of whether a room is outside, like a garden or a porch, for
 * an administrator. The mark is the room page's: see `room-outside.ts`.
 *
 * Beside the picture of a room, and in a room with nothing to draw: a
 * garden or a shed is often empty, and is still outside.
 */
import { computed } from "vue";
import { useHass } from "../../hass";
import { useRoomOutside } from "../../composables/room-outside";
import { useStrings } from "../../composables/strings";

const t = useStrings();
const hass = useHass();
const toast = useToast();
const { outside, byFloor, saving, markOutside: mark } = useRoomOutside();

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
