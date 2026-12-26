// Ghost-Band - screenshot transport sizing for network participants.
//
// The participant stage fits the available area (100% = whole image
// visible), so the painted size depends on the participant's window,
// not only on the host viewport. The host does not know each
// participant's display size, so the cap follows the captured CSS
// width assuming a participant DPR of 1.25 (a common Windows
// scaling): a participant with a much larger window or higher DPR
// can still see some upscale blur when the host window is small.
// Sending the captured bitmap up to the ceiling would remove that
// blur but multiply bandwidth for small host windows, so the
// assumed-DPR cap stays as the exchange.
//
// Bounds: at least the old 1600px floor, at most 2560px wide, and
// at most 2560x1440 pixels in total so a portrait share cannot
// stream more pixels than the ceiling intends. Frames at or under
// the cap are sent as captured, with no extra JPEG re-encode.
(function (global) {
  'use strict';

  const MIN_TRANSPORT_WIDTH = 1600;
  const MAX_TRANSPORT_WIDTH = 2560;
  const MAX_TRANSPORT_PIXELS = 2560 * 1440;
  const ASSUMED_PARTICIPANT_DPR = 1.25;

  // Size to shrink a captured bitmap to before sending. `viewport`
  // is the screenshot viewport the background worker attaches
  // (captureCssWidth / devicePixelRatio); either may be missing on
  // older frames. Without a CSS width the display size is unknown,
  // so fall back to the floor instead of passing large bitmaps
  // through on a DPR-1 assumption.
  function transportSize(naturalWidth, naturalHeight, viewport) {
    const naturalW = Math.max(1, Math.round(naturalWidth) || 1);
    const naturalH = Math.max(1, Math.round(naturalHeight) || 1);
    const cssWidth = viewport && viewport.captureCssWidth > 0
      ? viewport.captureCssWidth : 0;
    const desired = cssWidth
      ? Math.ceil(cssWidth * ASSUMED_PARTICIPANT_DPR)
      : MIN_TRANSPORT_WIDTH;
    const widthCap = Math.min(MAX_TRANSPORT_WIDTH,
      Math.max(MIN_TRANSPORT_WIDTH, desired));
    let width = Math.min(naturalW, widthCap);
    let height = Math.max(1, Math.round(naturalH * width / naturalW));
    if (width * height > MAX_TRANSPORT_PIXELS) {
      const scale = Math.sqrt(MAX_TRANSPORT_PIXELS / (width * height));
      width = Math.max(1, Math.floor(width * scale));
      height = Math.max(1, Math.floor(height * scale));
    }
    return { width, height };
  }

  function transportWidth(naturalWidth, viewport) {
    // Height unknown: assume a short frame so the pixel cap does
    // not shrink the width below the width cap.
    return transportSize(naturalWidth, 1, viewport).width;
  }

  const api = {
    MIN_TRANSPORT_WIDTH,
    MAX_TRANSPORT_WIDTH,
    MAX_TRANSPORT_PIXELS,
    ASSUMED_PARTICIPANT_DPR,
    transportSize,
    transportWidth,
  };
  global.MPScreenshotTransport = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
