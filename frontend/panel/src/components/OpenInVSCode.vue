<script setup lang="ts">
/**
 * Asks where to open something in VS Code: the app, its Insiders edition,
 * or a window of VS Code for the Web. Opening the dialog asks Spook for a
 * ticket; the choice in it is the select that launches the other app. See
 * `@spook/shared/vscode`.
 */
import {
  askForVSCode,
  isExpired,
  openVSCodeForTheWeb,
  VSCODE_APPS,
  vscodeAddress,
  type VSCodeApp,
  type VSCodeHandoff,
} from "@spook/shared/vscode";
import type { SpookSavedDocument } from "@spook/shared/websocket/editor-saved-documents";
import { sendSpookHandoff } from "@spook/shared/websocket/editor-web-send";
import { ref, shallowRef, watch } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";

const props = defineProps<{
  document?: SpookSavedDocument;
  /** The issue to land on, for one finding. */
  issueId?: string;
}>();
const open = defineModel<boolean>("open", { required: true });

const hass = useHass();
const t = useStrings();

const handoff = shallowRef<VSCodeHandoff>();
// How it ended, once there is nothing left to choose.
const outcome = ref<"sent" | "error">();

// Counts up for every opening, so an answer for one that was closed again
// changes nothing in the next.
let opening = 0;
watch(
  open,
  async (isOpen) => {
    const current = ++opening;
    handoff.value = undefined;
    outcome.value = undefined;
    if (!isOpen || !props.document) {
      return;
    }

    try {
      const answer = await askForVSCode(
        hass.value,
        props.document,
        props.issueId,
      );
      if (current === opening) {
        handoff.value = answer;
      }
    } catch {
      if (current === opening) {
        outcome.value = "error";
      }
    }
  },
  { immediate: true },
);

/** Takes the ticket, once. Nothing when it is too late to use it. */
const takeTicket = (): VSCodeHandoff | undefined => {
  const ticket = handoff.value;
  handoff.value = undefined;
  if (!ticket || isExpired(ticket)) {
    outcome.value = "error";
    return undefined;
  }
  return ticket;
};

const openIn = (app: VSCodeApp) => {
  const ticket = takeTicket();
  if (!ticket) {
    return;
  }

  open.value = false;
  // From the main window, like the button in the YAML editor does it. The
  // panel itself runs in an iframe.
  window.parent.location.assign(vscodeAddress(app, ticket));
};

const connectTheWeb = () => {
  open.value = false;
  openVSCodeForTheWeb();
};

const sendTo = async (session: string) => {
  const ticket = takeTicket();
  if (!ticket) {
    return;
  }

  const current = opening;
  let how: "sent" | "error";
  try {
    await sendSpookHandoff(hass.value, session, ticket.ticket);
    how = "sent";
  } catch {
    how = "error";
  }
  if (current === opening) {
    outcome.value = how;
  }
};
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('code_editor.vscode.label')"
    :description="t('code_editor.vscode.saved')"
  >
    <template #body>
      <div class="flex flex-col gap-3" data-open-in-vscode>
        <p
          role="status"
          class="text-sm"
          :class="{ 'sr-only': !outcome }"
          data-outcome
        >
          {{ outcome ? t(`code_editor.vscode.${outcome}`) : "" }}
        </p>

        <template v-if="!outcome">
          <UButton
            v-for="app in VSCODE_APPS"
            :key="app"
            block
            :color="app === 'vscode' ? 'primary' : 'neutral'"
            :variant="app === 'vscode' ? 'solid' : 'soft'"
            icon="i-mdi-microsoft-visual-studio-code"
            :disabled="!handoff"
            :data-app="app"
            @click="openIn(app)"
          >
            {{
              t(
                app === "vscode"
                  ? "code_editor.vscode.label"
                  : "code_editor.vscode.insiders",
              )
            }}
          </UButton>

          <template v-if="handoff">
            <UButton
              v-for="session in handoff.windows"
              :key="session"
              block
              color="neutral"
              variant="soft"
              icon="i-mdi-web"
              :data-window="session"
              @click="sendTo(session)"
            >
              {{ t("code_editor.vscode.web") }} ({{ session }})
            </UButton>
            <template v-if="handoff.windows.length === 0">
              <p class="mt-1 text-[13px] text-muted">
                {{ t("code_editor.vscode.web_hint") }}
              </p>
              <UButton
                block
                color="neutral"
                variant="soft"
                icon="i-mdi-web"
                data-web
                @click="connectTheWeb"
              >
                {{ t("code_editor.vscode.web") }}
              </UButton>
            </template>
          </template>
        </template>
      </div>
    </template>
  </UModal>
</template>
