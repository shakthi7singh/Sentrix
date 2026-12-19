// Everything we know about one phone call.
import { RiskEngine } from "./risk.js";
import { publish } from "./events.js";

export class CallSession {
  constructor({ callSid, from, transport }) {
    this.callSid = callSid;
    this.from = from || null;
    this.transport = transport; // { sendText(token, last), end(handoffData) }
    this.risk = new RiskEngine();
    this.claimed = null; // employee record the caller claims to be
    this.identifyAttempts = 0;
    this.details = { passed: new Set(), failed: new Set() };
    this.otp = { code: null, sentCount: 0, attempts: 0, verified: false, expiresAt: 0 };
    this.trap = null; // { topic, asked }
    this.escalated = false;
    this.pendingHandoff = null;
    this.messages = []; // Claude conversation
    this.interruptNote = null; // text the caller heard before talking over the agent
    this.queue = Promise.resolve();
    this.abort = null;
    this.startedAt = Date.now();
    publish("call_started", { callSid, from: from || "unknown" });
  }

  addSignal(code, evidence) {
    const before = this.risk.band;
    const s = this.risk.add(code, evidence);
    if (s) {
      publish("risk", { callSid: this.callSid, added: s, ...this.risk.snapshot() });
      console.log(`[risk] ${this.callSid} +${s.points} ${code} (${evidence}) -> ${this.risk.score} ${this.risk.band}`);
    }
    return { signal: s, crossedToHigh: before !== "high" && this.risk.band === "high" };
  }

  get callerMatchesRegistered() {
    return Boolean(this.claimed && this.from && this.claimed.registeredPhone === this.from);
  }

  /** Has the caller proven who they are, given the current risk band? */
  get verified() {
    if (!this.claimed || this.risk.band === "high") return false;
    if (this.risk.band === "low") {
      return this.otp.verified || (this.details.passed.size >= 2 && this.callerMatchesRegistered);
    }
    return this.otp.verified && this.details.passed.size >= 1; // medium
  }

  log(role, text) {
    if (!text) return;
    publish("transcript", { callSid: this.callSid, role, text });
  }

  end() {
    publish("call_ended", { callSid: this.callSid, durationSec: Math.round((Date.now() - this.startedAt) / 1000), ...this.risk.snapshot() });
  }
}
