import { LANGUAGE } from "./home-assistant";
import { setUpXray } from "./xray-home";

export default async function globalSetup(): Promise<void> {
  await setUpXray(LANGUAGE);
}
