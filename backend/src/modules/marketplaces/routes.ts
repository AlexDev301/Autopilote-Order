import * as groups from "./groups";
import { saveScenario } from "./templates";
import { Router } from "express";
import { z } from "zod";
import { authenticate } from "@/shared/middlewares/authenticate";
import { validate } from "@/shared/middlewares/validate";
import {
  itemIdParamsSchema as params,
  type ItemIdParams,
} from "@/shared/schemas/search.schemas";
import type { ApiKeyAuth } from "@/shared/types/express";
import * as accounts from "./accounts";

export const marketsRouter = Router();
const admin = authenticate({ allow: ["user"], roles: ["ADMIN"] });
const runner = authenticate({
  allow: ["apiKey"],
  scopes: [...accounts.scopes],
});
marketsRouter.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
marketsRouter.get("/", admin, async (_req, res) => {
  res.json(await accounts.list());
});
marketsRouter.post(
  "/groups",
  admin,
  validate({ body: groups.createGroup }),
  async (req, res) => {
    res
      .status(201)
      .json(
        await groups.saveGroup(
          req.validated.body as z.infer<typeof groups.createGroup>,
        ),
      );
  },
);
marketsRouter.put(
  "/groups/:id",
  admin,
  validate({ params, body: groups.editGroup }),
  async (req, res) => {
    res.json(
      await groups.saveGroup(
        req.validated.body as z.infer<typeof groups.editGroup>,
        (req.validated.params as ItemIdParams).id,
      ),
    );
  },
);
marketsRouter.delete(
  "/groups/:id",
  admin,
  validate({ params, query: groups.deleteGroup }),
  async (req, res) => {
    await groups.removeGroup(
      (req.validated.params as ItemIdParams).id,
      (req.validated.query as z.infer<typeof groups.deleteGroup>).previousName,
    );
    res.status(204).end();
  },
);
marketsRouter.post(
  "/",
  admin,
  validate({ body: accounts.form }),
  async (req, res) => {
    res
      .status(201)
      .json(
        await accounts.save(
          null,
          req.validated.body as z.infer<typeof accounts.form>,
        ),
      );
  },
);
marketsRouter.put(
  "/:id",
  admin,
  validate({ params, body: accounts.form }),
  async (req, res) => {
    res.json(
      await accounts.save(
        (req.validated.params as ItemIdParams).id,
        req.validated.body as z.infer<typeof accounts.form>,
      ),
    );
  },
);
marketsRouter.delete(
  "/:id",
  admin,
  validate({
    params,
    query: z.object({ revision: z.coerce.number().int().positive() }),
  }),
  async (req, res) => {
    await accounts.remove(
      (req.validated.params as ItemIdParams).id,
      (req.validated.query as { revision: number }).revision,
    );
    res.status(204).end();
  },
);
marketsRouter.post(
  "/:id/check",
  admin,
  validate({ params }),
  async (req, res) => {
    await accounts.requestCheck((req.validated.params as ItemIdParams).id);
    res.status(202).json({ queued: true });
  },
);
marketsRouter.post("/claim", runner, async (req, res) => {
  const job = await accounts.claim(
    (req.auth as ApiKeyAuth).apiKeyId,
    req.body?.supportsTemplates === true,
    req.body?.supportsBonus === true,
  );
  if (!job) {
    res.status(204).end();
    return;
  }
  res.json(job);
});
marketsRouter.post(
  "/:id/result",
  runner,
  validate({ params, body: accounts.resultSchema }),
  async (req, res) => {
    res.json(
      await accounts.report(
        (req.auth as ApiKeyAuth).apiKeyId,
        (req.validated.params as ItemIdParams).id,
        req.validated.body as z.infer<typeof accounts.resultSchema>,
      ),
    );
  },
);

marketsRouter.get(
  "/:id/template",
  admin,
  validate({ params }),
  async (req, res) => {
    res.json(
      await accounts.getScenario((req.validated.params as ItemIdParams).id),
    );
  },
);
marketsRouter.put(
  "/:id/template",
  admin,
  validate({ params, body: saveScenario }),
  async (req, res) => {
    res.json(
      await accounts.setScenario(
        (req.validated.params as ItemIdParams).id,
        req.validated.body as z.infer<typeof saveScenario>,
      ),
    );
  },
);
