import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiInternalServerErrorResponse,
  ApiNotFoundResponse,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { z } from 'zod';

export const errorResponseSchema = z
  .object({
    statusCode: z.number().int(),
    error: z.string(),
    message: z.union([z.string(), z.array(z.string())]),
    errorCode: z.string().optional(),
    requestId: z.string().optional(),
    timestamp: z.iso.datetime(),
  })
  .meta({ id: 'ErrorResponse' });

export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export const ApiCommonErrors = () =>
  applyDecorators(
    ApiBadRequestResponse({ description: 'Validation failed', standardSchema: errorResponseSchema }),
    ApiTooManyRequestsResponse({ description: 'Rate limit exceeded', standardSchema: errorResponseSchema }),
    ApiInternalServerErrorResponse({ description: 'Unexpected error', standardSchema: errorResponseSchema }),
  );

export const ApiNotFound = (what: string) =>
  ApiNotFoundResponse({ description: `${what} not found`, standardSchema: errorResponseSchema });

export const ApiConflict = (description: string) =>
  ApiConflictResponse({ description, standardSchema: errorResponseSchema });
