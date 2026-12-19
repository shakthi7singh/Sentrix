import dotenv from "dotenv";
dotenv.config({ quiet: true });

const env = process.env;

export const config = {
  // Product name used in greetings, SMS and the dashboard.
  brandName: env.BRAND_NAME || "Sentrix",
  port: Number(env.PORT || 8080),
  // Render sets RENDER_EXTERNAL_HOSTNAME automatically.
  publicHost: (env.PUBLIC_HOST || env.RENDER_EXTERNAL_HOSTNAME || "").replace(/^https?:\/\//, "").replace(/\/$/, ""),
  // Which AI model runs the agent: "gemini" (free tier) or "claude".
  llmProvider: env.LLM_PROVIDER || (env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY ? "gemini" : "claude"),
  geminiApiKey: env.GEMINI_API_KEY || "",
  geminiModel: env.GEMINI_MODEL || "gemini-flash-latest",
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
