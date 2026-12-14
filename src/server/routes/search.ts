import { Router } from "express";
import { manager } from "../../session/manager.ts";

export const searchRouter = Router();

searchRouter.get("/", async (req, res, next) => {
  try {
    const query = typeof req.query.q === "string" ? req.query.q : "";
    const session = typeof req.query.session === "string" ? req.query.session : undefined;
    res.json({ query, results: await manager.search(query, 60, session) });
  } catch (err) {
    next(err);
  }
});
