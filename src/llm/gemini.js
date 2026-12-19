// Google Gemini (free tier available from Google AI Studio). Streams text and runs tool rounds.
import { GoogleGenAI } from "@google/genai";
import { config } from "../config.js";
import { toolDefinitions, runTool } from "../tools.js";

let ai;
const MAX_TOOL_ROUNDS = 6;

const functionDeclarations = toolDefinitions.map((t) => ({
  name: t.name,
  description: t.description,
  parametersJsonSchema: t.input_schema,
}));

export async function runTurn(session, userText, { system, onText, signal }) {
  ai ??= new GoogleGenAI({ apiKey: config.geminiApiKey });
  session.messages.push({ role: "user", parts: [{ text: userText }] });

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = await ai.models.generateContentStream({
      model: config.geminiModel,
      contents: session.messages,
      config: {
        systemInstruction: system,
        tools: [{ functionDeclarations }],
        abortSignal: signal,
      },
    });

    // Keep every part exactly as returned (including thought signatures) for the history.
    const parts = [];
    let finishReason = null;
    for await (const chunk of stream) {
      if (signal.aborted) throw new Error("aborted");
      const cand = chunk.candidates?.[0];
      if (cand?.finishReason) finishReason = cand.finishReason;
      for (const part of cand?.content?.parts || []) {
        parts.push(part);
        if (part.text && !part.thought) onText(part.text);
      }
    }
    if (parts.length) session.messages.push({ role: "model", parts });
    onText(" ");

    if (finishReason === "SAFETY" || finishReason === "PROHIBITED_CONTENT") return { refused: true };
    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) return {};

    const responses = await Promise.all(
      calls.map(async ({ functionCall: fc }) => ({
        functionResponse: { id: fc.id, name: fc.name, response: await runTool(session, fc.name, fc.args || {}) },
      })),
    );
    session.messages.push({ role: "user", parts: responses });
  }
  return {};
}
