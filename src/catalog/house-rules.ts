import { sql } from 'kysely';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';

export const HouseRules = z.strictObject({
  /** Plain text, one rule per line. */
  content: z.string(),
  updatedAt: z.iso.datetime(),
});
export type HouseRules = z.infer<typeof HouseRules>;

export const NewHouseRules = z.strictObject({ content: z.string().trim().min(1).max(5000) });
export type NewHouseRules = z.infer<typeof NewHouseRules>;

// The migration adds the only row, and the app account can neither add nor delete one.
export async function readHouseRules(db: Queryable): Promise<HouseRules> {
  const { content, updated_at } = await db
    .selectFrom('house_rules')
    .select(['content', 'updated_at'])
    .where('id', '=', 1)
    .executeTakeFirstOrThrow();
  return { content, updatedAt: updated_at.toISOString() };
}

export async function writeHouseRules(
  db: Queryable,
  actorId: string,
  { content }: NewHouseRules,
): Promise<HouseRules> {
  const { updated_at } = await db
    .updateTable('house_rules')
    .set({ content, updated_by: actorId, updated_at: sql`now()` })
    .where('id', '=', 1)
    .returning('updated_at')
    .executeTakeFirstOrThrow();
  return { content, updatedAt: updated_at.toISOString() };
}
