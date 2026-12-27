// Ghost-Band - invite-code expiry handling.
//
// While a session is running, an expired invite code is replaced
// automatically so the host never has to press a reissue button in
// normal use. The manual reissue button is only a fallback: it
// appears when the automatic replacement fails, and the copy
// buttons stay disabled until a valid code exists again, so an
// expired code can never be copied. Ending (or closing) the
// session stops the timer, and a replacement that finishes after
// the session ended is discarded as stale.
(function (global) {
  'use strict';

  // UI state for the invite section.
  //   open: a session is started (acceptance exists)
  //   expired: the current invite code has expired
  //   autoReissueFailed: the automatic replacement failed and the
  //     manual fallback button must be shown
  function inviteCodeUiState(state) {
    const open = !!(state && state.open);
    const expired = !!(state && state.expired);
    const failed = !!(state && state.autoReissueFailed);
    // The auth server refuses new joins after 32 participant
    // tokens per code, even before expiry; reissuing resets the
    // count, so the manual button also appears at the cap.
    const capped = !!(state && state.participantLimitReached);
    return {
      copyEnabled: open && !expired,
      showReissueButton: open && ((expired && failed) || capped),
      participantLimitReached: capped,
    };
  }

  // deps.reissue(session) performs the replacement and throws (or
  // returns false) on failure. deps.isCurrent(session) tells
  // whether the session that expired is still the live one.
  function createAutoReissuer(deps) {
    let attemptedKey = null;
    return {
      async maybeAutoReissue(session) {
        if (!session || !session.expired) return 'not-expired';
        if (attemptedKey === session.key) return 'already-attempted';
        attemptedKey = session.key;
        let ok = true;
        try {
          ok = await deps.reissue(session);
        } catch (e) {
          ok = false;
        }
        if (!deps.isCurrent(session)) return 'stale';
        return ok === false ? 'failed' : 'reissued';
      },
      reset() {
        attemptedKey = null;
      },
    };
  }

  // Host setting 「招待コードの持続期間」 (host decision
  // 2026-12-27): how long an issued invite code stays valid
  // before automatic replacement. Default 5 minutes. The auth
  // endpoint enforces the same choices server-side; against an
  // older endpoint that only knows 10 minutes, the request field
  // is ignored there and the returned expiry wins for longer
  // choices, while a shorter choice is enforced client-side by
  // treating the code as expired (and auto-reissuing) early.
  const INVITE_CODE_DURATIONS_MINUTES = [5, 10, 30, 60];
  const DEFAULT_INVITE_CODE_DURATION_MINUTES = 5;
  function normalizeInviteCodeDurationMinutes(value) {
    const minutes = Number(value);
    return INVITE_CODE_DURATIONS_MINUTES.includes(minutes)
      ? minutes : DEFAULT_INVITE_CODE_DURATION_MINUTES;
  }
  // When the host stops accepting the current code: the earlier
  // of the server expiry and issuedAt + chosen duration. A
  // missing server expiry falls back to the chosen duration.
  function effectiveInviteExpiry(serverExpiresAtMs, issuedAtMs,
      durationMinutes) {
    const chosen = issuedAtMs +
      normalizeInviteCodeDurationMinutes(durationMinutes) * 60000;
    return serverExpiresAtMs ? Math.min(serverExpiresAtMs, chosen)
      : chosen;
  }

  // Countdown chip next to the invite code (layout v12): whole
  // seconds remaining, rounded up so 4:32 shows until it really
  // drops. `soon` (under 30s) only softens the chip colour.
  function formatInviteRemaining(remainMs) {
    const remainSec = Math.max(0, Math.ceil(remainMs / 1000));
    return {
      text: '残り ' + Math.floor(remainSec / 60) + ':' +
        String(remainSec % 60).padStart(2, '0'),
      soon: remainMs < 30000,
    };
  }

  const api = {
    inviteCodeUiState, createAutoReissuer, formatInviteRemaining,
    INVITE_CODE_DURATIONS_MINUTES,
    DEFAULT_INVITE_CODE_DURATION_MINUTES,
    normalizeInviteCodeDurationMinutes, effectiveInviteExpiry,
  };
  global.MPInviteCode = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
