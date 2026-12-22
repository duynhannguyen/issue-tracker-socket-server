import { createServer } from "./app.js";

const {
  PORT = 3001,
  SOCKET_SECRET,
  CLIENT_ORIGINS = "http://localhost:3000,https://issue-tracker-rose.vercel.app",
} = process.env;

if (!SOCKET_SECRET || SOCKET_SECRET.length < 32) {
  console.error("SOCKET_SECRET must be set to at least 32 characters.");
  process.exit(1);
}

const { httpServer } = createServer({
  secret: SOCKET_SECRET,
  origins: CLIENT_ORIGINS.split(",").map((origin) => origin.trim()),
});

httpServer.listen(PORT, () => {
  console.log(`Socket server is listening on port ${PORT}`);
});
