// The observer retains only a mounted-article flag. Reporting is delegated to the caller.
// Seeing a title and then a citation is exposure, never proof of reading.
type SignalElement = HTMLElement & { signalProofExposed?: true };

function halfVisible(target: Element) {
  const box = target.getBoundingClientRect();
  const width = Math.min(box.right, window.innerWidth) - Math.max(0, box.left);
  const height = Math.min(box.bottom, window.innerHeight) - Math.max(0, box.top);
  return (
    box.width > 0 &&
    box.height > 0 &&
    width > 0 &&
    height > 0 &&
    width * height >= (box.width * box.height) / 2 &&
    (target.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true)
  );
}

function excluded() {
  const query = new URLSearchParams(location.search);
  return (
    query.has('fleet_qa') ||
    query.has('fleet_internal') ||
    navigator.webdriver ||
    /headless|bot|crawl|spider|lighthouse|phantom|webpagetest/i.test(navigator.userAgent)
  );
}

export function observeSignalExposure(article: SignalElement, onExposure?: () => void) {
  if (window.top !== window || !window.IntersectionObserver || excluded()) return;
  const headline = article.querySelector('h1[data-content-title]');
  const proof = article.querySelector('a[data-signal-proof]');
  if (!headline || !proof) return;

  const citation: Element = proof;
  let target: Element = headline;
  let timer: number | undefined;
  let stopped = false;
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1);
      if (!entry || stopped || entry.target !== target) return;
      if (excluded()) return stop();
      window.clearTimeout(timer);
      if (!entry.isIntersecting || entry.intersectionRatio < 0.5 || document.hidden) return;
      timer = window.setTimeout(advance, 1000);
    },
    { threshold: 0.5 }
  );

  function stop() {
    stopped = true;
    window.clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('visibilitychange', resume);
  }

  function advance() {
    if (stopped || document.hidden || !article.isConnected || !article.contains(target)) return;
    if (excluded()) return stop();
    // A scroll can move the target before the next observer delivery.
    if (!halfVisible(target)) return;
    if (target === headline) {
      observer.disconnect();
      target = citation;
      observer.observe(target);
    } else {
      article.signalProofExposed = true;
      stop();
      onExposure?.();
    }
  }

  function resume() {
    window.clearTimeout(timer);
    observer.disconnect();
    if (excluded()) return stop();
    if (!stopped && !document.hidden) observer.observe(target);
  }

  document.addEventListener('visibilitychange', resume);
  resume();
  return () => {
    stop();
    delete article.signalProofExposed;
  };
}
