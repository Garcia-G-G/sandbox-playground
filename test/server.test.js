import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const ENTRY_POINT = fileURLToPath(new URL('../src/server.js', import.meta.url));
const STARTUP_TIMEOUT_MS = 10_000;

let child;

// Ask the OS for an unused port, then release it for the child to bind.
async function getFreePort() {
  const probe = createNetServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

// Resolves with the stdout line once it appears; rejects on exit or timeout.
function waitForLine(proc, expected, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout.off('data', onStdout);
      proc.stderr.off('data', onStderr);
      proc.off('exit', onExit);
    };
    const onStdout = (chunk) => {
      stdout += chunk;
      const line = stdout.split('\n').find((l) => l.trim() === expected);
      if (line !== undefined) {
        cleanup();
        resolve(line.trim());
      }
    };
    const onStderr = (chunk) => {
      stderr += chunk;
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`server exited early (code ${code}, signal ${signal}): ${stderr}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for "${expected}"; stdout: ${stdout}; stderr: ${stderr}`));
    }, timeoutMs);
    proc.stdout.setEncoding('utf8').on('data', onStdout);
    proc.stderr.setEncoding('utf8').on('data', onStderr);
    proc.on('exit', onExit);
  });
}

after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2_000);
    await exited;
    clearTimeout(timer);
  }
});

test('server entry point listens on PORT and serves GET /health', async () => {
  const port = await getFreePort();
  child = spawn(process.execPath, [ENTRY_POINT], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const line = await waitForLine(child, `Listening on port ${port}`, STARTUP_TIMEOUT_MS);
  assert.equal(line, `Listening on port ${port}`);

  const res = await fetch(`http://127.0.0.1:${port}/health`, {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});
