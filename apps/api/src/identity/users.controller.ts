import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Database } from '../platform/database/database.js';
import { Access, ROLES, type Role } from '../platform/http/access.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { SignedInUser } from './access.guard.js';
import { replaceRoles } from './roles.js';
import type { CurrentUser } from './sessions.js';
import { listUsers } from './users.js';

const ListQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const RolesInput = z.strictObject({
  roles: z
    .array(z.enum(ROLES))
    .min(1)
    .refine((roles) => new Set(roles).size === roles.length),
});

@Controller('users')
@Access(['ADMIN'])
export class UsersController {
  constructor(private readonly db: Database) {}

  @Get()
  list(@Query(new ZodPipe(ListQuery)) query: z.infer<typeof ListQuery>) {
    return listUsers(this.db, query);
  }

  @Put(':id/roles')
  async setRoles(
    @Param('id', new ZodPipe(z.uuid())) userId: string,
    @Body(new ZodPipe(RolesInput)) input: z.infer<typeof RolesInput>,
    @SignedInUser() actor: CurrentUser,
  ): Promise<{ roles: Role[] }> {
    const roles = await replaceRoles(this.db, { actorId: actor.id, userId, roles: input.roles });
    return { roles };
  }
}
