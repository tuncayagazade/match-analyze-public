import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import type { AuthLoginInput, AuthRegisterInput, AuthUser } from "@match-analyze/contracts";
import { ApiError, apiClient } from "../api/client";

type AuthState = {
  status: "bootstrapping" | "authenticated" | "anonymous";
  user: AuthUser | null;
  accessToken: string | null;
};

type AuthContextValue = AuthState & {
  login: (input: AuthLoginInput) => Promise<void>;
  register: (input: AuthRegisterInput) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<string>;
  runWithAccessToken: <T>(operation: (token: string) => Promise<T>) => Promise<T>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    status: "bootstrapping",
    user: null,
    accessToken: null
  });
  const accessTokenRef = useRef<string | null>(null);
  const refreshPromiseRef = useRef<Promise<string> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    accessTokenRef.current = state.accessToken;
  }, [state.accessToken]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setAuthenticated = useCallback((user: AuthUser, accessToken: string) => {
    if (!mountedRef.current) {
      return;
    }

    accessTokenRef.current = accessToken;
    setState({
      status: "authenticated",
      user,
      accessToken
    });
  }, []);

  const clearSession = useCallback(() => {
    if (!mountedRef.current) {
      return;
    }

    accessTokenRef.current = null;
    setState({
      status: "anonymous",
      user: null,
      accessToken: null
    });
  }, []);

  const refresh = useCallback(async () => {
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    const request = (async () => {
      try {
        const session = await apiClient.refresh();
        setAuthenticated(session.user, session.accessToken);
        return session.accessToken;
      } catch (error) {
        clearSession();
        throw error;
      } finally {
        refreshPromiseRef.current = null;
      }
    })();

    refreshPromiseRef.current = request;

    try {
      return await request;
    } finally {
      refreshPromiseRef.current = null;
    }
  }, [clearSession, setAuthenticated]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        await refresh();
        if (cancelled || !mountedRef.current) {
          return;
        }
      } catch {
        if (cancelled || !mountedRef.current) {
          return;
        }

        clearSession();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [clearSession, refresh]);

  const login = useCallback(
    async (input: AuthLoginInput) => {
      const session = await apiClient.login(input);
      setAuthenticated(session.user, session.accessToken);
    },
    [setAuthenticated]
  );

  const register = useCallback(
    async (input: AuthRegisterInput) => {
      const session = await apiClient.register(input);
      setAuthenticated(session.user, session.accessToken);
    },
    [setAuthenticated]
  );

  const logout = useCallback(async () => {
    try {
      await apiClient.logout();
    } finally {
      clearSession();
    }
  }, [clearSession]);

  const runWithAccessToken = useCallback(
    async <T,>(operation: (token: string) => Promise<T>) => {
      let token = accessTokenRef.current;
      if (!token) {
        token = await refresh();
      }

      try {
        return await operation(token);
      } catch (error) {
        if (error instanceof ApiError && error.statusCode === 401) {
          const refreshedToken = await refresh();
          return operation(refreshedToken);
        }

        throw error;
      }
    },
    [refresh]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      login,
      register,
      logout,
      refresh,
      runWithAccessToken
    }),
    [state, login, register, logout, refresh, runWithAccessToken]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider.");
  }

  return context;
}
