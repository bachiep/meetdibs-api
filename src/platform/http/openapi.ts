import { RequestMethod, SetMetadata, type INestApplication, type Type } from '@nestjs/common';
import { HTTP_CODE_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import { MetadataScanner, ModulesContainer } from '@nestjs/core';
import { z } from 'zod';
import { ERROR_STATUS, type ErrorCode } from '../errors.js';
import { ACCESS, needsCompany, type AccessRule } from './access.js';
import { ZodPipe } from './zod.pipe.js';

export const ApiError = z.strictObject({
  code: z.enum(Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]]),
  message: z.string(),
  details: z.record(z.string(), z.unknown()),
  requestId: z.string(),
});

const RETURNS = Symbol('returns');
/** Required on every endpoint that answers with a body: the web app takes its types from it. */
export const Returns = (schema: z.ZodType) => SetMetadata(RETURNS, schema);

type Json = Record<string, unknown>;
interface Argument {
  data?: string;
  pipes: unknown[];
}

function toJson(schema: z.ZodType, io: 'input' | 'output'): Json {
  const json: Json = { ...z.toJSONSchema(schema, { io }) };
  delete json.$schema;
  return json;
}
const content = (schema: Json) => ({ 'application/json': { schema } });

/** Health checks answer to the server itself, not to the web app. */
const isInternal = (path: string) => path.startsWith('health');

function describeEndpoint(controller: Type, handler: object, name: string, path: string): Json {
  const inputs = Object.entries(
    (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ?? {}) as Record<string, Argument>,
  ).flatMap(([key, { data, pipes }]) => {
    const pipe = pipes.find((item): item is ZodPipe<z.ZodType> => item instanceof ZodPipe);
    return pipe
      ? [{ type: Number(key.split(':')[0]), data, schema: toJson(pipe.schema, 'input') }]
      : [];
  });
  const parameters = inputs.flatMap<Json>(({ type, data, schema }) => {
    if (type === Number(RouteParamtypes.PARAM)) {
      return [{ name: data, in: 'path', required: true, schema }];
    }
    if (type !== Number(RouteParamtypes.QUERY)) return [];
    const required = (schema.required ?? []) as string[];
    return Object.entries(schema.properties as Json).map(([field, fieldSchema]) => ({
      name: field,
      in: 'query',
      required: required.includes(field),
      schema: fieldSchema,
    }));
  });
  const rule = (Reflect.getMetadata(ACCESS, handler) ?? Reflect.getMetadata(ACCESS, controller)) as
    AccessRule | undefined;
  if (needsCompany(rule)) {
    const schema = { type: 'string', format: 'uuid' };
    parameters.push({ name: 'Company-Id', in: 'header', required: true, schema });
  }
  const body = inputs.find(({ type }) => type === Number(RouteParamtypes.BODY));

  const method = Reflect.getMetadata('method', handler) as RequestMethod;
  const status =
    (Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ??
    (method === RequestMethod.POST ? 201 : 200);
  const returns = Reflect.getMetadata(RETURNS, handler) as z.ZodType | undefined;
  if (!returns && status !== 204) throw new Error(`${path} does not declare what it @Returns`);

  return {
    ...(parameters.length > 0 && { parameters }),
    ...(body && { requestBody: { required: true, content: content(body.schema) } }),
    responses: {
      [status]: returns
        ? { description: 'OK', content: content(toJson(returns, 'output')) }
        : { description: 'Done, no content' },
      default: {
        description: 'Error',
        content: content({ $ref: '#/components/schemas/ApiError' }),
      },
    },
  };
}

/** Describes every endpoint from the same schemas that check the input, so the two cannot differ. */
export function describeApi(app: INestApplication) {
  const scanner = new MetadataScanner();
  const paths: Record<string, Record<string, Json>> = {};
  const controllers = [...app.get(ModulesContainer).values()]
    .flatMap((module) => [...module.controllers.values()])
    .map((wrapper) => wrapper.metatype as Type);
  for (const controller of controllers) {
    const prototype = controller.prototype as Record<string, object>;
    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name]!;
      const method = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const path = [controller, handler]
        .map((target) => (Reflect.getMetadata('path', target) as string).replace(/^\/$/, ''))
        .filter(Boolean)
        .join('/')
        .replace(/:(\w+)/g, '{$1}');
      if (isInternal(path)) continue;
      (paths[`/api/v1/${path}`] ??= {})[RequestMethod[method].toLowerCase()] = describeEndpoint(
        controller,
        handler,
        name,
        path,
      );
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: 'MeetDibs API', version: '1' },
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1))),
    components: { schemas: { ApiError: toJson(ApiError, 'output') } },
  };
}
