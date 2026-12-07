import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { authCookies, loadEnv } from "@match-analyze/config";
import { RefreshTokenRepository, UserRepository } from "@match-analyze/db";
import { HttpError } from "../lib/http-error.js";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../lib/jwt.js";

const env = loadEnv();

export class AuthService {
  constructor(
    private readonly users = new UserRepository(),
    private readonly refreshTokens = new RefreshTokenRepository()
  ) {}

  async register(email: string, password: string) {
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new HttpError(409, "User already exists.", "AUTH_USER_EXISTS");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await this.users.createUser(email, passwordHash, "user");
    return this.issueTokens(user.id, user.role, user.email);
  }

  async login(email: string, password: string) {
    const user = await this.users.findByEmail(email);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new HttpError(401, "Invalid credentials.", "AUTH_INVALID_CREDENTIALS");
    }

    return this.issueTokens(user.id, user.role, user.email);
  }

  async refresh(rawToken: string | undefined) {
    if (!rawToken) {
      throw new HttpError(401, "Missing refresh token.", "AUTH_MISSING_REFRESH_TOKEN");
    }

    const payload = verifyRefreshToken(rawToken);
    const tokenHash = hashToken(rawToken);
    const stored = await this.refreshTokens.findActive(tokenHash);
    if (!stored || stored.userId !== payload.sub) {
      throw new HttpError(401, "Refresh token is invalid or revoked.", "AUTH_INVALID_REFRESH_TOKEN");
    }

    await this.refreshTokens.revoke(stored.id);
    return this.issueTokens(stored.user.id, stored.user.role, stored.user.email);
  }

  async logout(rawToken: string | undefined) {
    if (!rawToken) {
      return;
    }

    const tokenHash = hashToken(rawToken);
    const stored = await this.refreshTokens.findActive(tokenHash);
    if (stored) {
      await this.refreshTokens.revoke(stored.id);
    }
  }

  private async issueTokens(userId: string, role: "user" | "admin", email: string) {
    const accessToken = signAccessToken({ sub: userId, role });
    const refreshToken = signRefreshToken({ sub: userId, role });
    const accessTokenMaxAge = env.ACCESS_TOKEN_TTL_MINUTES * 60 * 1000;
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    await this.refreshTokens.create(userId, hashToken(refreshToken), expiresAt);

    return {
      user: {
        id: userId,
        email,
        role
      },
      accessToken,
      refreshToken,
      accessCookie: {
        name: authCookies.accessToken,
        value: accessToken,
        options: {
          httpOnly: true,
          sameSite: "lax" as const,
          secure: env.NODE_ENV === "production",
          maxAge: accessTokenMaxAge,
          path: "/api"
        }
      },
      refreshCookie: {
        name: authCookies.refreshToken,
        value: refreshToken,
        options: {
          httpOnly: true,
          sameSite: "lax" as const,
          secure: env.NODE_ENV === "production",
          maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
          path: "/api/auth"
        }
      }
    };
  }
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
