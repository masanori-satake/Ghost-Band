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

  const api = { inviteCodeUiState, createAutoReissuer };
  global.MPInviteCode = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
