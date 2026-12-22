import { createServer as createHttpServer } from "node:http";
import express from "express";
import { Server } from "socket.io";
import { verifyToken } from "./auth.js";
import { applyPublish, parsePublish } from "./publish.js";

// Builds the server without listening, so tests can pick their own port.
export function createServer({
  secret,
  origins,
  maxConnectionMs = 30 * 60 * 1000,
}) {
  const app = express();
  const httpServer = createHttpServer(app);
  const io = new Server(httpServer, {
    cors: { origin: origins },
    maxHttpBufferSize: 1e4, // browsers have nothing to send us
  });

  io.use(async (socket, next) => {
    try {
      const { token } = socket.handshake.auth;
      const { sub, groups } = await verifyToken(token, secret, "browser");
      if (typeof sub !== "string" || !sub || !Array.isArray(groups)) {
        throw new Error("missing claims");
      }
      socket.data = { sub, groups };
      next();
    } catch {
      // One message for every reason, so a caller learns nothing from it.
      next(new Error("unauthorized"));
    }
  });

  // The server picks the rooms and listens to no events from the browser.
  io.on("connection", (socket) => {
    const { sub, groups } = socket.data;
    socket.join([`user:${sub}`, ...groups.map((id) => `group:${id}`)]);

    // Forces a new token, in case a request to disconnect this user was lost.
    const timer = setTimeout(() => socket.disconnect(true), maxConnectionMs);
    socket.on("disconnect", () => clearTimeout(timer));
  });

  app.get("/health", (req, res) => res.sendStatus(200));

  async function requirePublishToken(req, res, next) {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    try {
      await verifyToken(token, secret, "publish");
    } catch {
      return res.sendStatus(401);
    }
    next();
  }

  // The token is checked before the body is read.
  app.post(
    "/publish",
    requirePublishToken,
    express.json({ limit: "100kb" }),
    (req, res) => {
      // express.json skips other content types and would leave an empty body.
      const publish = req.is("application/json") && parsePublish(req.body);
      if (!publish) return res.sendStatus(400);

      applyPublish(io, publish);
      res.sendStatus(204);
    },
  );

  // Answers with the status alone: Express would otherwise send a stack trace.
  app.use((error, req, res, next) => {
    const status = error.status ?? 500;
    if (status === 500) console.error(error);
    res.sendStatus(status);
  });

  return { httpServer, io };
}
