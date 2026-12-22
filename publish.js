const ROOM = /^(group:\d+|user:.+)$/;
const EVENTS = ["changed", "notified"];

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isMessage = (message) =>
  isObject(message) &&
  typeof message.room === "string" &&
  ROOM.test(message.room) &&
  EVENTS.includes(message.event) &&
  isObject(message.data);

const isUserId = (value) => typeof value === "string" && value !== "";

// Returns null if any part of the body is wrong, so nothing is half sent.
export function parsePublish(body) {
  if (!isObject(body)) return null;

  const { messages = [], reconnectUsers = [] } = body;
  if (!Array.isArray(messages) || !messages.every(isMessage)) return null;
  if (!Array.isArray(reconnectUsers) || !reconnectUsers.every(isUserId)) {
    return null;
  }
  return { messages, reconnectUsers };
}

// Messages go first, so that a user who is dropped still gets them.
export function applyPublish(io, { messages, reconnectUsers }) {
  for (const { room, event, data } of messages) {
    io.to(room).emit(event, data);
  }
  for (const userId of reconnectUsers) {
    io.in(`user:${userId}`).disconnectSockets(true);
  }
}
