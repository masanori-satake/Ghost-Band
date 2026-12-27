// Unit tests for invite-code expiry handling (auto-reissue with a
// manual fallback), plus static regressions for the host screen
// wiring: copy buttons share one row/style, the reissue button is
// hidden in normal use, and an expired code cannot be copied.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  inviteCodeUiState, createAutoReissuer,
  normalizeInviteCodeDurationMinutes, effectiveInviteExpiry,
  formatInviteRemaining,
} = require('../src/lib/invite-code.js');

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

  await check('duration setting: choices and default', () => {
    for (const minutes of [5, 10, 30, 60]) {
      assert.strictEqual(
        normalizeInviteCodeDurationMinutes(minutes), minutes);
      assert.strictEqual(
        normalizeInviteCodeDurationMinutes(String(minutes)), minutes);
    }
    // Unset / out-of-range falls back to the 5-minute default.
    assert.strictEqual(normalizeInviteCodeDurationMinutes(null), 5);
    assert.strictEqual(normalizeInviteCodeDurationMinutes(7), 5);
    assert.strictEqual(normalizeInviteCodeDurationMinutes('x'), 5);
  });
  await check('effective expiry follows the chosen duration', () => {
    const issued = 1_000_000;
    // Server honours the choice (30 min): expiry is 30 min out.
    assert.strictEqual(
      effectiveInviteExpiry(issued + 30 * 60000, issued, 30),
      issued + 30 * 60000);
    // Older endpoint (10 min) + 5-minute choice: enforced early
    // client-side, so auto-reissue fires at 5 minutes.
    assert.strictEqual(
      effectiveInviteExpiry(issued + 10 * 60000, issued, 5),
      issued + 5 * 60000);
    // Older endpoint + 60-minute choice: the server expiry wins
    // until the endpoint is redeployed (no failure).
    assert.strictEqual(
      effectiveInviteExpiry(issued + 10 * 60000, issued, 60),
      issued + 10 * 60000);
    // Missing server expiry: chosen duration from issue time.
    assert.strictEqual(
      effectiveInviteExpiry(null, issued, 10), issued + 10 * 60000);
  });

  const root = path.join(__dirname, '..');
  const hostHtml = fs.readFileSync(
    path.join(root, 'src/host/host.html'), 'utf8');
  const hostJs = fs.readFileSync(
    path.join(root, 'src/host/host.js'), 'utf8');
  await check('countdown chip text and soon threshold', () => {
    assert.deepStrictEqual(formatInviteRemaining(272000),
      { text: '残り 4:32', soon: false });
    assert.deepStrictEqual(formatInviteRemaining(30000),
      { text: '残り 0:30', soon: false });
    assert.deepStrictEqual(formatInviteRemaining(29999),
      { text: '残り 0:30', soon: true });
    assert.deepStrictEqual(formatInviteRemaining(9000),
      { text: '残り 0:09', soon: true });
    assert.deepStrictEqual(formatInviteRemaining(3600000),
      { text: '残り 60:00', soon: false });
  });
  await check('three copy buttons share one row and style', () => {
    const row = hostHtml.match(
      /<div class="invite-actions">([\s\S]*?)<details/);
    assert.ok(row, 'invite actions row exists');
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

  const popupHtml = fs.readFileSync(
    path.join(root, 'src/popup/popup.html'), 'utf8');
  const backgroundJs = fs.readFileSync(
    path.join(root, 'src/background/background.js'), 'utf8');
  await check('close-acceptance lives small in 詳細・予備', () => {
    const fold = hostHtml.slice(
      hostHtml.indexOf('id="bottom-fold"'),
      hostHtml.indexOf('id="settings-scrim"'));
    assert.ok(fold.includes('セッション情報'), 'session info inside');
    const button = /<button[^>]*id="close-acceptance-button"[^>]*>/
      .exec(fold);
    assert.ok(button, 'button inside the bottom fold');
    assert.ok(button[0].includes('small-button'),
      'small style on the button itself');
    assert.ok(fold.indexOf('セッション情報') <
      fold.indexOf('id="close-acceptance-button"'),
      'button under the session-info heading');
    const invite = hostHtml.slice(
      hostHtml.indexOf('class="invite-actions"'),
      hostHtml.indexOf('class="middle"'));
    assert.ok(!invite.includes('close-acceptance-button'),
      'not in the invite main row');
    assert.ok(hostHtml.includes('id="join-code-countdown"'),
      'countdown chip beside the code');
    assert.ok(hostJs.includes('formatInviteRemaining'));
  });
  await check('duration setting on host and popup, persisted', () => {
    for (const html of [hostHtml, popupHtml]) {
      assert.ok(html.includes('招待コードの持続期間'));
      for (const value of ['5', '10', '30', '60']) {
        assert.ok(html.includes(
          'name="invite-code-duration" value="' + value + '"'),
          'choice ' + value);
      }
    }
    assert.ok(backgroundJs.includes('inviteCodeDurationMinutes'));
    assert.ok(backgroundJs.includes("'set-invite-code-duration'"));
    assert.ok(hostJs.includes('codeTtlMinutes'));
    assert.ok(hostJs.includes('effectiveInviteExpiry'));
  });

  console.log('invite-code-test: ' + passed + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
