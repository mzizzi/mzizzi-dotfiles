import { appendFileSync, writeFileSync } from "node:fs";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { response, scriptedProvider } from "./scripted-response.mjs";

export default function (pi) {
  const turns = JSON.parse(process.env.FIXTURE_TURNS);
  pi.registerProvider(
    "output-fixture",
    scriptedProvider("Local output fixture", (model, { messages }) => {
      const request = {
        tools: getCurrentTools(messages),
        registered: pi.getAllTools().map((tool) => tool.name),
        systemPrompt: getCurrentSystemPrompt(messages),
      };
      appendFileSync("requests.jsonl", JSON.stringify(request) + "\n");
      const { content, inputTokens, raceWrite } = turns.shift() ?? {
        content: [{ type: "text", text: "No more calls." }],
      };
      if (raceWrite) writeFileSync(raceWrite, "other writer");
      return response(content, model, inputTokens);
    }),
  );
}
