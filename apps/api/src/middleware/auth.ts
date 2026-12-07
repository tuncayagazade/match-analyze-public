import type { NextFunction, Request, Response } from "express";
import { authCookies } from "@match-analyze/config";
import { HttpError } from "../lib/http-error.js";
import { verifyAccessToken } from "../lib/jwt.js";

export function requireAuth(request: Request, _response: Response, next: NextFunction) {
  const authorization = request.headers.authorization;
  const bearerToken = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : null;
  const cookieToken = request.cookies?.[authCookies.accessToken] as string | undefined;
  const token = bearerToken ?? cookieToken;

  if (!token) {
    next(new HttpError(401, "Missing access token.", "AUTH_MISSING_ACCESS_TOKEN"));
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    request.auth = {
      userId: payload.sub,
      role: payload.role
    };
    next();
  } catch {
    next(new HttpError(401, "Access token is invalid.", "AUTH_INVALID_ACCESS_TOKEN"));
  }
}

export function requireAdmin(request: Request, _response: Response, next: NextFunction) {
  if (request.auth?.role !== "admin") {
    next(new HttpError(403, "Admin access required.", "AUTH_ADMIN_REQUIRED"));
    return;
  }

  next();
}
