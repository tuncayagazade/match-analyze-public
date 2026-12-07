import { loadEnv } from "@match-analyze/config";
import { createAnalysisWorker, createOddsCaptureQueue, createOddsCaptureWorker } from "./queue.js";
import { AnalysisPipeline } from "./pipeline.js";

const env = loadEnv();
const pipeline = new AnalysisPipeline();

async function main() {
  const worker = createAnalysisWorker(async (payload) => {
    await pipeline.process(payload);
  });
  const oddsCaptureQueue = createOddsCaptureQueue();
  const oddsCaptureWorker = createOddsCaptureWorker(async (payload) => {
    await pipeline.captureScheduledOdds(payload);
  });

  worker.on("completed", (job) => {
    console.log(`Analysis job completed: ${job.id}`);
  });

  worker.on("failed", (job, error) => {
    console.error(`Analysis job failed: ${job?.id}`, error);
  });

  oddsCaptureWorker.on("completed", (job) => {
    console.log(`Odds capture job completed: ${job.id}`);
  });

  oddsCaptureWorker.on("failed", (job, error) => {
    console.error(`Odds capture job failed: ${job?.id}`, error);
  });

  if (env.ODDS_CAPTURE_ENABLED) {
    const scheduleCaptures = async () => {
      const enqueued = await pipeline.enqueueScheduledOddsCaptures(oddsCaptureQueue);
      if (enqueued > 0) {
        console.log(`Queued ${enqueued} scheduled odds capture jobs.`);
      }
    };
    scheduleCaptures().catch((error) => {
      console.error("Initial scheduled odds capture scan failed", error);
    });
    setInterval(
      () => {
        scheduleCaptures().catch((error) => {
          console.error("Scheduled odds capture scan failed", error);
        });
      },
      env.ODDS_CAPTURE_INTERVAL_SECONDS * 1000
    );
  }

  console.log("Worker started.");
}

main().catch((error) => {
  console.error("Failed to start worker", error);
  process.exit(1);
});
