// Unit tests for invite-code expiry handling (auto-reissue with a
// manual fallback), plus static regressions for the host screen
// wiring: copy buttons share one row/style, the reissue button is
// hidden in normal use, and an expired code cannot be copied.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { inviteCodeUiState, createAutoReissuer } =
  require('../src/lib/invite-code.js');

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log('ok -', name);
}

(async () => {
  await check('ui state: valid code copies, no reissue button', () => {
    assert.deepStrictEqual(
      inviteCodeUiState({ open: true, expired: false }),
      { copyEnabled: true, showReissueButton: false,
        participantLimitReached: false });
  });
  await check('ui state: expired, auto-reissue pending', () => {
    assert.deepStrictEqual(
      inviteCodeUiState({ open: true, expired: true }),
      { copyEnabled: false, showReissueButton: false,
        participantLimitReached: false });
  });
  await check('ui state: auto-reissue failed shows fallback', () => {
    assert.deepStrictEqual(
      inviteCodeUiState({
        open: true, expired: true, autoReissueFailed: true }),
      { copyEnabled: false, showReissueButton: true,
        participantLimitReached: false });
  });
  await check('ui state: no session, nothing enabled', () => {
    assert.deepStrictEqual(
      inviteCodeUiState({ open: false, expired: true,
        autoReissueFailed: true }),
      { copyEnabled: false, showReissueButton: false,
        participantLimitReached: false });
  });

  await check('ui state: participant cap shows reissue', () => {
    assert.deepStrictEqual(
      inviteCodeUiState({
        open: true, expired: false, participantLimitReached: true }),
      { copyEnabled: true, showReissueButton: true,
        participantLimitReached: true });
  });

  await check('expiry triggers one automatic replacement', async () => {
    let calls = 0;
    const auto = createAutoReissuer({
      reissue: async () => { calls++; return true; },
      isCurrent: () => true,
    });
    const session = { key: 'm:1', expired: true };
    assert.strictEqual(await auto.maybeAutoReissue(session), 'reissued');
    assert.strictEqual(await auto.maybeAutoReissue(session),
      'already-attempted');
    assert.strictEqual(calls, 1);
    // Next expiry (new code) is attempted again.
    assert.strictEqual(
      await auto.maybeAutoReissue({ key: 'm:2', expired: true }),
      'reissued');
    assert.strictEqual(calls, 2);
  });
  await check('not expired does nothing', async () => {
    const auto = createAutoReissuer({
      reissue: async () => { throw new Error('must not run'); },
      isCurrent: () => true,
    });
    assert.strictEqual(
      await auto.maybeAutoReissue({ key: 'm:1', expired: false }),
      'not-expired');
  });
  await check('failure is reported for the fallback UI', async () => {
    const auto = createAutoReissuer({
      reissue: async () => false,
      isCurrent: () => true,
    });
    assert.strictEqual(
      await auto.maybeAutoReissue({ key: 'm:1', expired: true }),
      'failed');
  });
  await check('session ended during replacement: stale, no retry',
    async () => {
      let current = true;
      const auto = createAutoReissuer({
        reissue: async () => { current = false; return true; },
        isCurrent: () => current,
      });
      assert.strictEqual(
        await auto.maybeAutoReissue({ key: 'm:1', expired: true }),
        'stale');
    });

  const root = path.join(__dirname, '..');
  const hostHtml = fs.readFileSync(
    path.join(root, 'src/host/host.html'), 'utf8');
  const hostJs = fs.readFileSync(
    path.join(root, 'src/host/host.js'), 'utf8');
  await check('three copy buttons share one row and style', () => {
    const row = hostHtml.match(
      /<div class="row copy-row">([\s\S]*?)<\/div>/);
    assert.ok(row, 'copy row exists');
    for (const id of ['copy-invite-link-button', 'copy-invite-button',
      'copy-join-code-button']) {
      assert.ok(row[1].includes('id="' + id + '"'), id + ' in row');
    }
    assert.strictEqual((row[1].match(/class="tonal"/g) || []).length, 3);
  });
  await check('reissue button starts hidden', () => {
    assert.ok(/id="reissue-code-button"[^>]*hidden/.test(hostHtml));
  });
  await check('expiry timer auto-reissues; copy guards expiry', () => {
    assert.ok(hostJs.includes('autoReissuer.maybeAutoReissue'));
    assert.ok(hostJs.includes(
      'if (!acceptance || acceptance.gate.isExpired()) return;'));
    assert.ok(hostJs.includes('inviteCodeUiState'));
  });

  console.log('invite-code-test: ' + passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
