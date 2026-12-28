import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

test("API health endpoint responds successfully", async () => {
  const port = 18123;
  const server = spawn(process.execPath, ["backend/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "test",
      MONGO_URI: "mongodb://127.0.0.1:27099/qr-capsule-smoke",
      JWT_SECRET: "test-only-secret",
    },
    stdio: "ignore",
  });

  try {
    let response;
    for (let attempt = 0; attempt < 150; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        response = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (response.ok) break;
      } catch {
        response = undefined;
      }
    }
    assert.ok(response?.ok, "health endpoint did not become reachable");
    assert.deepEqual(await response.json(), {
      message: "QR CAPSULE API is running",
      status: "ok",
    });
  } finally {
    server.kill("SIGTERM");
  }
});
