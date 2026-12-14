import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { cancelUserInput, createUserInputRequest } from "../../interaction/index.ts";

export const schema = z.object({
  items: z
    .array(
      z.object({
        request: z.string().describe("Explain what information the user needs to provide and why it is needed."),
        placeholder: z.string().describe("Placeholder text displayed inside this item's input field."),
      }),
    )
    .min(1)
    .describe("List of all information requests to display to the user in a single form."),
});

export const askForSomethingTool = defineTool({
  name: "ask_for_something",
  description:
    "Ask the user to provide one or more pieces of information in a single tool call. Each item displays an input field with a request description and placeholder; the tool waits for the user's response.",
  schema,
  async execute(args, ctx) {
    if (!ctx.emit) return fail("Interactive user input is not available in this context.");

    const { request, result } = createUserInputRequest({
      sessionId: ctx.sessionId,
      toolCallId: ctx.toolCallId ?? "",
      kind: "form",
      items: args.items,
    });

    ctx.emit({
      type: "user_input_request",
      requestId: request.requestId,
      toolCallId: request.toolCallId,
      kind: "form",
      createdAt: request.createdAt,
      items: args.items,
    });

    const onAbort = () => cancelUserInput(request.requestId);
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    if (ctx.signal.aborted) onAbort();
    const outcome = await result.finally(() => ctx.signal.removeEventListener("abort", onAbort));

    ctx.emit({
      type: "user_input_response",
      requestId: request.requestId,
      toolCallId: request.toolCallId,
      status: outcome.status,
      values: outcome.values,
    });

    if (outcome.status === "timeout") return ok("status=timeout\nThe user did not respond within 3 minutes.");
    if (outcome.status === "cancelled") return fail("The request for user input was cancelled.");
    if (outcome.status === "rejected") return ok("status=rejected\nThe user rejected the request for information.");
    if (outcome.status === "skipped") return ok("status=skipped\nThe user skipped the request for information.");

    const values = outcome.values ?? [];
    const provided = values.filter((value) => !value.rejected && value.value.trim());
    const rejected = values.filter((value) => value.rejected);
    const lines = ["status=submitted"];
    for (const value of provided) lines.push(`- ${value.request}: ${value.value}`);
    for (const value of rejected) lines.push(`- ${value.request}: [rejected by the user]`);
    if (!provided.length) lines.push("The user did not provide any values.");
    return ok(lines.join("\n"));
  },
});
