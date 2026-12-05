<script setup lang="ts">
/**
 * Signed in: every user, and where they are signed in. Their sessions in a
 * browser or an app, and their long-lived access tokens, with when and
 * from where each was last used. Each user sees their own on their
 * profile. An administrator sees everybody's here, and removes one after
 * saying yes.
 */
import type {
  SpookSession,
  SpookSessionUser,
} from "@spook/shared/websocket/sessions-list";
import { computed, ref } from "vue";
import PanelCard from "../components/PanelCard.vue";
import SessionRow from "../components/SessionRow.vue";
import { sessionRefusalOf, useSpookSessions } from "../composables/sessions";
import { useStrings } from "../composables/strings";
import { clientOf, rolesOf } from "../sessions";

const t = useStrings();
const toast = useToast();
const { loaded, problem, sessions, busy, remove } = useSpookSessions();

const nameOf = (user: SpookSessionUser) =>
  user.name || t("sessions_page.unnamed_user");

// Who owns the house, who runs it, and the rest.
const userIconOf = (user: SpookSessionUser) => {
  if (user.is_owner) {
    return "i-mdi-account-star-outline";
  }
  if (user.is_admin) {
    return "i-mdi-shield-account-outline";
  }
  return "i-mdi-account-outline";
};

// The one asked about, while the question is open.
const asking = ref<{ user: SpookSessionUser; session: SpookSession }>();
const confirmOpen = computed({
  get: () => asking.value !== undefined,
  set: (open: boolean) => {
    if (!open) {
      asking.value = undefined;
    }
  },
});

// A session signs somebody out, a token stops whatever uses it: each says
// so in its own words. Nothing while no question is open, or the strings
// would be asked for without the names they need.
const confirmation = computed(() => {
  const asked = asking.value;
  if (!asked) {
    return { title: "", text: "" };
  }

  const kind =
    asked.session.type === "long_lived_access_token" ? "token" : "session";
  const values = {
    user: nameOf(asked.user),
    client: clientOf(asked.session, t),
  };
  return {
    title: t(`sessions_page.confirm.${kind}_title`, values),
    text: t(`sessions_page.confirm.${kind}_text`, values),
  };
});

const confirm = async () => {
  const asked = asking.value;
  asking.value = undefined;
  if (!asked) {
    return;
  }

  try {
    await remove(asked.session.id);
  } catch (error) {
    const refusal = sessionRefusalOf(error);
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("sessions_page.refused"),
      description: refusal
        ? t(`sessions_page.refusals.${refusal}`)
        : (error as { message?: string } | undefined)?.message,
    });
  }
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`sessions_page.problems.${problem}`)"
      data-problem
    />

    <template v-if="loaded && !problem && sessions">
      <PanelCard
        :title="t('sessions_page.title')"
        icon="i-mdi-account-key-outline"
      >
        <div class="flex flex-col gap-2 px-4 py-3.5 text-sm text-muted sm:px-5">
          <p data-intro>{{ t("sessions_page.intro") }}</p>
          <p data-no-use-note>{{ t("sessions_page.no_use_note") }}</p>
        </div>
      </PanelCard>

      <PanelCard
        v-for="user in sessions.users"
        :key="user.id"
        :title="nameOf(user)"
        :icon="userIconOf(user)"
        :data-user="user.id"
      >
        <template #aside>
          <div class="flex flex-wrap justify-end gap-1">
            <UBadge
              v-for="role in rolesOf(user)"
              :key="role"
              :color="role === 'inactive' ? 'warning' : 'neutral'"
              variant="outline"
              size="sm"
              :data-role="role"
            >
              {{ t(`sessions_page.roles.${role}`) }}
            </UBadge>
          </div>
        </template>

        <SessionRow
          v-for="session in user.tokens"
          :key="session.id"
          :session="session"
          :busy="busy.has(session.id)"
          @remove="asking = { user, session }"
        />

        <p
          v-if="user.tokens.length === 0"
          class="px-4 py-3.5 text-[13px] text-muted sm:px-5"
          data-nowhere
        >
          {{ t("sessions_page.nowhere") }}
        </p>
      </PanelCard>
    </template>

    <UModal
      v-model:open="confirmOpen"
      :title="confirmation.title"
      :description="confirmation.text"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            data-cancel
            @click="confirmOpen = false"
          >
            {{ t("sessions_page.confirm.cancel") }}
          </UButton>
          <UButton color="error" data-go @click="confirm">
            {{ t("sessions_page.confirm.remove") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
