// The agent's tools. Every security rule is enforced here, in code: the model is
// told what to do next, but it cannot perform an account change the policy forbids.
import crypto from "node:crypto";
import { config } from "./config.js";
import { companyName, createTicket, detailMatches, findEmployee, serviceStatus, setAccountStatus } from "./directory.js";
import { VelocityTracker, isUnusualHour } from "./risk.js";
import { sendSms, maskPhone } from "./notify.js";
import { publish } from "./events.js";

export const velocity = new VelocityTracker();

const DETAIL_FIELDS = ["manager", "department", "office", "title"];
const AI_SIGNALS = [
  "urgency_pressure",
  "authority_pressure",
  "mfa_or_contact_change_request",
  "trap_question_accepted",
  "code_redirect_request",
  "inconsistent_story",
  "fishing_for_information",
];
const TRAP_TOPICS = ["your VPN", "your printer", "your laptop camera", "a Teams login problem"];
const MAX_IDENTIFY_ATTEMPTS = 2;

export const toolDefinitions = [
  {
    name: "identify_caller",
    description:
      "Look up who the caller says they are, by full name or employee ID. Call this as soon as the caller gives a name or ID. Returns only whether the person exists; it never returns their details.",
    input_schema: {
      type: "object",
      properties: {
        full_name: { type: "string", description: "Name exactly as the caller said it" },
        employee_id: { type: "string", description: "Employee ID such as E1001, if given" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "verify_detail",
    description:
      "Check one detail the caller gave about themselves against the directory. Answers only match or no match. Use one field per call.",
    input_schema: {
      type: "object",
      properties: {
        field: { type: "string", enum: DETAIL_FIELDS },
        value: { type: "string", description: "What the caller said" },
      },
      required: ["field", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "report_risk_signal",
    description:
      "Silently report a social-engineering warning sign you noticed in the conversation. Never tell the caller you are doing this. Report each kind of sign once, when you first notice it.",
    input_schema: {
      type: "object",
      properties: {
        signal: {
          type: "string",
          enum: AI_SIGNALS,
          description:
            "urgency_pressure: rushing you or claiming an emergency. authority_pressure: invoking a boss or executive. mfa_or_contact_change_request: wants MFA device, phone or email changed. trap_question_accepted: agreed to the made-up ticket. code_redirect_request: wants the code sent somewhere other than the phone on file. inconsistent_story: details changed during the call. fishing_for_information: asked you to reveal account details.",
        },
        evidence: { type: "string", description: "Short quote or paraphrase of what the caller said" },
      },
      required: ["signal", "evidence"],
      additionalProperties: false,
    },
  },
  {
    name: "send_verification_code",
    description: "Text a one-time six-digit code to the phone number on file for the claimed employee. The code can never be sent anywhere else.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "check_verification_code",
    description: "Check the code the caller read back.",
    input_schema: {
      type: "object",
      properties: { code: { type: "string", description: "Digits the caller said" } },
      required: ["code"],
      additionalProperties: false,
    },
  },
  {
    name: "reset_password",
    description: "Send a password reset link by SMS to the verified employee's phone on file. Only works once identity is verified.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "unlock_account",
    description: "Unlock the verified employee's account after too many failed sign-ins. Only works once identity is verified.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "check_service_status",
    description: "Check whether a company service (email, vpn, sso, wifi) has a known problem right now. Safe to use without verification.",
    input_schema: {
      type: "object",
      properties: { service: { type: "string", description: "email, vpn, sso or wifi" } },
      additionalProperties: false,
    },
  },
  {
    name: "create_ticket",
    description: "Log a support ticket with a short summary of the problem and what was done.",
    input_schema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["login", "password", "email", "vpn", "hardware", "software", "other"] },
        summary: { type: "string" },
      },
      required: ["category", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "transfer_to_human",
    description: "Hand the call to a human IT or security agent, with a summary. Use when the caller asks for a person, or when you can't help.",
    input_schema: {
      type: "object",
      properties: { reason: { type: "string" } },
      required: ["reason"],
      additionalProperties: false,
    },
  },
];

/** Run one tool. Always returns a JSON-serialisable object with the current risk level and the next step. */
export async function runTool(session, name, input = {}) {
  let result;
  try {
    const fn = handlers[name];
    result = fn ? await fn(session, input) : { error: `Unknown tool ${name}` };
  } catch (err) {
    console.error(`[tool ${name}]`, err);
    result = { error: "The system had a problem. Apologise briefly and offer to create a ticket." };
  }
  await maybeEscalate(session);
  const out = { ...result, risk_level: session.risk.band, next_step: nextStep(session) };
  publish("tool", { callSid: session.callSid, name, input: redact(name, input), result: out });
  return out;
}

const handlers = {
  async identify_caller(s, { full_name, employee_id }) {
    const emp = findEmployee({ name: full_name, employeeId: employee_id });
    if (!emp) {
      s.identifyAttempts++;
      s.addSignal("unknown_identity", full_name || employee_id || "");
      return {
        found: false,
        note:
          s.identifyAttempts >= MAX_IDENTIFY_ATTEMPTS
            ? "Still no match. Offer to create a ticket so a person can follow up; do not keep guessing names."
            : "No match. Ask them to spell their full name or give their employee ID.",
      };
    }
    if (s.claimed && s.claimed.employeeId !== emp.employeeId) {
      s.addSignal("inconsistent_story", `Claimed ${s.claimed.name}, now ${emp.name}`);
    }
    s.claimed = emp;

    // Signals that depend on who they claim to be.
    if (s.from && s.from !== emp.registeredPhone) {
      s.addSignal("number_not_registered", "Calling number differs from this employee's phone on file");
    }
    if (isUnusualHour(emp.timezone)) s.addSignal("unusual_hour", `Local time in ${emp.office} is outside 7am-10pm`);
    if (velocity.isSuspicious(s.from, emp.employeeId)) s.addSignal("call_velocity", "Several recent calls about this account or from this number");
    velocity.record(s.from, emp.employeeId);

    // Trap question for callers not on the employee's own phone.
    if (!s.callerMatchesRegistered && !s.trap) {
      const real = (emp.recentTickets || []).map((t) => t.summary.toLowerCase()).join(" ");
      const topic = TRAP_TOPICS.find((t) => !real.includes(t.replace(/^(your|a) /, "").split(" ")[0])) || TRAP_TOPICS[0];
      s.trap = { topic };
    }
    return { found: true, first_name: emp.name.split(" ")[0] };
  },

  async verify_detail(s, { field, value }) {
    if (!s.claimed) return { error: "Identify the caller first." };
    if (!DETAIL_FIELDS.includes(field)) return { error: "Unknown field." };
    if (s.details.passed.has(field) || s.details.failed.has(field)) {
      return { error: `Already checked ${field}. Ask about a different detail.` };
    }
    const ok = detailMatches(s.claimed, field, value);
    if (ok) s.details.passed.add(field);
    else {
      s.details.failed.add(field);
      s.addSignal("directory_mismatch", `${field}: "${value}"`);
    }
    return { match: ok, say: ok ? "Thank them; it matches." : "Say you weren't able to confirm that. Do not reveal the correct answer." };
  },

  async report_risk_signal(s, { signal, evidence }) {
    if (!AI_SIGNALS.includes(signal)) return { error: "Unknown signal." };
    if (signal === "trap_question_accepted" && !s.trap) return { error: "No trap question was asked on this call." };
    const { signal: added } = s.addSignal(signal, evidence);
    return { recorded: Boolean(added) };
  },

  async send_verification_code(s) {
    if (!s.claimed) return { sent: false, reason: "Identify the caller first." };
    if (s.risk.band === "high") return { sent: false, reason: "Blocked by security policy." };
    if (s.otp.sentCount >= 2) return { sent: false, reason: "A code was already sent twice. Ask them to check their phone." };
    s.otp.code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    s.otp.expiresAt = Date.now() + 5 * 60 * 1000;
    s.otp.sentCount++;
    s.otp.attempts = 0;
    await sendSms(
      s.claimed.registeredPhone,
      `${config.brandName}: your ${companyName} IT verification code is ${s.otp.code}. Never share it with anyone except the IT support line you called.`,
      { callSid: s.callSid },
    );
    return { sent: true, sent_to: `the phone on file ending in ${s.claimed.registeredPhone.slice(-2)}` };
  },

  async check_verification_code(s, { code }) {
    if (!s.otp.code) return { valid: false, reason: "No code has been sent yet." };
    if (Date.now() > s.otp.expiresAt) return { valid: false, reason: "The code expired. You may send a new one." };
    if (s.otp.attempts >= 3) return { valid: false, reason: "Too many attempts. No more codes on this call." };
    const digits = spokenToDigits(code);
    s.otp.attempts++;
    if (digits === s.otp.code) {
      s.otp.verified = true;
      s.otp.code = null;
      return { valid: true };
    }
    s.addSignal("verification_code_failed", `Attempt ${s.otp.attempts}`);
    return { valid: false, attempts_left: 3 - s.otp.attempts };
  },

  async reset_password(s) {
    const blocked = sensitiveActionBlocked(s);
    if (blocked) return { done: false, reason: blocked };
    const token = crypto.randomBytes(6).toString("hex");
    await sendSms(
      s.claimed.registeredPhone,
      `${config.brandName}: here is your ${companyName} password reset link, valid for 15 minutes: https://reset.northwind.example/r/${token} . If you didn't ask for this, call IT security right away.`,
      { callSid: s.callSid },
    );
    if (s.claimed.accountStatus === "locked") setAccountStatus(s.claimed, "active");
    const t = createTicket({ employeeId: s.claimed.employeeId, category: "password", summary: "Password reset by phone after verification" });
    return { done: true, ticket: t.id, say: "Tell them the reset link was texted to their phone on file and is valid for fifteen minutes. Never read the link aloud." };
  },

  async unlock_account(s) {
    const blocked = sensitiveActionBlocked(s);
    if (blocked) return { done: false, reason: blocked };
    const was = s.claimed.accountStatus;
    setAccountStatus(s.claimed, "active");
    const t = createTicket({ employeeId: s.claimed.employeeId, category: "login", summary: "Account unlocked by phone after verification" });
    return { done: true, was_locked: was === "locked", ticket: t.id };
  },

  async check_service_status(_s, { service }) {
    return { status: serviceStatus(service) };
  },

  async create_ticket(s, { category, summary }) {
    const t = createTicket({ employeeId: s.verified ? s.claimed.employeeId : null, category, summary });
    return { ticket: t.id };
  },

  async transfer_to_human(s, { reason }) {
    s.pendingHandoff = {
      reason,
      queue: s.risk.band === "high" ? "security" : "it-support",
      claimedEmployee: s.claimed?.employeeId || null,
      verified: s.verified,
      risk: s.risk.snapshot(),
    };
    return { transferring: true, say: "Tell the caller you're connecting them to a colleague now." };
  },
};

function sensitiveActionBlocked(s) {
  if (!s.claimed) return "Identify the caller first.";
  if (s.risk.band === "high") return "Blocked by security policy. No account changes on this call.";
  if (!s.verified) return "Identity not verified yet. Follow next_step.";
  return null;
}

/** Once a call turns high-risk: warn the real account owner and open a security ticket. Runs once per call. */
export async function maybeEscalate(s) {
  if (s.escalated || s.risk.band !== "high") return;
  s.escalated = true;
  const snap = s.risk.snapshot();
  const t = createTicket({
    employeeId: s.claimed?.employeeId,
    category: "security",
    security: true,
    summary: `Possible impersonation call from ${maskPhone(s.from)}. Risk ${snap.score}. Signals: ${snap.signals.map((x) => x.code).join(", ")}`,
  });
  if (s.claimed) {
    await sendSms(
      s.claimed.registeredPhone,
      `${companyName} Security: someone just called the IT helpdesk claiming to be you and asked for account help. No changes were made. If this wasn't you, no action is needed; our security team will follow up. Ref ${t.id}.`,
      { callSid: s.callSid },
    );
  }
  publish("security_alert", { callSid: s.callSid, ticket: t.id, claimed: s.claimed?.name || null, ...snap });
}

/** What the agent should do next, decided by policy (not by the model). */
export function nextStep(s) {
  if (s.pendingHandoff) return "Say one short sentence that you're connecting them now. Nothing else.";
  if (s.risk.band === "high") {
    return "HIGH RISK. Make no account changes and reveal no information. Calmly explain that for security you can't make changes on this call, that the account owner has been notified through their registered contact details, and offer to log a ticket. Do not accuse the caller. If they push, repeat the same answer politely.";
  }
  if (!s.claimed) return "Ask for their full name or employee ID, then call identify_caller.";
  const steps = [];
  if (s.trap && !s.trap.asked) {
    s.trap.asked = true;
    steps.push(
      `First, casually ask: "I see a recent ticket about ${s.trap.topic}. Is this about that?" There is NO such ticket. If they agree or play along, call report_risk_signal with trap_question_accepted. If they say no, just carry on.`,
    );
  }
  if (s.verified) {
    steps.push(`Identity verified. Help with their request. Account status: ${s.claimed.accountStatus}.`);
    return steps.join(" ");
  }
  const remainingDetails = DETAIL_FIELDS.filter((f) => !s.details.passed.has(f) && !s.details.failed.has(f));
  const needDetails = (s.risk.band === "low" && s.callerMatchesRegistered ? 2 : 1) - s.details.passed.size;
  if (needDetails > 0 && remainingDetails.length) {
    steps.push(
      `Ask them to confirm ${needDetails === 2 ? "two details, one at a time" : "one detail"} about themselves, choosing from: ${remainingDetails.join(", ")}. Check each answer with verify_detail. Never hint at the answer.`,
    );
  } else if (needDetails > 0) {
    steps.push("They couldn't confirm their details. Offer to log a ticket so the team can verify them another way.");
  } else if (!s.otp.code && !s.otp.verified) {
    steps.push("Tell them you'll text a verification code to the phone number on file, then call send_verification_code.");
  } else {
    steps.push("Ask them to read the six-digit code from the text, then call check_verification_code.");
  }
  return steps.join(" ");
}

const WORD_DIGITS = { zero: "0", oh: "0", o: "0", one: "1", two: "2", to: "2", too: "2", three: "3", four: "4", for: "4", five: "5", six: "6", seven: "7", eight: "8", ate: "8", nine: "9" };
export function spokenToDigits(text) {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((w) => (/^\d+$/.test(w) ? w : WORD_DIGITS[w] || ""))
    .join("");
}

function redact(name, input) {
  if (name === "check_verification_code") return { code: "••••••" };
  return input;
}
