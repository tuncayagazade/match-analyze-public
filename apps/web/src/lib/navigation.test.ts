import { describe, expect, it } from "vitest";
import {
  buildAdminPath,
  buildAnalysisArchivePath,
  buildAnalysisPath,
  buildLoginRedirect,
  buildMatchAnalyzeIntentPath,
  buildMatchPath,
  resolveRedirectTarget
} from "./navigation";

describe("navigation helpers", () => {
  it("builds match and analysis paths", () => {
    expect(buildAdminPath()).toBe("/admin");
    expect(buildAnalysisArchivePath()).toBe("/analyses");
    expect(buildMatchPath("api-football:123")).toBe("/matches/api-football%3A123");
    expect(buildMatchAnalyzeIntentPath("api-football:123")).toBe(
      "/matches/api-football%3A123?autoAnalyze=1"
    );
    expect(buildAnalysisPath("job-42")).toBe("/analysis/job-42");
  });

  it("builds redirect URLs", () => {
    expect(buildLoginRedirect("/matches/api-football%3A123?autoAnalyze=1")).toBe(
      "/login?redirect=%2Fmatches%2Fapi-football%253A123%3FautoAnalyze%3D1"
    );
  });

  it("rejects unsafe redirect targets", () => {
    expect(resolveRedirectTarget("?redirect=%2Fanalysis%2Fjob-42")).toBe("/analysis/job-42");
    expect(resolveRedirectTarget("?redirect=%2F%2Fevil.example")).toBe("/");
    expect(resolveRedirectTarget("?redirect=https%3A%2F%2Fevil.example")).toBe("/");
  });
});
