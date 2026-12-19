// Talk to the agent by typing, without a phone call. Uses the same code as a real call.
//   npm run chat                          -> calling from an unknown number
//   npm run chat -- --from +15550001001   -> calling from Priya's registered phone
//   npm run chat -- --attest C            -> caller ID with a weak STIR/SHAKEN rating
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { CallSession } from "../src/session.js";
import { gatherCallSignals } from "../src/callSignals.js";
import { greeting, respond } from "../src/agent.js";
import { maybeEscalate } from "../src/tools.js";
import { bus } from "../src/events.js";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : dflt;
};
const from = arg("from", "+14155550199");
const attest = arg("attest", "A");

const session = new CallSession({
  callSid: "CA-text-" + Date.now(),
  from,
  transport: {
    sendText: (token, last) => output.write(last ? "\n" : token),
    end: (data) => output.write(`\n[call handed off: ${data}]\n`),
  },
});

bus.on("event", (e) => {
  if (e.type === "risk" && e.added) output.write(`\n   ⚠ +${e.added.points} ${e.added.label} → risk ${e.score} (${e.band})\n`);
  if (e.type === "sms") output.write(`\n   ✉ SMS to ${e.to}: ${e.body}\n`);
  if (e.type === "security_alert") output.write(`\n   🚨 Security alert, ticket ${e.ticket}\n`);
});

const { signals } = await gatherCallSignals({ From: from, StirVerstat: `TN-Validation-Passed-${attest}` });
for (const s of signals) session.addSignal(s.code, s.evidence);
await maybeEscalate(session);

console.log(`(Text mode. Calling from ${from}. Type your words; Ctrl+C to hang up.)\n`);
console.log(`Agent: ${greeting()}`);
const rl = readline.createInterface({ input, output });
while (true) {
  const line = await rl.question("\nYou: ");
  if (!line.trim()) continue;
  output.write("Agent: ");
  await respond(session, line);
}
