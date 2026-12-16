import { Router } from "express";
import { acpOverview, setAcpAgent, syncAcpConfig } from "../../acp/store.ts";

export const acpRouter = Router();

acpRouter.get("/", async (_req, res) => {
  res.json(await acpOverview());
});

acpRouter.put("/", async (req, res) => {
  const body = (req.body ?? {}) as { agent?: unknown };
  if (typeof body.agent !== "string") {
    res.status(400).json({ error: "agent must be a string" });
    return;
  }
  try {
    res.json(await setAcpAgent(body.agent));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** Rewrite the shared config file, for example after the app moved to another folder. */
acpRouter.post("/sync", async (_req, res) => {
  await syncAcpConfig();
  res.json(await acpOverview());
});
