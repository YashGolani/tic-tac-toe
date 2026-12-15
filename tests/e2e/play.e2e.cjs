/* Two-player browser E2E for the React + TS app. Run: node tests/e2e/play.e2e.cjs
 *
 * Requires playwright-core + chromium (see README "Running the tests").
 * Env: BASE (default http://localhost:3000).
 */
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');

const BASE = process.env.BASE || 'http://localhost:3000';
const SHOTS = process.env.SHOTS_DIR || path.join(__dirname, '..', '..', 'docs', 'screenshots');

const log = (...a) => console.log('•', ...a);

(async () => {
  const browser = await chromium.launch();
  const errors = [];

  const newPlayer = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
    page.on('console', (m) => {
      const text = m.text();
      // Ignore expected 4xx responses (intentional invalid-move tests) logged by the browser itself.
      if (m.type() === 'error' && !/Failed to load resource/.test(text)) errors.push(`[${name}] console: ${text}`);
    });
    return { ctx, page };
  };

  const A = await newPlayer('A');
  const B = await newPlayer('B');

  // ---------- 1. Home + create ----------
  await A.page.goto(BASE);
  await A.page.waitForSelector('#view-home');
  const heroText = await A.page.textContent('.hero-title');
  assert.match(heroText, /Two players/i);
  await A.page.screenshot({ path: `${SHOTS}/01-home.png`, animations: 'disabled' });
  log('home page renders (React)');

  await A.page.click('#btn-create');
  await A.page.waitForSelector('#view-game');
  await A.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'wait');
  const roomId = (await A.page.textContent('#room-code')).trim();
  assert.match(roomId, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.ok(A.page.url().endsWith(`#/g/${roomId}`), `expected hash route, got ${A.page.url()}`);
  log('A created room', roomId, '- status:', await A.page.textContent('#status-text'));
  await A.page.screenshot({ path: `${SHOTS}/02-waiting.png`, animations: 'disabled' });

  // A seat restored in localStorage?
  const seatA = await A.page.evaluate((id) => JSON.parse(localStorage.getItem('ttt.sessions.v1'))[id], roomId);
  assert.equal(seatA.mark, 'X');
  assert.ok(seatA.token);

  // ---------- 2. B joins via invite link ----------
  await B.page.goto(`${BASE}/#/g/${roomId}`);
  await B.page.waitForSelector('#view-game');
  await B.page.waitForFunction(() => ['your', 'wait'].includes(document.querySelector('#status-banner')?.dataset.tone));
  assert.match(await B.page.textContent('#status-text'), /X is thinking|Your turn/i);

  // A's page should have live-updated to "Your turn, you are X" via WebSocket
  await A.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'your', null, { timeout: 5000 });
  assert.match(await A.page.textContent('#status-text'), /Your turn, you are X/);
  assert.equal(await A.page.getAttribute('#net-badge', 'data-state'), 'live');
  log('B joined via invite hash-link; A live-updated over WS; both see turn state');

  assert.ok(await A.page.locator('#player-x.is-turn').count() === 1);
  assert.ok(await B.page.locator('#player-o.is-you').count() === 1);
  await B.page.waitForTimeout(250);
  await B.page.screenshot({ path: `${SHOTS}/03-playing-B.png`, animations: 'disabled' });

  // ---------- 3. A moves (cell 0), B sees it live ----------
  await A.page.click('.cell[data-cell="0"]');
  await A.page.waitForFunction(() => document.querySelector('.cell[data-cell="0"]').dataset.mark === 'X');
  await B.page.waitForFunction(() => document.querySelector('.cell[data-cell="0"]').dataset.mark === 'X', null, { timeout: 5000 });
  await B.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'your');
  log('A played cell 0; B received it over WS and sees "Your turn, you are O"');

  // ---------- 4. B attempts invalid moves; errors surface as toasts ----------
  // 4a. occupied cell (cell 0): click it
  await B.page.click('.cell[data-cell="0"]');
  const toast1 = await B.page.waitForSelector('.toast-error', { timeout: 4000 });
  assert.match(await toast1.textContent(), /already taken/i);
  log('invalid move (occupied cell) →', (await toast1.textContent()).trim());
  await B.page.waitForTimeout(250);
  await B.page.screenshot({ path: `${SHOTS}/04-invalid-move-toast.png`, animations: 'disabled' });
  assert.equal(await B.page.getAttribute('.cell[data-cell="0"]', 'data-mark'), 'X');
  await B.page.waitForTimeout(400);

  // 4b. out-of-turn: A tries to move when it's O's turn.
  await A.page.click('.cell[data-cell="4"]');
  const toastA = await A.page.waitForSelector('.toast-error', { timeout: 4000 });
  assert.match(await toastA.textContent(), /O's turn/i);
  log("A's out-of-turn move →", (await toastA.textContent()).trim());
  assert.equal((await A.page.getAttribute('.cell[data-cell="4"]', 'data-mark')) ?? '', '');

  // ---------- 5. Play to an X win ----------
  await B.page.click('.cell[data-cell="3"]');
  await A.page.waitForFunction(() => document.querySelector('.cell[data-cell="3"]').dataset.mark === 'O');
  await A.page.click('.cell[data-cell="1"]');
  await B.page.waitForFunction(() => document.querySelector('.cell[data-cell="1"]').dataset.mark === 'X');
  await B.page.click('.cell[data-cell="4"]');
  await A.page.waitForFunction(() => document.querySelector('.cell[data-cell="4"]').dataset.mark === 'O');
  await A.page.waitForTimeout(300);
  await A.page.screenshot({ path: `${SHOTS}/05-midgame.png`, animations: 'disabled' });
  await A.page.click('.cell[data-cell="2"]'); // X completes the top row

  await A.page.waitForSelector('#result-overlay', { timeout: 6000 });
  await B.page.waitForSelector('#result-overlay', { timeout: 6000 });
  assert.equal(await A.page.textContent('#result-title'), 'X wins!');
  assert.equal(await B.page.textContent('#result-title'), 'X wins!');
  assert.match(await A.page.textContent('#result-sub'), /well played/i);
  assert.match(await B.page.textContent('#result-sub'), /Rematch/i);
  for (const p of [A, B]) {
    for (const c of [0, 1, 2]) assert.ok(await p.page.locator(`.cell[data-cell="${c}"].win`).count() === 1);
  }
  for (const p of [A, B]) {
    await p.page.waitForSelector('.win-strike path', { timeout: 4000 });
    assert.equal(await p.page.getAttribute('.win-strike', 'data-mark'), 'X');
  }
  log('X wins: overlay + winning cells + strike line shown on both clients');
  await A.page.waitForTimeout(250);
  await A.page.screenshot({ path: `${SHOTS}/06-result-X-wins.png`, animations: 'disabled' });
  await B.page.screenshot({ path: `${SHOTS}/07-result-B-lost.png`, animations: 'disabled' });

  // ---------- 6. Refresh recovery ----------
  await B.page.reload();
  await B.page.waitForSelector('#view-game');
  await B.page.waitForSelector('#result-overlay', { timeout: 6000 });
  assert.equal((await B.page.textContent('#room-code')).trim(), roomId);
  assert.equal(await B.page.textContent('#result-title'), 'X wins!');
  assert.equal(await B.page.getAttribute('.cell[data-cell="0"]', 'data-mark'), 'X');
  assert.equal(await B.page.getAttribute('.cell[data-cell="4"]', 'data-mark'), 'O');
  assert.equal((await B.page.getAttribute('.cell[data-cell="8"]', 'data-mark')) ?? '', '');
  assert.ok(await B.page.locator('#player-o.is-you').count() === 1, 'B still seated as O after refresh');
  log('B refresh → full state + seat + result recovered from server');

  await A.page.reload();
  await A.page.waitForSelector('#view-game');
  await A.page.waitForSelector('#result-overlay', { timeout: 6000 });
  assert.ok(await A.page.locator('#player-x.is-you').count() === 1, 'A still seated as X after refresh');
  assert.equal(await A.page.textContent('#result-title'), 'X wins!');
  log('A refresh → still X with the final board');

  // ---------- 7. Spectator third context ----------
  const C = await newPlayer('C');
  await C.page.goto(`${BASE}/#/g/${roomId}`);
  await C.page.waitForSelector('#view-game');
  await C.page.waitForFunction(() => document.querySelector('.cell[data-cell="2"]')?.dataset.mark === 'X');
  assert.equal(await C.page.textContent('#stat-you'), 'spectator');
  await C.page.waitForSelector('#result-overlay', { timeout: 6000 });
  log('spectator C sees the finished board, seated as none');
  await C.ctx.close();

  // ---------- 7b. Rematch in the SAME room (restart after finishing) ----------
  await A.page.click('#btn-rematch');
  // overlay closes, board clears, both stay in the same room
  await A.page.waitForSelector('#result-overlay', { state: 'detached', timeout: 6000 });
  await B.page.waitForSelector('#result-overlay', { state: 'detached', timeout: 6000 });
  for (const p of [A, B]) {
    assert.equal((await p.page.textContent('#room-code')).trim(), roomId, 'same room after rematch');
    await p.page.waitForFunction(() => document.querySelectorAll('.board .cell[data-mark=""]').length === 9);
    assert.equal(await p.page.textContent('#stat-round'), '2');
  }
  // round 2 starts with O (starter alternates): B is O and gets the turn
  await B.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'your');
  assert.match(await B.page.textContent('#status-text'), /Your turn, you are O/);
  await A.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'wait');
  assert.match(await A.page.textContent('#status-text'), /Opponent's turn: O is thinking/);
  const feedText = await A.page.textContent('#log');
  assert.match(feedText, /Round 2 started. O moves first/);
  log('Rematch in same room: board cleared, round 2, starter flipped to O');

  // ---------- 7c. Mid-game RESET by the opponent ----------
  await B.page.click('.cell[data-cell="4"]'); // O plays center
  await A.page.waitForFunction(() => document.querySelector('.cell[data-cell="4"]').dataset.mark === 'O');
  await A.page.waitForSelector('#btn-reset');
  await A.page.click('#btn-reset'); // X resets mid-game: must confirm first
  await A.page.waitForSelector('#confirm-overlay');
  assert.equal(await A.page.textContent('#confirm-title'), 'Reset this game?');
  await A.page.screenshot({ path: `${SHOTS}/11-reset-confirm.png`, animations: 'disabled' });
  await A.page.click('#btn-confirm-cancel'); // cancel keeps the board
  await A.page.waitForSelector('#confirm-overlay', { state: 'detached' });
  assert.equal(await A.page.getAttribute('.cell[data-cell="4"]', 'data-mark'), 'O');
  assert.equal(await A.page.textContent('#stat-round'), '2');
  log('Reset asks for confirmation; Cancel leaves the board untouched');

  await A.page.click('#btn-reset');
  await A.page.waitForSelector('#confirm-overlay');
  await A.page.click('#btn-confirm-ok'); // confirm the reset
  for (const p of [A, B]) {
    await p.page.waitForFunction(() => document.querySelectorAll('.board .cell[data-mark=""]').length === 9);
    assert.equal((await p.page.textContent('#room-code')).trim(), roomId, 'same room after reset');
    assert.equal(await p.page.textContent('#stat-round'), '3');
  }
  // round 3 starts with X again; B gets a toast that the opponent restarted
  await A.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'your');
  await B.page.waitForFunction(
    () => [...document.querySelectorAll('.toast-info')].some((t) => /Round 3/.test(t.textContent ?? '')),
    null,
    { timeout: 4000 },
  );
  log('Mid-game Reset: board cleared, round 3, opponent notified');

  // spectators have no Reset button
  const S = await newPlayer('S');
  await S.page.goto(`${BASE}/#/g/${roomId}`);
  await S.page.waitForSelector('#view-game');
  await S.page.waitForFunction(() => document.querySelector('#stat-you')?.textContent === 'spectator');
  assert.equal(await S.page.locator('#btn-reset').count(), 0);
  await S.ctx.close();

  // ---------- 8. New room → draw ----------
  await A.page.click('#btn-new');
  await A.page.waitForFunction((oldId) => {
    const t = document.querySelector('#room-code')?.textContent.trim();
    return t && t.length === 8 && t !== oldId;
  }, roomId);
  const room2 = (await A.page.textContent('#room-code')).trim();
  assert.notEqual(room2, roomId);
  assert.ok(A.page.url().endsWith(`#/g/${room2}`), 'hash route updated for new room');
  log('New game button → new room', room2);

  // B returns home via brand and joins the code on the home form
  await B.page.click('#brand');
  await B.page.waitForSelector('#view-home');
  await B.page.fill('#input-room', room2);
  await B.page.click('#btn-join');
  await B.page.waitForSelector('#view-game');
  await A.page.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'your');

  // Draw sequence: final: X O X / X O O / O X X
  const seq = [
    ['A', 0], ['B', 1], ['A', 2],
    ['B', 4], ['A', 3], ['B', 5],
    ['A', 7], ['B', 6], ['A', 8],
  ];
  for (const [who, cell] of seq) {
    const pg = who === 'A' ? A.page : B.page;
    await pg.waitForFunction(() => !document.querySelector('.board')?.classList.contains('is-locked'));
    await pg.click(`.cell[data-cell="${cell}"]`);
    await pg.waitForFunction((c) => document.querySelector(`.cell[data-cell="${c}"]`)?.dataset.mark !== '', cell);
  }
  await A.page.waitForSelector('#result-overlay', { timeout: 6000 });
  await B.page.waitForSelector('#result-overlay', { timeout: 6000 });
  assert.equal(await A.page.textContent('#result-title'), "It's a draw!");
  assert.equal(await B.page.textContent('#result-title'), "It's a draw!");
  log('draw game → "It\'s a draw!" on both clients');
  await A.page.waitForTimeout(250);
  await A.page.screenshot({ path: `${SHOTS}/08-result-draw.png`, animations: 'disabled' });

  // ---------- 9. Home: bogus inputs handled gracefully ----------
  await A.page.click('#btn-home');
  await A.page.waitForSelector('#view-home');
  await A.page.fill('#input-room', 'nonsense');
  await A.page.click('#btn-join');
  await A.page.waitForSelector('#home-error');
  assert.match(await A.page.textContent('#home-error'), /8-character room code/i);

  await A.page.fill('#input-room', 'ZZZZZZZZ');
  await A.page.click('#btn-join');
  await A.page.waitForSelector('#view-home', { timeout: 5000 });
  const toastGone = await A.page.waitForSelector('.toast-error', { timeout: 5000 });
  assert.match(await toastGone.textContent(), /does not exist|expired/i);
  log('bogus room code → toast + graceful return to home');

  // ---------- 10. Mobile viewport sanity ----------
  const M = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await M.newPage();
  await mp.goto(BASE);
  await mp.waitForSelector('#view-home');
  await mp.waitForTimeout(200);
  await mp.screenshot({ path: `${SHOTS}/09-home-mobile.png`, animations: 'disabled' });
  await mp.click('#btn-create');
  await mp.waitForSelector('#view-game');
  await mp.waitForFunction(() => document.querySelector('#status-banner')?.dataset.tone === 'wait');
  await mp.waitForFunction(() => document.querySelector('#net-badge')?.dataset.state === 'live');
  await mp.waitForTimeout(200);
  await mp.screenshot({ path: `${SHOTS}/10-game-waiting-mobile.png`, animations: 'disabled' });
  await M.close();
  log('mobile viewport renders home + game');

  await A.ctx.close(); await B.ctx.close();
  await browser.close();

  if (errors.length) {
    console.log('\nBROWSER ERRORS:\n' + errors.join('\n'));
    process.exit(1);
  }
  console.log('\nAll browser E2E checks passed ✓');
})().catch((err) => { console.error('\nE2E FAILED:', err); process.exit(1); });
