/* Fallback E2E: WebSockets blocked → polling keeps both players in sync.
 * Run: node tests/e2e/fallback.e2e.cjs  (server must be running; BASE env overrides origin)
 */
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

const BASE = process.env.BASE || 'http://localhost:3000';

(async () => {
  const browser = await chromium.launch();
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // Simulate a network that blocks WebSockets.
  for (const ctx of [ctxA, ctxB]) {
    await ctx.addInitScript(() => {
      window.WebSocket = function () { throw new Error('WS blocked by test'); };
    });
  }

  await pageA.goto(BASE);
  await pageA.waitForSelector('#view-home');
  await pageA.click('#btn-create');
  await pageA.waitForSelector('#view-game');
  const roomId = (await pageA.textContent('#room-code')).trim();
  await pageA.waitForFunction(() => document.querySelector('#net-badge')?.dataset.state === 'offline');

  await pageB.goto(`${BASE}/#/g/${roomId}`);
  await pageB.waitForSelector('#view-game');
  await pageB.waitForFunction(
    () => document.querySelector('#player-o')?.classList.contains('is-you'),
    null,
    { timeout: 8000 },
  );

  // A (no WS) should learn about B's arrival via POLLING (2s interval)
  await pageA.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'your', null, { timeout: 8000 });
  assert.equal(await pageA.getAttribute('#net-badge', 'data-state'), 'offline');
  console.log('• WS blocked: A learned of B joining via polling; badge = offline (polling)');

  // A (X) moves; B should see it via polling within ~2-4s
  await pageA.click('.cell[data-cell="4"]');
  await pageB.waitForFunction(() => document.querySelector('.cell[data-cell="4"]')?.dataset.mark === 'X', null, { timeout: 8000 });
  assert.equal(await pageB.getAttribute('#net-badge', 'data-state'), 'offline');
  console.log('• WS blocked: A moved cell 4 → B saw it via polling');

  await ctxA.close(); await ctxB.close();
  await browser.close();
  console.log('Fallback E2E OK ✓');
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
