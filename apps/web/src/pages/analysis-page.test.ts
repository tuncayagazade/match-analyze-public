import { describe, expect, it } from "vitest";
import type { AnalysisStatusEvent } from "@match-analyze/contracts";
import {
  selectVisibleAnalysisStatus,
  shouldHydrateCompletedAnalysis
} from "./analysis-page";

function buildStatus(
  overrides: Partial<AnalysisStatusEvent> = {}
): AnalysisStatusEvent {
  return {
    jobId: "job-1",
    stage: "compile",
    state: "running",
    progress: 97,
    message: "Compiling final analysis payload.",
    updatedAt: "2026-04-08T18:00:00.000Z",
    warnings: [],
    ...overrides
  };
}

describe("analysis page status selection", () => {
  it("ignores a stale live status from a different job", () => {
    const staleLiveStatus = buildStatus({
      jobId: "job-old",
      state: "completed",
      progress: 100,
      message: "Analysis completed."
    });
    const currentStatus = buildStatus({
      jobId: "job-new",
      state: "running",
      progress: 68,
      stage: "historical",
      message: "Querying historical similarity set."
    });

    expect(
      selectVisibleAnalysisStatus("job-new", staleLiveStatus, currentStatus)
    ).toEqual(currentStatus);
  });

  it("hydrates results only for a fully completed current job", () => {
    expect(
      shouldHydrateCompletedAnalysis(
        buildStatus({
          state: "completed",
          progress: 100,
          message: "Analysis completed."
        })
      )
    ).toBe(true);

    expect(
      shouldHydrateCompletedAnalysis(
        buildStatus({
          state: "completed",
          progress: 97
        })
      )
    ).toBe(false);

    expect(
      shouldHydrateCompletedAnalysis(
        buildStatus({
          state: "running",
          progress: 100
        })
      )
    ).toBe(false);
  });
});
