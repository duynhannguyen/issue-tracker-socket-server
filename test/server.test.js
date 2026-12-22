import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { SignJWT } from "jose";
import { io as openClient } from "socket.io-client";
import { createServer } from "../app.js";

const SECRET = "test-secret-that-is-at-least-32-characters";
const OTHER_SECRET = "another-secret-that-is-at-least-32-characters";

// expiresIn is in seconds from now; null leaves the token without "exp".
function signToken(claims, { secret = SECRET, expiresIn = 60, alg = "HS256" } = {}) {
  const jwt = new SignJWT(claims).setProtectedHeader({ alg });
  if (expiresIn !== null) {
    jwt.setExpirationTime(Math.floor(Date.now() / 1000) + expiresIn);
  }
  return jwt.sign(new TextEncoder().encode(secret));
}

const browserClaims = (sub, groups) => ({ aud: "browser", sub, groups });
const publishToken = (options) => signToken({ aud: "publish" }, options);

async function startServer(t, options) {
  const { httpServer, io } = createServer({
    secret: SECRET,
    origins: ["http://localhost:3000"],
    ...options,
  });
  httpServer.listen(0);
  await once(httpServer, "listening");
  t.after(() => io.close());
  return { url: `http://localhost:${httpServer.address().port}`, io };
}

function openSocket(t, url, token) {
  const socket = openClient(url, {
    auth: { token },
    transports: ["websocket"],
    reconnection: false,
  });
  t.after(() => socket.close());
  return socket;
}

const nextEvent = (socket, event) =>
  new Promise((resolve) => socket.once(event, resolve));

const connection = (socket) =>
  new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });

// Connects a signed-in browser and records every signal it gets.
async function connect(t, url, sub, groups) {
  const socket = openSocket(t, url, await signToken(browserClaims(sub, groups)));
  socket.received = [];
  socket.onAny((event, data) => socket.received.push([event, data]));
  await connection(socket);
  return socket;
}

const refusal = (socket, name) =>
  new Promise((resolve, reject) => {
    socket.once("connect_error", resolve);
    socket.once("connect", () => reject(new Error(`the server accepted: ${name}`)));
  });

