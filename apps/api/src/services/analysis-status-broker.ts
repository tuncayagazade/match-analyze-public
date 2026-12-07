import type { Response } from "express";
import { redisChannels } from "@match-analyze/config";
import { AnalysisStatusEventSchema, type AnalysisStatusEvent } from "@match-analyze/contracts";
import { redisSubscriber } from "../lib/redis.js";

type Listener = (event: AnalysisStatusEvent) => void;

export class AnalysisStatusBroker {
  private subscribed = false;
  private listeners = new Map<string, Set<Listener>>();

  async ensureStarted() {
    if (this.subscribed) {
      return;
    }

    if (redisSubscriber.status === "wait") {
      await redisSubscriber.connect();
    }
    await redisSubscriber.subscribe(redisChannels.analysisStatus);
    redisSubscriber.on("message", (_channel, payload) => {
      let candidate: unknown;
      try {
        candidate = JSON.parse(payload);
      } catch {
        return;
      }

      const parsed = AnalysisStatusEventSchema.safeParse(candidate);
      if (!parsed.success) {
        return;
      }

      const jobListeners = this.listeners.get(parsed.data.jobId);
      if (!jobListeners) {
        return;
      }

      for (const listener of jobListeners) {
        listener(parsed.data);
      }
    });
    this.subscribed = true;
  }

  async stream(jobId: string, response: Response, initialEvent?: AnalysisStatusEvent) {
    await this.ensureStarted();

    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();

    const send = (event: string, payload: AnalysisStatusEvent) => {
      response.write(`event: ${event}\n`);
      response.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    if (initialEvent) {
      send("analysis.status", initialEvent);
    }

    const listener: Listener = (event) => {
      const eventName =
        event.state === "failed"
          ? "analysis.failed"
          : event.state === "completed" && event.progress === 100
            ? "analysis.completed"
            : "analysis.status";
      send(eventName, event);
    };

    const listeners = this.listeners.get(jobId) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(jobId, listeners);

    const heartbeat = setInterval(() => {
      response.write(":keep-alive\n\n");
    }, 15_000);

    response.on("close", () => {
      clearInterval(heartbeat);
      const current = this.listeners.get(jobId);
      current?.delete(listener);
      if (current && current.size === 0) {
        this.listeners.delete(jobId);
      }
    });
  }
}
