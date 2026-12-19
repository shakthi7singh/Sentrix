// HTTP + WebSocket server: Twilio calls /twiml, then streams the conversation over /ws
// using ConversationRelay (Twilio does speech-to-text, text-to-speech and barge-in).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyWs from "@fastify/websocket";
import fastifyFormBody from "@fastify/formbody";
import twilio from "twilio";
import { config } from "./config.js";
import { CallSession } from "./session.js";
import { gatherCallSignals } from "./callSignals.js";
import { greeting, handleInterrupt, handlePrompt } from "./agent.js";
import { maybeEscalate } from "./tools.js";
import { bus, publish, recentEvents } from "./events.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const callSignals = new Map(); // CallSid -> Promise<{signals, facts}>
const sessions = new Map();

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function hostOf(req) {
  return config.publicHost || req.headers["x-forwarded-host"] || req.headers.host;
}

function twilioSignatureOk(req, url, params) {
  if (!config.validateSignature) return true;
  if (!config.twilioAuthToken) {
    console.warn("[security] TWILIO_AUTH_TOKEN not set; cannot validate Twilio signatures");
    return false;
  }
  const sig = req.headers["x-twilio-signature"];
  return Boolean(sig) && twilio.validateRequest(config.twilioAuthToken, sig, url, params || {});
}

function dashboardAllowed(req) {
  const given = req.query?.token || req.headers["x-dashboard-token"];
  return !config.dashboardToken || given === config.dashboardToken;
}

function simTransport() {
  const t = {
    buffer: "",
    sendText(token) {
      t.buffer += token;
    },
    end() {},
  };
  return t;
}

