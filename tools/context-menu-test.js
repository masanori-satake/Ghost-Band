// Regression tests for the duplicate context-menu id error
// (real-device report 2026-12-27): ensureContextMenu is called
// from the service-worker top level, onInstalled and onStartup,
// which can fire together. Overlapping removeAll -> create
// sequences used to create the same id twice and leave an
// unchecked runtime.lastError on the extensions page.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createContextMenuEnsurer } =
  require('../src/lib/context-menu.js');

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log('ok -', name);
    });
}

// Fake chrome.contextMenus with Chrome-like async semantics:
// removeAll/create complete on a later tick, creating an existing
// id fails, and the failure is only visible as runtime.lastError
// during the create callback. Reading lastError marks it checked;
// an unread error is recorded as unchecked.
function fakeChrome() {
  const items = new Map();
  const stats = {
    removeAllCalls: 0,
    createCalls: 0,
    duplicateCreates: 0,
    uncheckedErrors: 0,
    maxConcurrentSequences: 0,
  };
  let concurrent = 0;
  let idleWaiters = [];
  const notifyIdle = () => {
    if (concurrent !== 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };
  let pendingError = null;
  let errorRead = false;
  const runtime = {};
  Object.defineProperty(runtime, 'lastError', {
    get() {
      errorRead = true;
      return pendingError;
    },
  });
  const settleError = () => {
    if (pendingError && !errorRead) stats.uncheckedErrors++;
    pendingError = null;
    errorRead = false;
  };
  const chromeApi = {
    runtime,
    contextMenus: {
      removeAll(callback) {
        stats.removeAllCalls++;
        concurrent++;
        stats.maxConcurrentSequences =
          Math.max(stats.maxConcurrentSequences, concurrent);
        setTimeout(() => {
          items.clear();
          pendingError = null;
          errorRead = false;
          callback();
          settleError();
        }, 1);
      },
      create(item, callback) {
        stats.createCalls++;
        setTimeout(() => {
          if (items.has(item.id)) {
            stats.duplicateCreates++;
            pendingError = {
              message:
                'Cannot create item with duplicate id ' + item.id,
            };
          } else {
            items.set(item.id, item);
            pendingError = null;
          }
          errorRead = false;
          concurrent--;
          if (callback) callback();
          settleError();
          notifyIdle();
        }, 1);
      },
    },
  };
  // Watchdog: if a regression stops the sequence mid-way, reject
  // instead of leaving an unresolved promise that Node would
  // silently exit past with code 0.
  const whenIdle = () => (concurrent === 0
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(
        'context menu sequence did not finish')), 5000);
      idleWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    }));
  return { chromeApi, items, stats, whenIdle };
}

async function main() {
  const item = {
    id: 'meeting-pointer-toggle-sharing',
    title: 'Ghost-Band: このタブの共有開始／停止',
    contexts: ['page'],
  };

  await check('simultaneous calls never create a duplicate id',
    async () => {
      const { chromeApi, items, stats, whenIdle } = fakeChrome();
      const ensure = createContextMenuEnsurer(chromeApi, item);
      // Top level + onInstalled + onStartup firing together, plus
      // extra calls while the first sequence is still running.
      ensure();
      ensure();
      ensure();
      ensure();
      ensure();
      await whenIdle();
      assert.strictEqual(stats.duplicateCreates, 0);
      assert.strictEqual(stats.uncheckedErrors, 0);
      assert.strictEqual(stats.maxConcurrentSequences, 1);
      assert.strictEqual(items.size, 1);
      assert.deepStrictEqual(items.get(item.id), item);
      // Coalesced: the initial run plus at most one follow-up.
      assert.ok(stats.removeAllCalls <= 2,
        'removeAll calls: ' + stats.removeAllCalls);
      assert.strictEqual(stats.createCalls, stats.removeAllCalls);
    });

  await check('a later call recreates the menu after an update',
    async () => {
      const { chromeApi, items, stats, whenIdle } = fakeChrome();
      const ensure = createContextMenuEnsurer(chromeApi, item);
      ensure();
      await whenIdle();
      assert.strictEqual(items.size, 1);
      // Extension update / reload: onInstalled fires again while
      // the old item still exists.
      ensure();
      await whenIdle();
      assert.strictEqual(stats.duplicateCreates, 0);
      assert.strictEqual(stats.uncheckedErrors, 0);
      assert.strictEqual(items.size, 1);
    });

  await check('missing contextMenus API is a no-op', async () => {
    const ensure = createContextMenuEnsurer({ runtime: {} }, item);
    ensure();
  });

  await check('background wires the ensurer to all triggers',
    async () => {
      const background = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'background',
          'background.js'),
        'utf8');
      assert.ok(background.includes(
        "importScripts('../lib/context-menu.js')"));
      assert.ok(background.includes('createContextMenuEnsurer'));
      assert.ok(background.includes(
        'chrome.runtime.onInstalled.addListener(ensureContextMenu)'));
      assert.ok(background.includes(
        'chrome.runtime.onStartup.addListener(ensureContextMenu)'));
      // The old unserialized removeAll -> create must be gone.
      assert.ok(!background.includes('chrome.contextMenus.removeAll'));
      assert.ok(!background.includes('chrome.contextMenus.create'));
    });

  console.log(passed + ' context-menu checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
