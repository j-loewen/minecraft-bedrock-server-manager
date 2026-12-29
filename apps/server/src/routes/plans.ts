import type { FastifyInstance } from 'fastify';
import { PLAN_MAX_BYTES, pictureNameSchema, setPlansSchema } from '@bedrock/shared';
import type { PlanService } from '../bedrock/plans';
import { parse } from '../lib/errors';
import { uploadBody } from '../lib/upload';
import { requirePermission } from '../plugins/auth';
import { logActivity } from '../services/activity';

type World = { Params: { name: string } };
type Plan = { Params: { name: string; id: string } };

/** Builds that players see as a preview in the world. Part of the permission for worlds. */
export async function planRoutes(app: FastifyInstance, { plans }: { plans: PlanService }) {
  app.get<World>('/api/worlds/:name/plans', async (req) => {
    requirePermission(req, 'worlds');
    return plans.read(req.params.name);
  });

  app.put<World>('/api/worlds/:name/plans', async (req) => {
    requirePermission(req, 'worlds');
    const { name } = req.params;
    const { on } = parse(setPlansSchema, req.body);
    if (await plans.setOn(name, on)) logActivity(req, on ? 'plans_on' : 'plans_off', { name });
    return plans.read(name);
  });

  app.post<World>('/api/worlds/:name/plans/upload', async (req, reply) => {
    requirePermission(req, 'worlds');
    const { name: plan } = parse(pictureNameSchema, req.query);
    const { name } = req.params;
    await plans.add(name, plan, uploadBody(req, PLAN_MAX_BYTES));
    logActivity(req, 'plan_added', { name, plan });
    return reply.code(201).send(plans.read(name));
  });

  app.get<Plan>('/api/worlds/:name/plans/:id/contents', async (req) => {
    requirePermission(req, 'worlds');
    return plans.contents(req.params.name, Number(req.params.id));
  });

  app.patch<Plan>('/api/worlds/:name/plans/:id', async (req) => {
    requirePermission(req, 'worlds');
    const { name, id } = req.params;
    const { name: plan } = parse(pictureNameSchema, req.body);
    await plans.rename(name, Number(id), plan);
    logActivity(req, 'plan_renamed', { name, plan });
    return plans.read(name);
  });

  app.delete<Plan>('/api/worlds/:name/plans/:id', async (req) => {
    requirePermission(req, 'worlds');
    const { name, id } = req.params;
    logActivity(req, 'plan_deleted', { name, plan: await plans.remove(name, Number(id)) });
    return plans.read(name);
  });
}
