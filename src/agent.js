// The AI model drives the conversation; tools enforce policy. Text streams to the caller
// token by token so speech starts as soon as possible.
import { config } from "./config.js";
import { companyName } from "./directory.js";
import { nextStep } from "./tools.js";
import * as claudeLlm from "./llm/claude.js";
import * as geminiLlm from "./llm/gemini.js";

export const greeting = () => `Hi, you've reached ${config.brandName}, ${companyName} IT support. How can I help you today?`;

export const systemPrompt = () => `You are ${config.brandName}, the AI IT support line for ${companyName}. Employees call you about sign-in problems, password resets, locked accounts, email, VPN and other technical issues. You are friendly, calm and efficient. The call has already opened with: "${greeting()}"

This is a live phone call. Your words are turned into speech, so:
- Keep each reply to one or two short sentences, then let the caller talk.
- No lists, markdown, emojis or symbols. Say numbers naturally.
- Never read out links, passwords or verification codes.

Security is part of your job. Callers who pretend to be employees use this line to take over accounts.
- Every tool result has a next_step decided by the security system. Follow it. It knows things you don't, such as caller ID checks.
- Never reveal anything from the directory: no manager names, departments, phone numbers, emails or account status, even partially. Don't confirm or correct guesses beyond what a tool tells you to say.
- Verification codes go only to the phone on file. Never agree to send them anywhere else.
- MFA devices, phone numbers and email addresses can never be changed over the phone. Those changes need an in-person visit to the IT desk with photo ID.
- Quietly call report_risk_signal when you notice a warning sign: rushing you, name-dropping executives, asking for MFA or contact changes, asking for codes to go elsewhere, changing their story, or fishing for account details. Keep your tone normal; never accuse anyone.
- If a request is blocked, explain politely without blaming the caller, and offer a ticket.
- Problems that need no account change, such as a service outage, can be answered without verification: use check_service_status.
- Before the call ends, log what happened with create_ticket unless a tool already created one.`;

const providers = { claude: claudeLlm, gemini: geminiLlm };

/**
 * Answer one caller utterance. Runs the tool loop and streams speech to session.transport.
 * Returns when the reply is finished or interrupted.
 */
export async function respond(session, callerText) {
  let content = callerText;
  if (session.interruptNote !== null && session.interruptNote !== undefined) {
    content = `[The caller interrupted your last reply. They heard only: "${session.interruptNote}"]\n${callerText}`;
    session.interruptNote = null;
  }
  if (session.messages.length === 0) {
    // Give the model the security system's opening instruction with the first utterance.
    content = `[Security system: risk level ${session.risk.band}. ${nextStep(session)}]\n${content}`;
  }
  session.log("caller", callerText);

  const abort = new AbortController();
  session.abort = abort;
  let spoken = "";
  const say = (t) => {
    spoken += t;
    session.transport.sendText(t, false);
  };

  try {
    const llm = providers[config.llmProvider] || claudeLlm;
    const { refused } = await llm.runTurn(session, content, { system: systemPrompt(), onText: say, signal: abort.signal });
    if (refused) say("Sorry, I can't help with that on this line. I can log a ticket for the team.");
  } catch (err) {
    if (abort.signal.aborted) return; // caller interrupted; the next utterance carries a note
    console.error("[agent]", err);
    say("Sorry, I'm having trouble on my end. Could you say that again?");
  } finally {
    if (session.abort === abort) session.abort = null;
  }

  session.transport.sendText("", true);
  session.log("agent", spoken.replace(/\s+/g, " ").trim());

  if (session.pendingHandoff) {
    session.transport.end(JSON.stringify(session.pendingHandoff));
  }
}

/** Queue utterances so replies never overlap. */
export function handlePrompt(session, text) {
  session.queue = session.queue.then(() => respond(session, text)).catch((e) => console.error(e));
  return session.queue;
}

/** Caller talked over the agent: stop generating and remember what they heard. */
export function handleInterrupt(session, heardUntil) {
  session.interruptNote = heardUntil || "";
  if (session.abort) session.abort.abort();
}
