import { z } from 'zod';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const secretName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const label = z.string().trim().min(1).max(80);
const url = z.string().trim().min(1).max(2048);
const config = z.record(z.string().max(64), z.unknown());
const createSchema = z.object({
  type: z.string().min(1).max(200),
  label,
  url,
  allowPrivateNetwork: z.boolean().optional(),
  config: config.optional(),
  secrets: z.record(secretName, z.string().min(1).max(8192)).optional(),
}).strict();
const patchSchema = z.object({
  label: label.optional(),
  url: url.optional(),
  allowPrivateNetwork: z.boolean().optional(),
  config: config.optional(),
  secrets: z.record(secretName, z.string().min(1).max(8192).nullable()).optional(),
  enabled: z.boolean().optional(),
}).strict();

export { ID, createSchema, patchSchema };

// Keep the type argument separate so a payload can never override it.
export const ownCreateSchema = z.tuple([
  createSchema.shape.type,
  createSchema.omit({ type: true }).extend({ ownerUserId: z.string().min(1).max(200).optional() }),
]);
export const ownIdSchema = z.string().regex(ID);
export const ownUpdateSchema = z.tuple([ownIdSchema, patchSchema]);
