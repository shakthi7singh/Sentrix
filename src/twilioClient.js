import twilio from "twilio";
import { config, hasTwilio } from "./config.js";

let client = null;
export function getTwilio() {
  if (!hasTwilio()) return null;
  if (!client) client = twilio(config.twilioAccountSid, config.twilioAuthToken);
  return client;
}
