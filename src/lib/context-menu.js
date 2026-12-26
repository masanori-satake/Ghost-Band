// Ghost-Band - context menu creation, serialized.
//
// The service worker asks for the menu from several triggers that
// can fire together (top level on every worker start, onInstalled,
// onStartup). chrome.contextMenus.removeAll is asynchronous, so
// overlapping calls used to interleave: both removals finished,
// then both callbacks created the same id, and the second create
// failed with "Cannot create item with duplicate id". With no
// callback on create, that surfaced as an unchecked
// runtime.lastError on the extensions page (real-device report
// 2026-12-27).
//
// The ensurer below runs at most one removeAll -> create sequence
// at a time. Calls that arrive while one is running coalesce into
// a single follow-up run, so the menu still ends up (re)created
// after the latest trigger. Both callbacks read
// chrome.runtime.lastError, so a failure (for example the item
// already existing) never becomes an unchecked error.
(function (global) {
  'use strict';

  function createContextMenuEnsurer(chromeApi, item) {
    let running = false;
    let rerunRequested = false;

    function readLastError() {
      // Reading the property is what marks the error as checked.
      return chromeApi.runtime && chromeApi.runtime.lastError;
    }

    function run() {
      running = true;
      try {
        chromeApi.contextMenus.removeAll(() => {
          readLastError();
          try {
            chromeApi.contextMenus.create(item, () => {
              readLastError();
              finish();
            });
          } catch (e) {
            finish();
          }
        });
      } catch (e) {
        finish();
      }
    }

    function finish() {
      running = false;
      if (rerunRequested) {
        rerunRequested = false;
        run();
      }
    }

    return function ensureContextMenu() {
      if (!chromeApi.contextMenus) return;
      if (running) {
        rerunRequested = true;
        return;
      }
      run();
    };
  }

  const api = { createContextMenuEnsurer };
  global.MPContextMenu = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
