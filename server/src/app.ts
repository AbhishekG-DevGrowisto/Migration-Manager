import cors from "cors";
import express from "express";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { apiRouter } from "./routes/index.js";

export function createApp() {
  const app = express();
  const origins = (process.env.CLIENT_ORIGIN ?? "http://localhost:5173,http://127.0.0.1:5173").split(",");
  app.use(cors({ origin: origins }));
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", apiRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
