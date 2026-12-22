# issue-tracker-socket-server

The realtime half of the issue tracker. The app tells this server that something
changed, and the server passes that signal to the browsers that are allowed to
hear about it. It has no database.

## Why signals carry only ids

A signal says "issue 12 in group 3 changed", never what changed. The browser
then reads the data again through the app, which checks permissions as it does
for any request. So the permission rules live in one place, and issue content
never passes through this server.

If this server is down or asleep, the app still works. Only the instant updates
are missing.

## Run it

Needs Node 22.

```bash
npm install
cp .env.example .env   # then fill in SOCKET_SECRET
npm run dev            # reads .env and restarts on changes
```

`npm start` runs it without reading `.env`, for hosts that set the variables
themselves.

## Test

```bash
npm test
```

The tests start the server on a random port and connect real socket.io clients.
They need no `.env`.

## Environment variables

| Name | Required | Default | Meaning |
|---|---|---|---|
| `SOCKET_SECRET` | yes | none | Secret shared with the app, at least 32 characters. The server exits without it. |
| `PORT` | no | `3001` | Port to listen on. |
| `CLIENT_ORIGINS` | no | `http://localhost:3000,https://issue-tracker-rose.vercel.app` | Origins allowed by CORS, separated by commas. |

To make a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Tokens

The app signs every token with `SOCKET_SECRET` (JWT, HS256, lives 60 seconds).
The `aud` claim says what a token is for, and `exp` is required.

| `aud` | Other claims | Used to |
|---|---|---|
| `browser` | `sub`: user id, `groups`: array of group ids | open a socket connection |
| `publish` | none | call `POST /publish` |

## Browser connection

```js
const socket = io(url, { auth: { token } });
```

A refused connection gets `connect_error` with the message `unauthorized`.

The server puts the socket in the rooms `user:<sub>` and `group:<id>` for each
group in the token. It listens to no events from the browser.

The server disconnects a socket after 30 minutes, or when the app asks it to
(for example after someone is removed from a group). socket.io does not
reconnect by itself after that, so the browser has to fetch a new token and
connect again.

## HTTP API

### `POST /publish`

Headers: `Authorization: Bearer <publish token>` and
`Content-Type: application/json`.

```json
{
  "messages": [
    { "room": "group:3", "event": "changed", "data": { "groupId": 3, "issueId": 12 } },
    { "room": "user:abc", "event": "notified", "data": {} }
  ],
  "reconnectUsers": ["def"]
}
```

| Field | Rule |
|---|---|
| `messages` | Optional array. `room` is `group:<number>` or `user:<id>`, `event` is `changed` or `notified`, `data` is an object. |
| `reconnectUsers` | Optional array of user ids whose connections are dropped. |

Messages are sent first, then the users are disconnected.

| Status | Meaning |
|---|---|
| `204` | Done |
| `400` | Malformed body. Nothing is sent. |
| `401` | Missing or wrong publish token |
| `413` | Body over 100 kB |

### `GET /health`

Returns `200`. Needs no token.
