import { observeSignalExposure } from '../apps/web/src/app/signals/[slug]/exposure';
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

// An isolated in-memory DOM. Exposures cannot cause a new request or write.
const rect = { left: 0, right: 100, top: 0, bottom: 20, width: 100, height: 20 };
const headline = { getBoundingClientRect: () => rect };
const proof = { getBoundingClientRect: () => rect };
const article = {
  querySelector: (selector: string) => (selector.startsWith('h1') ? headline : proof),
  isConnected: true,
  contains: () => true,
} as unknown as HTMLElement & { signalProofExposed?: true };
let seen: object | undefined;
let tick: (() => void) | undefined;
let intersect: (ratio: number) => void = () => assert.fail('missing observer');
class Observer {
  constructor(receive: (entries: object[]) => void) {
    intersect = (intersectionRatio) =>
      receive([{ target: seen, intersectionRatio, isIntersecting: intersectionRatio > 0 }]);
  }
  observe(target: object) {
    seen = target;
  }
  disconnect() {
    seen = undefined;
  }
}
const browser = {
  innerWidth: 390,
  innerHeight: 640,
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
const doc = Object.assign(new EventTarget(), { hidden: false });
const host = { search: '' };
const agent = { webdriver: false, userAgent: 'Mozilla/5.0' };
Object.defineProperty(globalThis, 'navigator', { value: agent, configurable: true });
let requests = 0;
Object.assign(globalThis, {
  location: host,
  document: doc,
  window: Object.assign(browser, { top: browser }),
  IntersectionObserver: Observer,
  fetch: () => {
    requests++;
  },
});
for (host.search of ['?fleet_qa=1', '?fleet_internal', '?fleet_%71a=1']) {
  assert.equal(observeSignalExposure(article), undefined);
}
host.search = '';
agent.webdriver = true;
assert.equal(observeSignalExposure(article), undefined);
agent.webdriver = false;
agent.userAgent = 'HeadlessChrome/121';
assert.equal(observeSignalExposure(article), undefined);
agent.userAgent = 'Mozilla/5.0';
const cleanup = observeSignalExposure(article);
assert.equal(seen, headline);
intersect(0.8);
doc.hidden = true;
doc.dispatchEvent(new Event('visibilitychange'));
assert.equal(tick, undefined);
doc.hidden = false;
doc.dispatchEvent(new Event('visibilitychange'));
intersect(0.25);
assert.equal(tick, undefined);
function advance() {
  intersect(0.8);
  assert.ok(tick);
  tick();
}
advance();
assert.equal(seen, proof);
assert.equal(article.signalProofExposed, undefined);
intersect(0.9);
intersect(0);
assert.equal(tick, undefined);
rect.left = -90;
rect.right = 10;
advance();
assert.equal(article.signalProofExposed, undefined);
rect.left = 0;
rect.right = 100;
advance();
assert.equal(article.signalProofExposed, true);
assert.equal(seen, undefined);
cleanup?.();
assert.equal(article.signalProofExposed, undefined);
const cancel = observeSignalExposure(article);
advance();
host.search = '?fleet_internal=1';
intersect(0.8);
assert.equal(tick, undefined);
assert.equal(seen, undefined);
cancel?.();
assert.equal(article.signalProofExposed, undefined);
assert.equal(requests, 0);
