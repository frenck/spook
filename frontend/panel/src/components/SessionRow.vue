<script setup lang="ts">
/**
 * One session or long-lived access token: what signed in, when, when it was
 * last used and from where, and the button that removes it. The session
 * this panel runs on has no button: signing out ends that one.
 */
import type { SpookSession } from "@spook/shared/websocket/sessions-list";
import { timeAgo } from "@spook/shared/time";
import { computed } from "vue";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import { ANDROID_CLIENT_ID, clientOf, IOS_CLIENT_ID } from "../sessions";

const props = defineProps<{ session: SpookSession; busy: boolean }>();
const emit = defineEmits<{ remove: [] }>();

const hass = useHass();
const t = useStrings();
const now = useNow();

const isToken = computed(
  () => props.session.type === "long_lived_access_token",
);

// The apps by their own logo, like the profile page. A token is a key.
const icon = computed(() => {
  if (isToken.value) {
    return "i-mdi-key-variant";
  }
  if (props.session.client_id === IOS_CLIENT_ID) {
    return "i-mdi-apple";
  }
  if (props.session.client_id === ANDROID_CLIENT_ID) {
    return "i-mdi-android";
  }
  return "i-mdi-web";
});

const ago = (date: string) => timeAgo(date, hass.value.language, now.value);

const created = computed(() =>
  t(isToken.value ? "sessions_page.created" : "sessions_page.signed_in", {
    time: ago(props.session.created_at),
  }),
);

// No use on record says nothing about whether it is in use: Home Assistant
// records it for a long-lived access token since 2026.12 only.
const lastUsed = computed(() => {
  const { last_used_at: at, last_used_ip: address } = props.session;
  if (!at) {
    return t("sessions_page.no_use");
  }
  return address
    ? t("sessions_page.last_used", { time: ago(at), address })
    : t("sessions_page.last_used_somewhere", { time: ago(at) });
});
</script>

<template>
  <div
    class="flex gap-3.5 border-b border-muted px-4 py-3.5 last:border-b-0 sm:px-5"
    :data-session="session.id"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
    >
      <UIcon :name="icon" class="size-4.5" data-icon />
    </span>

    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          class="text-sm font-medium break-all text-highlighted"
          data-client
        >
          {{ clientOf(session, t) }}
        </span>
        <UBadge
          v-if="isToken"
          color="neutral"
          variant="outline"
          size="sm"
          data-token
        >
          {{ t("sessions_page.long_lived") }}
        </UBadge>
        <UBadge
          v-if="session.is_current"
          color="primary"
          variant="soft"
          size="sm"
          data-current
        >
          {{ t("sessions_page.current") }}
        </UBadge>
      </div>
      <p class="text-[13px]/snug text-muted" data-last-used>
        {{ lastUsed }}
      </p>
      <p class="text-[13px]/snug text-dimmed" data-created>
        {{ created }}
      </p>
    </div>

    <div v-if="!session.is_current" class="flex shrink-0 items-start">
      <UButton
        size="xs"
        variant="soft"
        color="error"
        icon="i-mdi-logout"
        :loading="busy"
        loading-icon="i-mdi-loading"
        :disabled="busy"
        data-remove
        @click="emit('remove')"
      >
        {{ t("sessions_page.remove") }}
      </UButton>
    </div>
  </div>
</template>
