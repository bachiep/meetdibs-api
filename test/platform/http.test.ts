import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../../src/platform/errors.js';
import { Access } from '../../src/platform/http/access.js';
import { ZodPipe } from '../../src/platform/http/zod.pipe.js';
import { startApp, WEB } from '../support/app.js';

const Echo = z.strictObject({ name: z.string().min(1), size: z.number().int().optional() });

@Access('PUBLIC')
@Controller('probe')
class ProbeController {
  @Post()
  echo(@Body(new ZodPipe(Echo)) body: z.infer<typeof Echo>) {
    return body;
  }

  @Get('item/:id')
  item(@Param('id') id: string) {
    return id;
  }

  @Get('crash')
  crash() {
    throw new Error('secret detail from the inside');
  }

  @Get('taken')
  taken() {
    throw new AppError('ROOM_UNAVAILABLE', 'Phòng vừa có người đặt.', { roomId: 'r1' });
  }
}

describe('HTTP conventions', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  beforeAll(async () => {
    running = await startApp({ controllers: [ProbeController] });
  });
  afterAll(() => running.stop());

  const post = (body: string | object) =>
    request(running.server)
      .post('/api/v1/probe')
      .set({ 'Content-Type': 'application/json', Origin: WEB })
      .send(body);

  const expectError = (response: request.Response, status: number, code: string) => {
    expect(response.status).toBe(status);
    expect(response.body).toEqual({
      code,
      message: expect.any(String) as string,
      details: expect.any(Object) as object,
      requestId: response.headers['x-request-id'],
    });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  };

  it('passes valid input through', async () => {
    const response = await post({ name: 'A', size: 2 });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ name: 'A', size: 2 });
  });

  it('says which fields are wrong', async () => {
    const response = await post({ name: '', size: 1.5 });
    expectError(response, 400, 'VALIDATION_FAILED');
    expect(response.body).toMatchObject({
      details: { fields: [{ path: 'name' }, { path: 'size' }] },
    });
  });

  it('rejects unknown fields', async () => {
    const response = await post({ name: 'A', role: 'ADMIN' });
    expectError(response, 400, 'VALIDATION_FAILED');
    expect(response.body).toMatchObject({ details: { fields: [{ path: 'role' }] } });
  });

  it('rejects the null character, which PostgreSQL cannot store', async () => {
    const response = await post({ name: 'A\0B' });
    expectError(response, 400, 'VALIDATION_FAILED');
    expect(response.body).toMatchObject({ details: { fields: [{ path: 'name' }] } });
    // The same six characters typed as text are fine.
    expect((await post({ name: 'A\\u0000B' })).status).toBe(201);
  });

  it('answers 400 to an address that cannot be decoded', async () => {
    const response = await request(running.server).get('/api/v1/probe/item/%E0%A4%A');
    expectError(response, 400, 'VALIDATION_FAILED');
  });

  it.each([
    ['broken JSON', '{"name":'],
    ['a missing body', ''],
    ['an oversized body', { name: 'x'.repeat(200_000) }],
  ])('answers 400 to %s', async (_, body) => {
    expectError(await post(body), 400, 'VALIDATION_FAILED');
  });

  it('answers 404 to an unknown address', async () => {
    expectError(await request(running.server).get('/api/v1/nothing'), 404, 'NOT_FOUND');
  });

  it('returns business errors with their own code and details', async () => {
    const response = await request(running.server).get('/api/v1/probe/taken');
    expectError(response, 409, 'ROOM_UNAVAILABLE');
    expect(response.body).toMatchObject({
      message: 'Phòng vừa có người đặt.',
      details: { roomId: 'r1' },
    });
  });

  it('hides unexpected errors from the caller and logs them with the request id', async () => {
    const response = await request(running.server).get('/api/v1/probe/crash');
    expectError(response, 500, 'INTERNAL_ERROR');
    expect(response.text).not.toMatch(/secret detail|\.ts|at /);
    const logged = running.logger.lines.find((line) => line.includes('secret detail'));
    expect(logged).toContain(response.headers['x-request-id']);
  });

  it('logs each request without query, cookies or body', async () => {
    const response = await request(running.server)
      .post('/api/v1/probe?email=an@example.test')
      .set({ Cookie: 'session=cookie-secret', Origin: WEB })
      .send({ name: 'body-secret' });
    await expect
      .poll(() => running.logger.lines.some((l) => l.includes(response.headers['x-request-id']!)))
      .toBe(true);
    const all = running.logger.lines.join('\n');
    expect(all).toContain('/api/v1/probe');
    expect(all).not.toMatch(/an@example\.test|cookie-secret|body-secret/);
  });
});
