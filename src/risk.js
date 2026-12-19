// Risk engine: every call starts at 0 and collects signals. The score decides what
// the agent is allowed to do. Scoring lives in code so the AI can't be talked out of it.

export const SIGNALS = {
  // Call signals (before anyone speaks)
  caller_id_unverified: { points: 15, label: "Caller ID not fully verified by the carrier (STIR/SHAKEN)", phase: "call" },
  voip_or_burner_line: { points: 15, label: "Calling from a VoIP or burner-type line", phase: "call" },
  recent_sim_swap: { points: 25, label: "SIM card swapped recently", phase: "call" },
  number_not_registered: { points: 10, label: "Calling number isn't the employee's registered phone", phase: "call" },
  call_velocity: { points: 20, label: "Repeated calls about this account, or one number asking about several accounts", phase: "call" },
  unusual_hour: { points: 5, label: "Unusual hour in the employee's time zone", phase: "call" },
  // Conversation signals (reported by the AI or detected by tools)
  urgency_pressure: { points: 10, label: "Urgency pressure", phase: "conversation" },
  authority_pressure: { points: 15, label: "Name-dropping a boss or executive to apply pressure", phase: "conversation" },
  mfa_or_contact_change_request: { points: 20, label: "Asked to change MFA device, phone or email", phase: "conversation" },
  directory_mismatch: { points: 20, label: "A detail didn't match the directory", phase: "conversation", repeatable: true },
  trap_question_accepted: { points: 30, label: "Went along with a ticket that doesn't exist", phase: "conversation" },
  code_redirect_request: { points: 30, label: "Asked for the code to go somewhere other than the registered phone", phase: "conversation" },
  verification_code_failed: { points: 15, label: "Wrong verification code", phase: "conversation", repeatable: true },
  inconsistent_story: { points: 15, label: "Story changed during the call", phase: "conversation" },
  fishing_for_information: { points: 15, label: "Tried to get the agent to reveal account details", phase: "conversation" },
  unknown_identity: { points: 10, label: "Named someone who isn't in the directory", phase: "conversation" },
};

export const BANDS = [
  { name: "high", min: 60 },
  { name: "medium", min: 30 },
  { name: "low", min: 0 },
];

export class RiskEngine {
  constructor() {
    this.signals = [];
  }

  get score() {
    return this.signals.reduce((sum, s) => sum + s.points, 0);
  }

  get band() {
    return BANDS.find((b) => this.score >= b.min).name;
  }

  has(code) {
    return this.signals.some((s) => s.code === code);
  }

  /** Add a signal. Returns the stored signal, or null if unknown or already counted. */
  add(code, evidence = "") {
    const def = SIGNALS[code];
    if (!def) return null;
    if (!def.repeatable && this.has(code)) return null;
    const signal = { code, label: def.label, points: def.points, phase: def.phase, evidence: String(evidence).slice(0, 200), at: Date.now() };
    this.signals.push(signal);
    return signal;
  }

  snapshot() {
    return { score: this.score, band: this.band, signals: this.signals.map(({ code, label, points, evidence }) => ({ code, label, points, evidence })) };
  }
}

// Remembers recent calls across the whole server to spot repeated attempts.
export class VelocityTracker {
  constructor({ windowMs = 24 * 60 * 60 * 1000 } = {}) {
    this.windowMs = windowMs;
    this.events = []; // { phone, employeeId, at }
  }

  record(phone, employeeId) {
    this.events.push({ phone, employeeId, at: Date.now() });
    this.prune();
  }

  prune() {
    const cutoff = Date.now() - this.windowMs;
    this.events = this.events.filter((e) => e.at >= cutoff);
  }

  /** True if this account has had 2+ earlier calls, or this phone has asked about 2+ other accounts. */
  isSuspicious(phone, employeeId) {
    this.prune();
    const sameAccount = this.events.filter((e) => e.employeeId === employeeId).length;
    const otherAccounts = new Set(this.events.filter((e) => e.phone === phone && e.employeeId !== employeeId).map((e) => e.employeeId));
    return sameAccount >= 2 || otherAccounts.size >= 2;
  }
}

export function isUnusualHour(timezone, date = new Date()) {
  try {
    const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: timezone }).format(date));
    return hour < 7 || hour >= 22;
  } catch {
    return false;
  }
}
