import { loadEnv } from "@match-analyze/config";
import { createApp } from "./app.js";
import { DemoBetService } from "./services/demo-bet-service.js";

const env = loadEnv();
const app = createApp();
const demoBetService = new DemoBetService();
const DEMO_BET_SETTLEMENT_INTERVAL_MS = 60 * 60 * 1000;

async function main() {
  app.listen(env.API_PORT, () => {
    console.log(`API listening on port ${env.API_PORT}`);
    void settleDemoBets("startup");
    const interval = setInterval(() => {
      void settleDemoBets("interval");
    }, DEMO_BET_SETTLEMENT_INTERVAL_MS);
    interval.unref?.();
  });
}

async function settleDemoBets(reason: "startup" | "interval") {
  try {
    const result = await demoBetService.settlePendingBets();
    if (result.settledBets.length > 0) {
      console.log(`Demo bet ${reason} settlement handled ${result.settledBets.length} bet(s).`);
    }
  } catch (error) {
    console.error(`Demo bet ${reason} settlement failed`, error);
  }
}

main().catch((error) => {
  console.error("Failed to start API", error);
  process.exit(1);
});
