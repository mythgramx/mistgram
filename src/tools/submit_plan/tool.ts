import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { cancelUserInput, createUserInputRequest } from "../../interaction/index.ts";

export const schema = z.object({
  plan: z
    .string()
    .min(1)
    .describe("The complete project implementation plan, including the overall summary and milestones."),
});

export const submitPlanTool = defineTool({
  name: "submit_plan",
  description:
    "Submit the completed project implementation plan for the user's review. The user can approve, cancel, or edit it before approving.",
  schema,
  async execute(args, ctx) {
    if (!ctx.emit) return fail("Plan review is not available in this context.");
    const plan = args.plan.trim();
    if (!plan) return fail("plan is required.");

    const { request, result } = createUserInputRequest({
      sessionId: ctx.sessionId,
      toolCallId: ctx.toolCallId ?? "",
      kind: "plan",
      plan,
    });

    ctx.emit({
      type: "user_input_request",
      requestId: request.requestId,
      toolCallId: request.toolCallId,
      kind: "plan",
      createdAt: request.createdAt,
      plan,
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

    if (outcome.status === "timeout") {
      return ok(
        "status=timeout\nThe user did not review the plan within 3 minutes. Do not start implementing; ask the user how they want to proceed.",
      );
    }
    if (outcome.status === "cancelled") return fail("The plan review was cancelled.");
    if (outcome.status === "rejected") {
      return ok(
        "status=cancelled\nThe user cancelled this plan. Do not start implementing. Ask what they want changed, or wait for new instructions.",
      );
    }
    if (outcome.status === "skipped") {
      return ok("status=skipped\nThe user skipped the plan review. Ask how they want to proceed.");
    }

    const submitted = outcome.values?.find((value) => !value.rejected)?.value?.trim() ?? "";
    const finalPlan = submitted || plan;
    const edited = finalPlan.replace(/\s+/g, " ") !== plan.replace(/\s+/g, " ");
    return ok(
      [
        edited ? "status=edited" : "status=approved",
        edited
          ? "The user edited and approved the plan. Follow the edited version exactly."
          : "The user approved the plan. Implement it now.",
        "",
        "Approved plan:",
        finalPlan,
      ].join("\n"),
    );
  },
});
