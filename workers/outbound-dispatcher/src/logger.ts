import { pino } from "pino";

export const logger = pino({
  name: "outbound-dispatcher",
  level: process.env.OE_LOG_LEVEL ?? "info",
  base: { instance: process.env.OE_INSTANCE_NAME ?? "outbound-dispatcher", worker: process.env.OE_WORKER_ID },
});
export type Logger = typeof logger;
