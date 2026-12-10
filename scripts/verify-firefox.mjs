import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createFirefoxProvider } from '../dist/provider.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    firefox: { type: 'string' },
  },
});

function resolveFirefoxPath(explicit) {
  const direct = [explicit, process.env.MEARL_FIREFOX_PATH].filter(Boolean);
  for (const candidate of direct) {
    if (existsSync(candidate)) return candidate;
  }
  const candidates =
    process.platform === 'darwin'
      ? ['/Applications/Firefox.app/Contents/MacOS/firefox']
      : ['/usr/bin/firefox', '/usr/bin/firefox-esr', '/snap/bin/firefox'];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  if (process.platform !== 'win32') {
    for (const cmd of ['firefox', 'firefox-esr']) {
      try {
        const found = execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (found && existsSync(found)) return found;
      } catch {
        // Continue checking fallback binaries.
      }
    }
  }
  throw new Error('Firefox executable not found. Pass --firefox <path> or set MEARL_FIREFOX_PATH.');
}

async function allocateFreePort() {
  const server = createNetServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}

async function until(operation, description, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await delay(250);
  }
  throw new Error(`Timed out: ${description}`, { cause: lastError });
}

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Mearl Firefox Fixture</title></head>
<body>
  <h1>Firefox BiDi Lab</h1>
  <form id="lab-form">
    <label for="query">Search Query</label>
    <input id="query" type="text" />
    <button id="submit" type="submit">Apply</button>
  </form>
  <p id="status">idle</p>
  <script>
    document.getElementById('lab-form').addEventListener('submit', e => {
      e.preventDefault();
      document.getElementById('status').textContent = 'applied:' + document.getElementById('query').value;
    });
  </script>
</body>
</html>`;

const firefoxPath = resolveFirefoxPath(values.firefox ?? positionals[0]);
const workdir = await mkdtemp(join(tmpdir(), 'mearl-firefox-verify-'));
const profileDir = join(workdir, 'profile');
await mkdir(profileDir, { recursive: true });

const fixtureServer = createHttpServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(FIXTURE_HTML);
});

let firefoxChild;
let firefoxLog = '';
let provider;
let attachedId;

try {
  fixtureServer.listen(0, '127.0.0.1');
  await once(fixtureServer, 'listening');
  const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}/`;
  const port = await allocateFreePort();

  firefoxChild = spawn(
    firefoxPath,
    ['--headless', '--no-remote', '--profile', profileDir, '--remote-debugging-port', String(port), 'about:blank'],
    {
      env: { ...process.env, MOZ_HEADLESS: '1', MOZ_NO_REMOTE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let spawnError;
  firefoxChild.stdout.on('data', chunk => { firefoxLog = (firefoxLog + String(chunk)).slice(-4000); });
  firefoxChild.stderr.on('data', chunk => { firefoxLog = (firefoxLog + String(chunk)).slice(-4000); });
  firefoxChild.on('error', error => {
    spawnError = error;
    firefoxLog = (firefoxLog + '\n' + error.message).slice(-4000);
  });

  const browserSnapshots = [];
  provider = createFirefoxProvider(list => browserSnapshots.push(list));
  const { definition } = provider;

  const attached = await until(async () => {
    if (spawnError) throw spawnError;
    if (firefoxChild.exitCode !== null) {
      throw new Error(`Firefox exited early (${firefoxChild.exitCode}):\n${firefoxLog}`);
    }
    return definition.attach({ port }, { deadline: Date.now() + 8000 });
  }, 'Firefox BiDi attach', 30_000);
  attachedId = attached.browserId;
  assert.equal(attached.status, 'connected');

  const act = (action, data = {}) =>
    definition.handleAction({
      browserId: attachedId,
      action,
      data,
      deadline: Date.now() + 15_000,
    });

  const opened = await act('tab_open', { url: fixtureUrl });
  assert.equal(typeof opened.tabId, 'number', 'tab_open must return numeric tabId');

  const tabs = await act('tab_list');
  assert.ok(tabs.tabs.some(t => t.tabId === opened.tabId), 'tab_list must include opened tab');

  const snap = await act('page_snapshot', { tabId: opened.tabId });
  assert.ok(typeof snap.snapshot === 'string' && snap.snapshot.includes('Apply'), 'page_snapshot must render controls');

  await act('page_type', { tabId: opened.tabId, selector: '#query', text: 'bidi-ok', observe: { network: false } });
  await act('page_click', { tabId: opened.tabId, selector: '#submit', observe: { network: false } });

  const status = await act('page_eval', {
    tabId: opened.tabId,
    expression: "document.getElementById('status').textContent",
  });
  assert.equal(status.result, 'applied:bidi-ok');

  const screenshot = await act('page_screenshot', { tabId: opened.tabId });
  assert.equal(screenshot.meta.format, 'png');
  const png = Buffer.from(screenshot.data, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'screenshot must be valid PNG');

  const detached = await definition.detach({ browserId: attachedId }, { deadline: Date.now() + 10_000 });
  assert.equal(detached.detached, true);
  attachedId = undefined;

  console.log('PASS: real headless Firefox BiDi attach, tab_open, page_snapshot, page_type, page_click, page_eval, screenshot, and detach.');
} catch (error) {
  if (firefoxLog) console.error('Firefox output:\n' + firefoxLog);
  throw error;
} finally {
  if (attachedId && provider) {
    await provider.definition.detach({ browserId: attachedId }, { deadline: Date.now() + 5000 }).catch(() => {});
  }
  await provider?.stop().catch(() => {});
  if (firefoxChild?.pid && firefoxChild.exitCode === null && firefoxChild.signalCode === null) {
    const exited = once(firefoxChild, 'exit');
    firefoxChild.kill();
    const done = await Promise.race([exited.then(() => true), delay(4000, false, { ref: false })]);
    if (!done) {
      firefoxChild.kill('SIGKILL');
      await Promise.race([exited, delay(2000, undefined, { ref: false })]);
    }
  }
  fixtureServer.closeAllConnections?.();
  fixtureServer.close();
  await rm(workdir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
