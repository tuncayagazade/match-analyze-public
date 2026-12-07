import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { HttpError } from "../lib/http-error.js";

export function errorHandler(
  error: unknown,
  _request: Request,
  response: Response,
  _next: NextFunction
) {
  if (error instanceof ZodError) {
    response.status(400).json({
      message: "Validation failed.",
      code: "VALIDATION_FAILED",
      issues: normalizeIssues(error)
    });
    return;
  }

  if (error instanceof HttpError) {
    response.status(error.statusCode).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {})
    });
    return;
  }

  console.error(error);
  response.status(500).json({
    message: "Internal server error.",
    code: "INTERNAL_SERVER_ERROR"
  });
}

function normalizeIssues(error: ZodError) {
  const flattened = error.flatten();
  return {
    formErrors: flattened.formErrors,
    fieldErrors: Object.fromEntries(
      Object.entries(flattened.fieldErrors).map(([field, issues]) => [field, issues ?? []])
    )
  };
}
