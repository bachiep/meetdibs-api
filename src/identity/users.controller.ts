import { Body, Controller, Get, Param, Patch, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../platform/clock.js';
import type { Database } from '../platform/database/database.js';
import { Access, ROLES, type Role } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { CompanyDb, SignedInUser } from './access.guard.js';
import { replaceRoles } from './roles.js';
import type { CurrentUser } from './sessions.js';
import {
  changePerson,
  listUsers,
  NewPersonStatus,
  PeopleFound,
  PeopleSearch,
  Person,
  PersonChange,
  searchPeople,
  setPersonStatus,
  UserList,
  UserQuery,
} from './users.js';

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
  constructor(private readonly clock: Clock) {}

  @Get()
  @Returns(UserList)
  list(@CompanyDb() db: Database, @Query(new ZodPipe(UserQuery)) query: UserQuery) {
    return listUsers(db, query);
  }

  @Get('search')
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(PeopleFound)
  search(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(PeopleSearch)) query: z.infer<typeof PeopleSearch>,
  ) {
    return searchPeople(db, query);
  }

  @Patch(':id')
  @Returns(Person)
  change(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(PersonChange)) input: PersonChange,
  ) {
    return changePerson(db, this.clock.now(), id, input);
  }

  @Put(':id/status')
  @Returns(Person)
  setStatus(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewPersonStatus)) input: NewPersonStatus,
    @SignedInUser() actor: CurrentUser,
  ) {
    return setPersonStatus(db, this.clock.now(), actor.id, id, input);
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
