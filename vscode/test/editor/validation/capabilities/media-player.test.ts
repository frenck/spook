import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../../src/editor/home/home-data.ts";
import { checkCapabilities } from "../../../../src/editor/validation/capabilities/check.ts";

// MediaPlayerEntityFeature: PAUSE 1, SEEK 2, VOLUME_SET 4, VOLUME_MUTE 8,
// TURN_ON 128, TURN_OFF 256, PLAY_MEDIA 512, SELECT_SOURCE 2048.
const text = `alias: Quiet at the door
triggers:
  - trigger: state
    entity_id: binary_sensor.doorbell
    to: "on"
actions:
  - action: media_player.media_pause
    target:
      entity_id: media_player.living_room
  - action: media_player.volume_set
    target:
      entity_id: media_player.spotify
    data:
      volume_level: 0.2
`;
const target = (flag: number) => ({
  target: {
    entity: [{ domain: ["media_player"], supported_features: [flag] }],
  },
  fields: {},
});

async function messages(cast: [string, number], spotify: [string, number]) {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_services")
          return {
            media_player: { media_pause: target(1), volume_set: target(4) },
          } as T;
        if (type === "get_states")
          return [
            {
              entity_id: "media_player.living_room",
              state: cast[0],
              attributes: { supported_features: cast[1] },
            },
            {
              entity_id: "media_player.spotify",
              state: spotify[0],
              attributes: { supported_features: spotify[1] },
            },
          ] as T;
        return {
          entities: [
            { id: "media_player.living_room" },
            { id: "media_player.spotify" },
          ],
          devices: [],
          areas: [],
          floors: [],
          labels: [],
        } as T;
      },
    },
    ["target.registry"],
  );
  const issues = await checkCapabilities(
    [{ kind: "automation", text, start: 0, end: text.length }] as never,
    data,
    () => false,
  );
  return issues.map((issue) => issue.code + ": " + issue.message);
}

test("while both are playing there is nothing to report", async () => {
  assert.deepEqual(
    await messages(
      ["playing", 1 | 4 | 8 | 128 | 256 | 512],
      ["playing", 1 | 4 | 512 | 2048],
    ),
    [],
  );
});
// cast/media_player.py and spotify/media_player.py: supported_features
// leaves playback flags out while nothing is playing.
test("the same automation is still valid while nothing is playing", async () => {
  assert.deepEqual(
    await messages(["off", 4 | 8 | 128 | 256 | 512], ["idle", 2048]),
    [],
  );
});
