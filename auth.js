import { jwtVerify } from "jose";

// Returns the payload, or throws if the token cannot be trusted.
export async function verifyToken(token, secret, audience) {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key, {
    algorithms: ["HS256"],
    audience,
    requiredClaims: ["exp"],
    clockTolerance: 10, // seconds
  });
  return payload;
}
