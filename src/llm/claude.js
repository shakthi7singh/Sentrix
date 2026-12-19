// Claude (Anthropic API). Streams text and runs tool rounds.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { toolDefinitions, runTool } from "../tools.js";

let client;
const MAX_TOOL_ROUNDS = 6;

export async function runTurn(session, userText, { system, onText, signal }) {
  client ??= new Anthropic();
  session.messages.push({ role: "user", content: userText });

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = client.beta.messages.stream(
      {
        model: config.claudeModel,
        max_tokens: 8000,
        system,
        tools: toolDefinitions,
        messages: session.messages,
        output_config: { effort: config.claudeEffort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal },
    );
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") onText(event.delta.text);
    }
    const message = await stream.finalMessage();
    session.messages.push({ role: "assistant", content: message.content });
    onText(" ");

    if (message.stop_reason === "refusal") return { refused: true };
    if (message.stop_reason !== "tool_use") return {};

    const toolUses = message.content.filter((b) => b.type === "tool_use");
    const results = await Promise.all(
      toolUses.map(async (tu) => ({
        type: "tool_result",
        tool_use_id: tu.id,
        content: JSON.stringify(await runTool(session, tu.name, tu.input)),
      })),
    );
    session.messages.push({ role: "user", content: results });
  }
  return {};
}