// A string body is sent as it is, so that tests can send broken JSON.
function postPublish(url, body, token, headers) {
  return fetch(`${url}/publish`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const changed = (room, data = {}) => ({ room, event: "changed", data });

test("refuses a browser without a token", async (t) => {
  const { url } = await startServer(t);
  const claims = browserClaims("ana", [1]);
  // Each token is wrong in one way only, so it tests that one check.
  const badTokens = {
    "no token": undefined,
    "another secret": await signToken(claims, { secret: OTHER_SECRET }),
    "expired a minute ago": await signToken(claims, { expiresIn: -60 }),
    "publish audience": await signToken({ ...claims, aud: "publish" }),
    "no exp": await signToken(claims, { expiresIn: null }),
    "not HS256": await signToken(claims, { alg: "HS512" }),
    "no sub": await signToken({ aud: "browser", groups: [1] }),
    "empty sub": await signToken(browserClaims("", [1])),
    "groups not an array": await signToken(browserClaims("ana", "1")),
  };

  for (const [name, token] of Object.entries(badTokens)) {
    const error = await refusal(openSocket(t, url, token), name);
    assert.equal(error.message, "unauthorized", name);
  }
});

test("accepts a browser token that expired 5 seconds ago", async (t) => {
  const { url } = await startServer(t);
  const token = await signToken(browserClaims("ana", [1]), { expiresIn: -5 });

  // The app and this server may disagree about the time by a few seconds.
  await connection(openSocket(t, url, token));
});

test("sends a group signal only to that group", async (t) => {
  const { url } = await startServer(t);
  const ana = await connect(t, url, "ana", [1]);
  const cat = await connect(t, url, "cat", [2]);
  const anaGotIt = nextEvent(ana, "changed");
  const catGotHers = nextEvent(cat, "notified");

  const data = { groupId: 1, issueId: 12 };
  await postPublish(
    url,
    {
      messages: [
        changed("group:1", data),
        { room: "user:cat", event: "notified", data: {} },
      ],
    },
    await publishToken(),
  );
  await Promise.all([anaGotIt, catGotHers]);

  assert.deepEqual(ana.received, [["changed", data]]);
  assert.deepEqual(cat.received, [["notified", {}]]);
});

test("sends a personal signal only to that person", async (t) => {
  const { url } = await startServer(t);
  const ana = await connect(t, url, "ana", [1]);
  const cat = await connect(t, url, "cat", [1]);
  const anaGotIt = nextEvent(ana, "notified");
  const catGotHers = nextEvent(cat, "changed");

  await postPublish(
    url,
    {
      messages: [
        { room: "user:ana", event: "notified", data: {} },
        changed("user:cat"),
      ],
    },
    await publishToken(),
  );
  await Promise.all([anaGotIt, catGotHers]);

  assert.deepEqual(ana.received, [["notified", {}]]);
  assert.deepEqual(cat.received, [["changed", {}]]);
});

test("ignores what browsers send", async (t) => {
  const { url, io } = await startServer(t);
  const ana = await connect(t, url, "ana", [1]);
  const cat = await connect(t, url, "cat", [1]);
  // Events arrive in order, so once "changed" is in, "new-issue" is too.
  const serverGotBoth = nextEvent(io.sockets.sockets.get(ana.id), "changed");

  ana.emit("new-issue", { title: "from a browser" });
  ana.emit("changed", { groupId: 1 });
  await serverGotBoth;
  const catGotHers = nextEvent(cat, "notified");
  await postPublish(
    url,
    { messages: [{ room: "user:cat", event: "notified", data: {} }] },
    await publishToken(),
  );
  await catGotHers;

  assert.deepEqual(cat.received, [["notified", {}]]);
});

test("disconnects a person after delivering", async (t) => {
  const { url } = await startServer(t);
  const ana = await connect(t, url, "ana", [1]);
  const cat = await connect(t, url, "cat", [1]);
  const anaDropped = nextEvent(ana, "disconnect");

  await postPublish(
    url,
    { messages: [changed("group:1")], reconnectUsers: ["ana"] },
    await publishToken(),
  );

  // "io server disconnect" tells the app that it has to reconnect itself.
  assert.equal(await anaDropped, "io server disconnect");
  assert.deepEqual(ana.received, [["changed", {}]]);
  const catGotMore = nextEvent(cat, "notified");
  await postPublish(
    url,
    { messages: [{ room: "user:cat", event: "notified", data: {} }] },
    await publishToken(),
  );
  await catGotMore;
  assert.equal(cat.connected, true);
});

test("disconnects after the maximum connection time", async (t) => {
  const { url } = await startServer(t, { maxConnectionMs: 100 });
  const ana = await connect(t, url, "ana", [1]);

  assert.equal(await nextEvent(ana, "disconnect"), "io server disconnect");
});

test("refuses publish without a publish token", async (t) => {
  const { url } = await startServer(t);
  const ana = await connect(t, url, "ana", [1]);
  const body = { messages: [changed("group:1")] };
  const badTokens = {
    "no header": undefined,
    "browser token": await signToken(browserClaims("ana", [1])),
    "another secret": await publishToken({ secret: OTHER_SECRET }),
  };

  for (const [name, token] of Object.entries(badTokens)) {
    const response = await postPublish(url, body, token);
    assert.equal(response.status, 401, name);
  }
  const bare = await postPublish(url, body, undefined, {
    authorization: await publishToken(),
  });
  assert.equal(bare.status, 401, "no Bearer prefix");
  // The token is checked before the body is read.
  assert.equal((await postPublish(url, "{")).status, 401);

  const anaGotIt = nextEvent(ana, "notified");
  await postPublish(
    url,
    { messages: [{ room: "user:ana", event: "notified", data: {} }] },
    await publishToken(),
  );
  await anaGotIt;
  assert.deepEqual(ana.received, [["notified", {}]]);
});

test("refuses a malformed publish body", async (t) => {
  const { url } = await startServer(t);
  const ana = await connect(t, url, "ana", [1]);
  const token = await publishToken();
  const good = changed("group:1");
  const badBodies = {
    "unknown room": { messages: [changed("everyone")] },
    "unknown event": { messages: [{ ...good, event: "x" }] },
    "data not an object": { messages: [{ ...good, data: 12 }] },
    "one bad message among good ones": { messages: [good, null] },
    "messages not an array": { messages: good },
    "reconnectUsers not an array": { reconnectUsers: "ana" },
    "empty user id": { messages: [good], reconnectUsers: [""] },
    "body not an object": [good],
    "broken JSON": "{",
  };

  for (const [name, body] of Object.entries(badBodies)) {
    const response = await postPublish(url, body, token);
    assert.equal(response.status, 400, name);
    assert.equal(await response.text(), "Bad Request", name);
  }
  const asText = await postPublish(url, { messages: [good] }, token, {
    "content-type": "text/plain",
  });
  assert.equal(asText.status, 400, "not sent as JSON");

  const anaGotIt = nextEvent(ana, "notified");
  await postPublish(
    url,
    { messages: [{ room: "user:ana", event: "notified", data: {} }] },
    token,
  );
  await anaGotIt;
  assert.deepEqual(ana.received, [["notified", {}]]);
});

test("publishes with 204", async (t) => {
  const { url } = await startServer(t);
  const token = await publishToken();

  const full = { messages: [changed("group:1")], reconnectUsers: ["ana"] };
  assert.equal((await postPublish(url, full, token)).status, 204);
  // Both lists are optional.
  assert.equal((await postPublish(url, {}, token)).status, 204);
});

test("answers /health with 200 without a token", async (t) => {
  const { url } = await startServer(t);

  assert.equal((await fetch(`${url}/health`)).status, 200);
});
