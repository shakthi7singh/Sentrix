import { test } from "node:test";
import assert from "node:assert/strict";
import { CallSession } from "../src/session.js";
import { RiskEngine, VelocityTracker } from "../src/risk.js";
import { runTool, spokenToDigits } from "../src/tools.js";
import { findEmployee } from "../src/directory.js";

const silent = { sendText() {}, end() {} };
const newCall = (from) => new CallSession({ callSid: "CA" + Math.random(), from, transport: silent });

test("risk bands", () => {
  const r = new RiskEngine();
  assert.equal(r.band, "low");
  r.add("urgency_pressure");
  r.add("authority_pressure");
  r.add("urgency_pressure"); // counted once
  assert.equal(r.score, 25);
  r.add("directory_mismatch", "a");
  assert.equal(r.band, "medium");
  r.add("directory_mismatch", "b"); // repeatable
  assert.equal(r.score, 65);
  assert.equal(r.band, "high");
});

test("real employee on their own phone can reset after two details", async () => {
  findEmployee({ employeeId: "E1001" }).accountStatus = "locked";
  const s = newCall("+15550001001");
  let r = await runTool(s, "reset_password");
  assert.equal(r.done, false);
  r = await runTool(s, "identify_caller", { full_name: "Priya Raman" });
  assert.equal(r.found, true);
  assert.equal(s.trap, null, "no trap question on the registered phone");
  await runTool(s, "verify_detail", { field: "manager", value: "Dan Okafor" });
  r = await runTool(s, "verify_detail", { field: "office", value: "Bangalore" });
  assert.equal(r.match, true);
  assert.equal(s.verified, true);
  r = await runTool(s, "reset_password");
  assert.equal(r.done, true);
  assert.equal(findEmployee({ employeeId: "E1001" }).accountStatus, "active");
});

test("unknown number needs a code sent to the phone on file", async () => {
  const s = newCall("+14155550123");
  await runTool(s, "identify_caller", { employee_id: "e1004" });
  assert.ok(s.trap, "trap question prepared for unregistered numbers");
  await runTool(s, "verify_detail", { field: "department", value: "finance" });
  assert.equal(s.verified, false);
  let r = await runTool(s, "send_verification_code");
  assert.equal(r.sent, true);
  const code = s.otp.code;
  r = await runTool(s, "check_verification_code", { code: code.split("").join(" ") });
  assert.equal(r.valid, true);
  assert.equal(s.verified, true);
});

test("impostor is blocked and the real owner is alerted", async () => {
  const s = newCall("+14155550999");
  await runTool(s, "identify_caller", { full_name: "Maria Lopez" });
  await runTool(s, "report_risk_signal", { signal: "urgency_pressure", evidence: "board meeting in five minutes" });
  await runTool(s, "report_risk_signal", { signal: "trap_question_accepted", evidence: "yes, the VPN one" });
  const r = await runTool(s, "verify_detail", { field: "manager", value: "Daniel Okafor" });
  assert.equal(r.match, false);
  assert.equal(s.risk.band, "high");
  assert.equal(s.escalated, true);
  const reset = await runTool(s, "reset_password");
  assert.equal(reset.done, false);
  const code = await runTool(s, "send_verification_code");
  assert.equal(code.sent, false);
  assert.match(reset.next_step, /HIGH RISK/);
});

test("trap signal can't be reported unless the trap was set", async () => {
  const s = newCall("+15550001001");
  await runTool(s, "identify_caller", { full_name: "Priya Raman" });
  const r = await runTool(s, "report_risk_signal", { signal: "trap_question_accepted", evidence: "x" });
  assert.ok(r.error);
});

test("velocity: one number asking about many accounts", () => {
  const v = new VelocityTracker();
  v.record("+1999", "E1");
  v.record("+1999", "E2");
  assert.equal(v.isSuspicious("+1999", "E3"), true);
  assert.equal(v.isSuspicious("+1888", "E3"), false);
});

test("spoken digits", () => {
  assert.equal(spokenToDigits("four two oh 9 one eight"), "420918");
  assert.equal(spokenToDigits("123 456"), "123456");
});
