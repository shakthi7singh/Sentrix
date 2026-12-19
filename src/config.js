import dotenv from "dotenv";
dotenv.config({ quiet: true });

const env = process.env;

export const config = {
  // Product name used in greetings, SMS and the dashboard.
  brandName: env.BRAND_NAME || "Sentrix",
  port: Number(env.PORT || 8080),
  publicHost: (env.PUBLIC_HOST || "").replace(/^https?:\/\//, "").replace(/\/$/, ""),
  claudeModel: env.CLAUDE_MODEL || "claude-opus-5-5",
  claudeEffort: env.CLAUDE_EFFORT || "low",
  twilioAccountSid: env.TWILIO_ACCOUNT_SID || "",
  twilioAuthToken: env.TWILIO_AUTH_TOKEN || "",
  twilioPhoneNumber: env.TWILIO_PHONE_NUMBER || "",
  lookupEnabled: env.LOOKUP_ENABLED === "true",
  humanAgentNumber: env.HUMAN_AGENT_NUMBER || "",
  ttsProvider: env.TTS_PROVIDER || "",
  ttsVoice: env.TTS_VOICE || "",
  dashboardToken: env.DASHBOARD_TOKEN || "",
  validateSignature: env.VALIDATE_TWILIO_SIGNATURE !== "false",
};

export const hasTwilio = () => Boolean(config.twilioAccountSid && config.twilioAuthToken);
