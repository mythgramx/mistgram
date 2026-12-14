import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { cancelUserInput, createUserInputRequest } from "../../interaction/index.ts";

export const schema = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().describe("The question that should be shown to the user."),
        context: z
          .string()
          .describe(
            "Context or explanation that helps the user understand why the question is being asked and make an informed choice.",
          ),
        options: z
          .array(z.string())
          .min(1)
          .describe("Predefined answers the user can choose from; the user may also provide a custom answer."),
      }),
    )
    .min(1)
    .describe("A list of questions to present to the user. Multiple questions can be asked in one tool call."),
});

export const askQuestionToUserTool = defineTool({
  name: "ask_question_to_user",
  description:
    "Ask the user one or more questions when additional information, clarification, or a decision is required. Each question needs context and at least one predefined option; custom answers are also allowed.",
  schema,
  async execute(args, ctx) {
    if (!ctx.emit) return fail("Interactive user input is not available in this context.");

    const { request, result } = createUserInputRequest({
      sessionId: ctx.sessionId,
      toolCallId: ctx.toolCallId ?? "",
      kind: "questions",
      questions: args.questions,
    });

    ctx.emit({
      type: "user_input_request",
      requestId: request.requestId,
      toolCallId: request.toolCallId,
      kind: "questions",
      createdAt: request.createdAt,
      questions: args.questions,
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
      answers: outcome.answers,
    });

    if (outcome.status === "timeout") return ok("status=timeout\nThe user did not answer within 3 minutes.");
    if (outcome.status === "cancelled") return fail("The request for user answers was cancelled.");
    if (outcome.status === "skipped" || outcome.status === "rejected") {
      return ok("status=skipped\nThe user skipped the questions.");
    }

    const answers = outcome.answers ?? [];
    const lines = ["status=submitted"];
    for (const answer of answers) {
      lines.push(answer.skipped ? `- ${answer.question}: [skipped]` : `- ${answer.question}: ${answer.answer}`);
    }
    return ok(lines.join("\n"));
  },
});
