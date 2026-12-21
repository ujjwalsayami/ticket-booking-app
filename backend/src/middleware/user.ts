import type { RequestHandler } from 'express';
import { validationError } from '../errors';

// Users are mocked: the caller states who they are via X-User-Id. No auth by design
// (assignment: "Auth: no need"). This header is the only channel for identity.
const USER_ID = /^[A-Za-z0-9_.-]{1,64}$/;

export const requireUser: RequestHandler = (req, res, next) => {
  const id = req.header('X-User-Id');
  if (!id || !USER_ID.test(id)) {
    return next(validationError('X-User-Id header is required (1-64 chars: letters, digits, _ . -)'));
  }
  res.locals.userId = id;
  next();
};
