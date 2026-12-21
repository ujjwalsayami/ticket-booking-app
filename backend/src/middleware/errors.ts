import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../errors';

export const notFound: RequestHandler = (_req, res) => {
  res.status(404).json({ code: 'NOT_FOUND', message: 'Route not found', retryable: false });
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    if (err.retryAfterSeconds) res.set('Retry-After', String(err.retryAfterSeconds));
    return res.status(err.status).json({ code: err.code, message: err.message, retryable: err.retryable });
  }
  if (err instanceof ZodError) {
    const message = err.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; ');
    return res.status(422).json({ code: 'VALIDATION_ERROR', message, retryable: false });
  }
  // body-parser failures (malformed JSON, payload too large) carry a 4xx status.
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 500) {
    return res.status(422).json({ code: 'VALIDATION_ERROR', message: 'Malformed request body', retryable: false });
  }
  console.error(JSON.stringify({ level: 'error', msg: 'unhandled', error: String(err?.stack ?? err) }));
  res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Unexpected error', retryable: false });
};