export function buildServer() {
  const app = Fastify({ logger: false });
  app.register(fastifyFormBody);
  app.register(fastifyWs);

  app.get("/health", async () => ({ ok: true }));

  // 1. Twilio asks what to do with an incoming call.
  app.all("/twiml", async (req, reply) => {
    const host = hostOf(req);
    const params = req.method === "POST" ? req.body || {} : req.query || {};
    if (!twilioSignatureOk(req, `https://${host}${req.url}`, req.method === "POST" ? params : {})) {
      return reply.code(403).send("Invalid Twilio signature");
    }
    if (params.CallSid) callSignals.set(params.CallSid, gatherCallSignals(params));

    const voiceAttrs = [
      config.ttsProvider && `ttsProvider="${xml(config.ttsProvider)}"`,
      config.ttsVoice && `voice="${xml(config.ttsVoice)}"`,
    ].filter(Boolean).join(" ");

    reply.type("text/xml").send(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="https://${xml(host)}/handoff"><ConversationRelay url="wss://${xml(host)}/ws" welcomeGreeting="${xml(greeting())}" interruptible="any" ${voiceAttrs} /></Connect></Response>`,
    );
  });

  // 3. When the AI ends the session (handoff), Twilio comes back here.
  app.all("/handoff", async (req, reply) => {
    const host = hostOf(req);
    const params = req.method === "POST" ? req.body || {} : req.query || {};
    if (!twilioSignatureOk(req, `https://${host}${req.url}`, req.method === "POST" ? params : {})) {
      return reply.code(403).send("Invalid Twilio signature");
    }
    let twiml = "<Hangup/>";
    if (params.HandoffData) {
      twiml = config.humanAgentNumber
        ? `<Say>Connecting you now.</Say><Dial>${xml(config.humanAgentNumber)}</Dial>`
        : `<Say>All of our colleagues are busy right now. Your ticket has been logged and someone will contact you on your registered number. Goodbye.</Say><Hangup/>`;
    }
    reply.type("text/xml").send(`<?xml version="1.0" encoding="UTF-8"?><Response>${twiml}</Response>`);
  });

  // 2. The live conversation.
  app.register(async (scoped) => {
    scoped.get("/ws", { websocket: true }, (ws, req) => {
      if (!twilioSignatureOk(req, `wss://${hostOf(req)}/ws`, {})) {
        ws.close(1008, "Invalid signature");
        return;
      }
      let session = null;

      ws.on("message", async (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        switch (msg.type) {
          case "setup": {
            session = new CallSession({
              callSid: msg.callSid,
              from: msg.from,
              transport: {
                sendText: (token, last) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "text", token, last })),
                end: (handoffData) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "end", handoffData })),
              },
            });
            sessions.set(msg.callSid, session);
            const pending = callSignals.get(msg.callSid);
            callSignals.delete(msg.callSid);
            // Apply caller-ID / Lookup signals in the background; the first reply waits for them.
            session.queue = session.queue.then(async () => {
              const { signals } = pending ? await pending : await gatherCallSignals({ From: msg.from });
              for (const s of signals) session.addSignal(s.code, s.evidence);
              await maybeEscalate(session);
            });
            break;
          }
          case "prompt":
            if (session) handlePrompt(session, msg.voicePrompt);
            break;
          case "interrupt":
            if (session) handleInterrupt(session, msg.utteranceUntilInterrupt);
            break;
          case "error":
            console.error("[conversationrelay error]", msg.description);
            break;
          default:
            break;
        }
      });

      ws.on("close", () => {
        if (!session) return;
        if (session.abort) session.abort.abort();
        session.end();
        sessions.delete(session.callSid);
      });
    });

    // Live dashboard (Server-Sent Events).
    scoped.get("/events", (req, reply) => {
      if (!dashboardAllowed(req)) return reply.code(401).send("Unauthorized");
      reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const send = (evt) => reply.raw.write(`data: ${JSON.stringify(evt)}\n\n`);
      recentEvents().forEach(send);
      bus.on("event", send);
      const ping = setInterval(() => reply.raw.write(": ping\n\n"), 20000);
      req.raw.on("close", () => {
        bus.off("event", send);
        clearInterval(ping);
      });
    });
  });

  // Typed test calls from the dashboard (same agent and policy, no phone needed).
  app.post("/api/sim/start", async (req, reply) => {
    if (!dashboardAllowed(req)) return reply.code(401).send("Unauthorized");
    const from = String(req.body?.from || "+14155550199").slice(0, 20);
    const attest = ["A", "B", "C"].includes(req.body?.attest) ? req.body.attest : "A";
    const callSid = "SIM" + Date.now().toString(36);
    const session = new CallSession({ callSid, from, transport: simTransport() });
    sessions.set(callSid, session);
    const { signals } = await gatherCallSignals({ From: from, StirVerstat: `TN-Validation-Passed-${attest}` });
    for (const sig of signals) session.addSignal(sig.code, sig.evidence);
    await maybeEscalate(session);
    session.log("agent", greeting());
    return { callSid, greeting: greeting() };
  });

  app.post("/api/sim/say", async (req, reply) => {
    if (!dashboardAllowed(req)) return reply.code(401).send("Unauthorized");
    const session = sessions.get(String(req.body?.callSid || ""));
    if (!session || !session.callSid.startsWith("SIM")) return reply.code(404).send({ error: "No such test call" });
    const text = String(req.body?.text || "").slice(0, 500);
    if (!text.trim()) return { reply: "" };
    session.transport.buffer = "";
    await handlePrompt(session, text);
    return { reply: session.transport.buffer.replace(/\s+/g, " ").trim(), handoff: Boolean(session.pendingHandoff), risk: session.risk.snapshot() };
  });

  app.post("/api/sim/end", async (req, reply) => {
    if (!dashboardAllowed(req)) return reply.code(401).send("Unauthorized");
    const session = sessions.get(String(req.body?.callSid || ""));
    if (session?.callSid.startsWith("SIM")) {
      session.end();
      sessions.delete(session.callSid);
    }
    return { ok: true };
  });

  app.get("/", async (req, reply) => reply.redirect("/dashboard"));
  app.get("/dashboard", async (req, reply) => {
    if (!dashboardAllowed(req)) return reply.code(401).send("Unauthorized");
    reply.type("text/html").send(fs.readFileSync(path.join(publicDir, "dashboard.html"), "utf8").replaceAll("{{BRAND}}", xml(config.brandName)));
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = buildServer();
  app.listen({ port: config.port, host: "0.0.0.0" }).then(() => {
    console.log(`${config.brandName} listening on port ${config.port}`);
    if (config.publicHost) {
      console.log(`  Twilio voice webhook: https://${config.publicHost}/twiml`);
      console.log(`  Live dashboard:       https://${config.publicHost}/dashboard`);
    } else {
      console.log("  Set PUBLIC_HOST in .env to your ngrok or cloud host name.");
    }
    publish("server_started", { brand: config.brandName });
  });
}
