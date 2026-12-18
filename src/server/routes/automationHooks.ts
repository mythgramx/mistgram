import express, { Router } from "express";
import { scheduleManager } from "../../schedules/manager.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("schedule-hooks");

/**
 * Public webhook endpoint. Mounted before `express.json` so HMAC signatures can be verified over
 * the exact bytes that were sent.
 */
export const automationHooksRouter = Router();

const rawBody = express.raw({ type: () => true, limit: "1mb" });

function queryStrings(query: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === "string") out[key] = value;
    else if (Array.isArray(value)) out[key] = String(value[0] ?? "");
    else if (value && typeof value === "object") out[key] = JSON.stringify(value);
  }
  return out;
}

automationHooksRouter.all("/:id/:secret", (req, res, next) => {
  rawBody(req, res, (err: unknown) => {
    if (err) {
      const tooLarge = (err as { type?: string }).type === "entity.too.large";
      return res.status(tooLarge ? 413 : 400).json({
        error: tooLarge ? "Payload too large (maximum 1 MB)." : "Could not read the request body.",
      });
    }
    next();
  });
}, async (req, res) => {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const bodyText = raw.toString("utf8");
    const contentType = String(req.headers["content-type"] ?? "");
    let parsed: unknown = null;
    if (bodyText.trim() && /json/i.test(contentType)) {
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        return res.status(400).json({ error: "The request body is not valid JSON." });
      }
    }

    const result = await scheduleManager.triggerWebhook(req.params.id, req.params.secret, {
      method: req.method.toUpperCase(),
      headers: req.headers,
      query: queryStrings(req.query as Record<string, unknown>),
      bodyText,
      body: parsed,
    });
    res.status(result.status).json(result.body);
  } catch (err) {
    log.error(`webhook ${req.params.id} failed: ${(err as Error).message}`);
    res.status(500).json({ error: (err as Error).message });
  }
});
