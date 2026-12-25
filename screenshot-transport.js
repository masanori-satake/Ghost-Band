// Ghost-Band - screenshot transport sizing for network participants.
//
// The participant stage is laid out at the host viewport's real CSS
// size (100% zoom), so on a participant display with devicePixelRatio
// d the image is painted across captureCssWidth * d device pixels.
// A fixed 1600px cap therefore upscaled (blurred) fullscreen shares:
// e.g. a 1536 CSS px wide fullscreen tab captured at DPR 1.25 is a
// 1920px bitmap, which the old cap shrank to 1600px and the
// participant then stretched back over 1920 device pixels.
//
// The cap now follows the captured CSS width, assuming a participant
// DPR of 1.25 (a common Windows scaling), bounded below by the old
// 1600px and above by 2560px so a 4K share cannot grow without
// limit. Frames at or under the cap are sent as captured, with no
// extra JPEG re-encode.
(function (global) {
  'use strict';

  const MIN_TRANSPORT_WIDTH = 1600;
  const MAX_TRANSPORT_WIDTH = 2560;
  const ASSUMED_PARTICIPANT_DPR = 1.25;

  // Width to shrink a captured bitmap of `naturalWidth` device
  // pixels to before sending. `viewport` is the screenshot viewport
  // the background worker attaches (captureCssWidth /
  // devicePixelRatio); either may be missing on older frames.
  function transportWidth(naturalWidth, viewport) {
    const natural = Math.max(1, Math.round(naturalWidth) || 1);
    let cssWidth = viewport && viewport.captureCssWidth > 0
      ? viewport.captureCssWidth : 0;
    if (!cssWidth) {
      const dpr = viewport && viewport.devicePixelRatio > 0
        ? viewport.devicePixelRatio : 1;
      cssWidth = natural / dpr;
    }
    const desired = Math.ceil(cssWidth * ASSUMED_PARTICIPANT_DPR);
    const cap = Math.min(MAX_TRANSPORT_WIDTH,
      Math.max(MIN_TRANSPORT_WIDTH, desired));
    return Math.min(natural, cap);
  }

  const api = {
    MIN_TRANSPORT_WIDTH,
    MAX_TRANSPORT_WIDTH,
    ASSUMED_PARTICIPANT_DPR,
    transportWidth,
  };
  global.MPScreenshotTransport = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
