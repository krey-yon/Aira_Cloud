import { describe, expect, test } from "bun:test";
import { AgentService } from "./agent.service";
import type { LlmService } from "./llm.service";

describe("AgentService working memory", () => {
  test("injects artifacts into subsequent step instructions via prepareStep and forwards pageUrl", async () => {
    const stepZeroResults: Array<ReturnType<NonNullable<Parameters<LlmService["generate"]>[0]["prepareStep"]>>> = [];
    const stepOneResults: Array<ReturnType<NonNullable<Parameters<LlmService["generate"]>[0]["prepareStep"]>>> = [];
    let capturedBase = "";

    const fakeLlm = {
      async generate(params: Parameters<LlmService["generate"]>[0]) {
        capturedBase = params.instructions ?? "";
        stepZeroResults.push(params.prepareStep?.({ stepNumber: 0 }));

        params.hooks?.onTools?.([
          {
            name: "notion_search",
            arguments: JSON.stringify({ query: "roadmap" }),
            result: {
              ok: true,
              results: [
                {
                  id: "page_99",
                  url: "https://notion.so/page_99",
                  title: "Roadmap",
                },
              ],
            },
          },
        ]);

        stepOneResults.push(params.prepareStep?.({ stepNumber: 1 }));

        return {
          text: "Updated the Notion page.",
          steps: [],
        };
      },
    } as unknown as LlmService;

    const agent = new AgentService(fakeLlm);
    const response = await agent.run({
      pageUrl: "https://notion.so/workspace",
      messages: [{ role: "user", content: "Check my roadmap page" }],
    });

    expect(stepZeroResults[0]).toBeUndefined();
    expect(stepOneResults[0]?.instructions).toContain(capturedBase);
    expect(stepOneResults[0]?.instructions).toContain("# Working memory (artifacts from this run)");
    expect(stepOneResults[0]?.instructions).toContain("page_99");
    expect(response.artifacts).toEqual([
      { key: "notion.lastSearchId", value: "page_99" },
      { key: "notion.lastSearchUrl", value: "https://notion.so/page_99" },
      { key: "notion.lastSearchTitle", value: "Roadmap" },
      { key: "notion.searchCount", value: 1 },
    ]);
  });
});
