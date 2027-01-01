import { Controller, Get, RequestMethod, type Type } from '@nestjs/common';
import { MetadataScanner, ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACCESS, Access } from '../../src/platform/http/access.js';
import { api, startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';

@Controller('probe')
class ProbeController {
  @Get('undeclared')
  undeclared() {
    return 'reached';
  }

  @Get('organizer')
  @Access(['ORGANIZER', 'ADMIN'])
  organizer() {
    return 'reached';
  }
}

/** Every endpoint and who may call it. A new endpoint must be added here on purpose. */
const EXPECTED = {
  'GET health/live': 'PUBLIC',
  'GET health/ready': 'PUBLIC',
  'POST auth/login': 'PUBLIC',
  'POST auth/logout': 'PUBLIC',
  'POST auth/logout-all': 'ACCOUNT',
  'POST auth/forgot-password': 'PUBLIC',
  'POST auth/reset-password': 'PUBLIC',
  'POST auth/invitation': 'PUBLIC',
  'POST auth/accept-invitation': 'PUBLIC',
  'POST me/accept-invitation': 'ACCOUNT',
  'PATCH auth/me': 'SIGNED_IN',
  'GET departments': ['ADMIN'],
  'GET users/search': ['ORGANIZER', 'ADMIN'],
  'GET meetings/unanswered': 'SIGNED_IN',
  'POST meetings/:id/participants': ['ORGANIZER', 'ADMIN'],
  'DELETE meetings/:id/participants/:userId': ['ORGANIZER', 'ADMIN'],
  'PUT meetings/:id/response': 'SIGNED_IN',
  'PATCH users/:id': ['ADMIN'],
  'PUT users/:id/status': ['ADMIN'],
  'GET users/:id/upcoming-bookings': ['ADMIN'],
  'GET invitations': ['ADMIN'],
  'POST invitations': ['ADMIN'],
  'POST invitations/:id/resend': ['ADMIN'],
  'DELETE invitations/:id': ['ADMIN'],
  'GET me/companies': 'ACCOUNT',
  'POST me/change-password': 'ACCOUNT',
  'GET auth/me': 'SIGNED_IN',
  'GET users': ['ADMIN'],
  'PUT users/:id/roles': ['ADMIN'],
  'GET rooms': 'SIGNED_IN',
  'GET rooms/:id': 'SIGNED_IN',
  'POST rooms': ['ADMIN'],
  'PATCH rooms/:id': ['ADMIN'],
  'GET equipment-types': 'SIGNED_IN',
  'PATCH equipment-types/:id': ['ADMIN'],
  'GET house-rules': 'SIGNED_IN',
  'PUT house-rules': ['ADMIN'],
  'GET equipment': 'SIGNED_IN',
  'POST equipment': ['ADMIN'],
  'PATCH equipment/:id': ['ADMIN'],
  'GET rooms/availability': 'SIGNED_IN',
  'GET equipment/availability': 'SIGNED_IN',
  'GET rooms/schedule': 'SIGNED_IN',
  'GET meetings': 'SIGNED_IN',
  'GET meetings/:id': 'SIGNED_IN',
  'GET rooms/:id/upcoming-bookings': ['ADMIN'],
  'PUT rooms/:id/status': ['ADMIN'],
  'GET equipment/:id/upcoming-bookings': ['ADMIN'],
  'PUT equipment/:id/status': ['ADMIN'],
  'PUT equipment/:id/room': ['ADMIN'],
  'POST meetings': ['ORGANIZER', 'ADMIN'],
  'PATCH meetings/:id': ['ORGANIZER', 'ADMIN'],
  'POST meetings/:id/cancel': ['ORGANIZER', 'ADMIN'],
  'PUT meetings/:id/organizer': ['ADMIN'],
  'GET cancel-reasons': 'SIGNED_IN',
  'GET rooms/:id/check-in-code': ['ADMIN'],
  'POST rooms/:id/check-in-code': ['ADMIN'],
  'POST rooms/:id/check-in': 'SIGNED_IN',
  'POST meetings/:id/check-out': 'SIGNED_IN',
};

describe('US-20 who may call what', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;

  beforeAll(async () => {
    running = await startApp({ controllers: [ProbeController] });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });

  const signInAs = async (...roles: Role[]) => {
    const { email } = await owner.addUser({ roles });
    const response = await api(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return response.get('Set-Cookie')![0]!.split(';')[0]!;
  };
  const get = async (path: string, cookie = '') =>
    (await api(running.server).get(`/api/v1/${path}`).set('Cookie', cookie)).status;

  it('lists every endpoint with its declared access', () => {
    const found: Record<string, unknown> = {};
    const scanner = new MetadataScanner();
    const controllers = [...running.app.get(ModulesContainer).values()]
      .flatMap((module) => [...module.controllers.values()])
      .map((wrapper) => wrapper.metatype as Type)
      .filter((controller) => controller !== ProbeController);
    for (const controller of controllers) {
      const prototype = controller.prototype as Record<string, object>;
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[name]!;
        const method = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
        if (method === undefined) continue;
        const path = [controller, handler]
          .map((target) => (Reflect.getMetadata('path', target) as string).replace(/^\/$/, ''))
          .filter(Boolean)
          .join('/');
        found[`${RequestMethod[method]} ${path}`] =
          Reflect.getMetadata(ACCESS, handler) ?? Reflect.getMetadata(ACCESS, controller);
      }
    }
    expect(found).toEqual(EXPECTED);
  });

  it('closes an endpoint that forgot to declare its access, even to administrators', async () => {
    expect(await get('probe/undeclared')).toBe(401);
    expect(await get('probe/undeclared', await signInAs('ADMIN'))).toBe(403);
  });

  it('AC-US20-03 checks the role on the server', async () => {
    expect(await get('probe/organizer')).toBe(401);
    expect(await get('probe/organizer', await signInAs())).toBe(403);
    expect(await get('probe/organizer', await signInAs('PARTICIPANT'))).toBe(403);
    expect(await get('probe/organizer', await signInAs('PARTICIPANT', 'ORGANIZER'))).toBe(200);
    expect(await get('users', await signInAs('ORGANIZER'))).toBe(403);
  });
});
