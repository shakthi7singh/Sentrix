// Sends SMS through Twilio. Without Twilio credentials it only logs, so the
// project can be tried in text mode.
import { config } from "./config.js";
import { getTwilio } from "./twilioClient.js";
import { publish } from "./events.js";

export async function sendSms(to, body, { callSid } = {}) {
  publish("sms", { callSid, to: maskPhone(to), body });
  const client = getTwilio();
  if (!client || !config.twilioPhoneNumber || !to || to.startsWith("+1555")) {
    console.log(`[sms simulated] to ${maskPhone(to)}: ${body}`);
    return { simulated: true };
  }
  try {
    const msg = await client.messages.create({ to, from: config.twilioPhoneNumber, body });
    return { sid: msg.sid };
  } catch (err) {
    console.error("[sms failed]", err.message);
    return { error: err.message };
  }
}

export function maskPhone(phone) {
  if (!phone) return "unknown";
  return phone.replace(/.(?=.{2})/g, (c, i) => (i < 2 ? c : "•"));
}
