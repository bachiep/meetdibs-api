import { Body, Controller, Get, Post } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MyCompanies } from '../../src/identity/companies.js';
import { CurrentUser } from '../../src/identity/sessions.js';
import { UserList } from '../../src/identity/users.js';
import { Access } from '../../src/platform/http/access.js';
import { ApiError, describeApi, Returns } from '../../src/platform/http/openapi.js';
import { ZodPipe } from '../../src/platform/http/zod.pipe.js';
import { api, startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD } from '../support/people.js';

const Input = z.strictObject({ name: z.string().max(5) });

@Access('PUBLIC')
@Controller('probe')
class DescribedController {
  @Post()
  @Returns(z.strictObject({ size: z.int() }))
  create(@Body(new ZodPipe(Input)) input: z.infer<typeof Input>) {
    return { size: input.name.length };
  }
}

@Access('PUBLIC')
@Controller('forgotten')
class ForgottenController {
  @Get()
  read() {
    return 'something';
  }
}

describe('API description', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  beforeAll(async () => {
    running = await startApp();
  });
  afterAll(() => running.stop());

  it('is up to date in openapi.json (npm run openapi)', () => {
    const saved: unknown = JSON.parse(
      readFileSync(new URL('../../openapi.json', import.meta.url), 'utf8'),
    );
    expect(saved).toEqual(describeApi(running.app));
  });

  it('lists the endpoints for the web app, without health checks', () => {
    const { paths } = describeApi(running.app);
    const found = Object.entries(paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method} ${path}`),
    );
    expect(found.sort()).toEqual([
      'delete /api/v1/invitations/{id}',
      'delete /api/v1/meetings/{id}/participants/{userId}',
      'get /api/v1/auth/me',
      'get /api/v1/cancel-reasons',
      'get /api/v1/departments',
      'get /api/v1/equipment',
      'get /api/v1/equipment-types',
      'get /api/v1/equipment/availability',
      'get /api/v1/equipment/{id}/upcoming-bookings',
      'get /api/v1/house-rules',
      'get /api/v1/invitations',
      'get /api/v1/me/companies',
      'get /api/v1/meetings',
      'get /api/v1/meetings/unanswered',
      'get /api/v1/meetings/{id}',
      'get /api/v1/rooms',
      'get /api/v1/rooms/availability',
      'get /api/v1/rooms/schedule',
      'get /api/v1/rooms/{id}',
      'get /api/v1/rooms/{id}/check-in-code',
      'get /api/v1/rooms/{id}/upcoming-bookings',
      'get /api/v1/users',
      'get /api/v1/users/search',
      'get /api/v1/users/{id}/upcoming-bookings',
      'patch /api/v1/auth/me',
      'patch /api/v1/equipment-types/{id}',
      'patch /api/v1/equipment/{id}',
      'patch /api/v1/meetings/{id}',
      'patch /api/v1/rooms/{id}',
      'patch /api/v1/users/{id}',
      'post /api/v1/auth/accept-invitation',
      'post /api/v1/auth/forgot-password',
      'post /api/v1/auth/invitation',
      'post /api/v1/auth/login',
      'post /api/v1/auth/logout',
      'post /api/v1/auth/logout-all',
      'post /api/v1/auth/reset-password',
      'post /api/v1/equipment',
      'post /api/v1/invitations',
      'post /api/v1/invitations/{id}/resend',
      'post /api/v1/me/accept-invitation',
      'post /api/v1/me/change-password',
      'post /api/v1/meetings',
      'post /api/v1/meetings/{id}/cancel',
      'post /api/v1/meetings/{id}/check-out',
      'post /api/v1/meetings/{id}/participants',
      'post /api/v1/rooms',
      'post /api/v1/rooms/{id}/check-in',
      'post /api/v1/rooms/{id}/check-in-code',
      'put /api/v1/equipment/{id}/room',
      'put /api/v1/equipment/{id}/status',
      'put /api/v1/house-rules',
      'put /api/v1/meetings/{id}/organizer',
      'put /api/v1/meetings/{id}/response',
      'put /api/v1/rooms/{id}/status',
      'put /api/v1/users/{id}/roles',
      'put /api/v1/users/{id}/status',
    ]);
  });

  it('asks for the company wherever the work is done inside one', () => {
    const { paths } = describeApi(running.app);
    const without = Object.entries(paths).flatMap(([path, methods]) =>
      Object.entries(methods)
        .filter(([, endpoint]) => !JSON.stringify(endpoint.parameters ?? []).includes('Company-Id'))
        .map(([method]) => `${method} ${path}`),
    );
    expect(without.sort()).toEqual([
      'get /api/v1/me/companies',
      'post /api/v1/auth/accept-invitation',
      'post /api/v1/auth/forgot-password',
      'post /api/v1/auth/invitation',
      'post /api/v1/auth/login',
      'post /api/v1/auth/logout',
      'post /api/v1/auth/logout-all',
      'post /api/v1/auth/reset-password',
      'post /api/v1/me/accept-invitation',
      'post /api/v1/me/change-password',
    ]);
  });

  it('describes input, output and errors', async () => {
    const probe = await startApp({ controllers: [DescribedController] });
    try {
      expect(describeApi(probe.app).paths['/api/v1/probe']).toMatchObject({
        post: {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { properties: { name: { type: 'string', maxLength: 5 } } },
              },
            },
          },
          responses: {
            201: { content: { 'application/json': { schema: { required: ['size'] } } } },
            default: {
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/ApiError' } },
              },
            },
          },
        },
      });
    } finally {
      await probe.stop();
    }
  });

  it('refuses an endpoint that does not say what it returns', async () => {
    const probe = await startApp({ controllers: [ForgottenController] });
    try {
      expect(() => describeApi(probe.app)).toThrow(/forgotten/);
    } finally {
      await probe.stop();
    }
  });

  it('matches what the API really answers', async () => {
    const owner = await connectOwner(running.database.url('meetdibs_owner'));
    try {
      const { email } = await owner.addUser({ roles: ['ADMIN'] });
      const login = await api(running.server)
        .post('/api/v1/auth/login')
        .set('Origin', WEB)
        .send({ email, password: PASSWORD });
      const cookie = login.get('Set-Cookie')![0]!.split(';')[0]!;
      const get = (path: string) =>
        api(running.server).get(`/api/v1/${path}`).set('Cookie', cookie);
      MyCompanies.parse(login.body);
      MyCompanies.parse((await get('me/companies')).body);
      CurrentUser.parse((await get('auth/me')).body);
      UserList.parse((await get('users')).body);
      ApiError.parse((await get('nothing')).body);
      ApiError.parse((await get('users?page=0')).body);
    } finally {
      await owner.db.end();
    }
  });
});
