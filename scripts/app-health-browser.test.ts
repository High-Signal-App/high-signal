import { observeLocalSignalDetail } from '../apps/web/src/lib/local-signal-detail';
import assert from 'node:assert/strict';
import { isPublicAnalyticsPath, readingAction } from '../apps/web/src/lib/app-health-browser';

assert.equal(isPublicAnalyticsPath('/review'), false);
assert.equal(isPublicAnalyticsPath('/review/private'), false);
assert.equal(isPublicAnalyticsPath('/api/history/access'), false);
assert.equal(isPublicAnalyticsPath('/signals/public'), true);
assert.equal(
  readingAction(
    'https://source.example/private?email=secret@example.com',
    'https://highsignal.app'
  ),
  'source.opened'
);
assert.equal(
  readingAction('/signals/public?token=secret', 'https://highsignal.app'),
  'signal.opened'
);
assert.equal(
  readingAction('/data/records/public-id?token=secret', 'https://highsignal.app'),
  'source.explored'
);
assert.equal(readingAction('/review/private', 'https://highsignal.app'), null);
assert.equal(readingAction('mailto:secret@example.com', 'https://highsignal.app'), null);
console.log('App Health public route and action privacy checks passed');

// No tracker, storage, or network is available to this localhost-only diagnostic.
const headline = {};
const article: { isConnected: boolean; querySelector: () => object; signalDetailStage?: string } = {
  isConnected: true,
  querySelector: () => headline,
};
const proof = { closest: () => article };
let seen: object | undefined;
let tick: (() => void) | undefined;
let intersect: (ratio: number) => void = () => assert.fail('missing observer');
let transmitted = 0;
class Observer {
  constructor(receive: (entries: object[]) => void) {
    intersect = (intersectionRatio) => receive([{ target: seen, intersectionRatio }]);
  }
  observe(target: object) {
    seen = target;
  }
  disconnect() {
    seen = undefined;
  }
}
const browser = {
  IntersectionObserver: Observer,
  setTimeout(fn: () => void, delay: number) {
    assert.equal(delay, 1000);
    tick = fn;
    return 1;
  },
  clearTimeout() {
    tick = undefined;
  },
};
const doc = Object.assign(new EventTarget(), {
  visibilityState: 'visible',
  querySelector: () => proof as object | null,
});
const host = { hostname: 'highsignal.app' };
Object.assign(globalThis, {
  location: host,
  document: doc,
  window: Object.assign(browser, { top: browser }),
  IntersectionObserver: Observer,
  fetch: () => {
    transmitted++;
  },
});
assert.equal(observeLocalSignalDetail('/signals/current'), undefined);
host.hostname = 'localhost';
for (const path of [
  '/daily/',
  '/daily/today/global',
  '/review',
  '/signals',
  '/signals/types',
  '/signals/types/foo',
]) {
  assert.equal(observeLocalSignalDetail(path), undefined);
}
doc.querySelector = () => null;
assert.equal(observeLocalSignalDetail('/signals/locked'), undefined);
doc.querySelector = () => proof;
const cleanup = observeLocalSignalDetail('/signals/current');
assert.equal(article.signalDetailStage, 'rendered');
assert.equal(seen, headline);
intersect(0.8);
doc.visibilityState = 'hidden';
doc.dispatchEvent(new Event('visibilitychange'));
assert.equal(tick, undefined);
doc.visibilityState = 'visible';
doc.dispatchEvent(new Event('visibilitychange'));
intersect(0.25);
assert.equal(tick, undefined);
function advance() {
  intersect(0.8);
  assert.ok(tick);
  tick();
}
advance();
assert.equal(article.signalDetailStage, 'headline-visible');
assert.equal(seen, proof);
advance();
assert.equal(article.signalDetailStage, 'proof-visible');
assert.equal(seen, undefined);
cleanup?.();
assert.equal(article.signalDetailStage, undefined);
assert.equal(transmitted, 0);
