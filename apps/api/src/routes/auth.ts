import { Router } from "express";
import { authCookies } from "@match-analyze/config";
import { AuthLoginSchema, AuthRegisterSchema } from "@match-analyze/contracts";
import { asyncHandler } from "../lib/async-handler.js";
import { AuthService } from "../services/auth-service.js";

const authService = new AuthService();
export const authRouter = Router();

authRouter.post(
  "/register",
  asyncHandler(async (request, response) => {
    const input = AuthRegisterSchema.parse(request.body);
    const result = await authService.register(input.email, input.password);

    response.cookie(result.accessCookie.name, result.accessCookie.value, result.accessCookie.options);
    response.cookie(result.refreshCookie.name, result.refreshCookie.value, result.refreshCookie.options);
    response.status(201).json({
      user: result.user,
      accessToken: result.accessToken
    });
  })
);

authRouter.post(
  "/login",
  asyncHandler(async (request, response) => {
    const input = AuthLoginSchema.parse(request.body);
    const result = await authService.login(input.email, input.password);

    response.cookie(result.accessCookie.name, result.accessCookie.value, result.accessCookie.options);
    response.cookie(result.refreshCookie.name, result.refreshCookie.value, result.refreshCookie.options);
    response.json({
      user: result.user,
      accessToken: result.accessToken
    });
  })
);

authRouter.post(
  "/refresh",
  asyncHandler(async (request, response) => {
    const result = await authService.refresh(request.cookies[authCookies.refreshToken] as string | undefined);

    response.cookie(result.accessCookie.name, result.accessCookie.value, result.accessCookie.options);
    response.cookie(result.refreshCookie.name, result.refreshCookie.value, result.refreshCookie.options);
    response.json({
      user: result.user,
      accessToken: result.accessToken
    });
  })
);

authRouter.post(
  "/logout",
  asyncHandler(async (request, response) => {
    await authService.logout(request.cookies[authCookies.refreshToken] as string | undefined);
    response.clearCookie(authCookies.accessToken, { path: "/api" });
    response.clearCookie(authCookies.refreshToken, { path: "/api/auth" });
    response.status(204).send();
  })
);
