import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Database } from '../platform/database/database.js';
import { Access, ROLES, type Role } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { PageQuery } from '../platform/http/page.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { CompanyDb, SignedInUser } from './access.guard.js';
import { replaceRoles } from './roles.js';
import type { CurrentUser } from './sessions.js';
import { listUsers, UserList } from './users.js';

const RolesInput = z.strictObject({
  roles: z
    .array(z.enum(ROLES))
    .min(1)
    .refine((roles) => new Set(roles).size === roles.length),
});

const RolesResult = z.strictObject({ roles: z.array(z.enum(ROLES)) });

@Controller('users')
@Access(['ADMIN'])
export class UsersController {
  @Get()
  @Returns(UserList)
  list(@CompanyDb() db: Database, @Query(new ZodPipe(PageQuery)) query: PageQuery) {
    return listUsers(db, query);
  }

  @Put(':id/roles')
  @Returns(RolesResult)
  async setRoles(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) userId: string,
    @Body(new ZodPipe(RolesInput)) input: z.infer<typeof RolesInput>,
    @SignedInUser() actor: CurrentUser,
  ): Promise<{ roles: Role[] }> {
    const roles = await replaceRoles(db, { actorId: actor.id, userId, roles: input.roles });
    return { roles };
  }
}
