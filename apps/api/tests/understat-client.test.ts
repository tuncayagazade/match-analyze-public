import { describe, expect, it } from "vitest";
import { parseUnderstatLeagueMetrics } from "../src/services/providers/understat-client.js";

describe("UnderstatClient", () => {
  it("parses team xG metrics from the live JSON payload shape", () => {
    const payload = {
      teams: {
        "1": {
          title: "Arsenal",
          history: [
            { xG: "1.80", xGA: "0.90" },
            { xG: "2.10", xGA: "1.10" }
          ]
        },
        "2": {
          title: "Liverpool",
          history: [
            { xG: "2.00", xGA: "0.80" },
            { xG: "1.60", xGA: "1.20" }
          ]
        }
      }
    };

    expect(parseUnderstatLeagueMetrics(payload)).toEqual([
      {
        teamName: "Arsenal",
        matches: 2,
        xgFor: 1.95,
        xgAgainst: 1
      },
      {
        teamName: "Liverpool",
        matches: 2,
        xgFor: 1.8,
        xgAgainst: 1
      }
    ]);
  });

  it("still parses legacy embedded teamsData payloads", () => {
    const html = `
      <html>
        <body>
          <script>
            var teamsData = JSON.parse('{"1":{"title":"Arsenal","history":[{"xG":"1.80","xGA":"0.90"},{"xG":"2.10","xGA":"1.10"}]}}');
          </script>
        </body>
      </html>
    `;

    expect(parseUnderstatLeagueMetrics(html)).toEqual([
      {
        teamName: "Arsenal",
        matches: 2,
        xgFor: 1.95,
        xgAgainst: 1
      }
    ]);
  });
});
