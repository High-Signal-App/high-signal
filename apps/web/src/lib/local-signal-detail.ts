// Local QA only. This property belongs to the mounted element, never to HTML,
// analytics, performance entries or browser storage. Exposure cannot prove reading.
type SignalPage = HTMLElement & {
  signalDetailStage?: 'rendered' | 'headline-visible' | 'proof-visible';
};

export function observeLocalSignalDetail(pathname: string) {
  if (
    !/^\/signals\/(?!types$)[^/]+$/.test(pathname) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ||
    window.top !== window ||
    !window.IntersectionObserver
  )
    return;
  const proof = document.querySelector<HTMLElement>('[data-signal-proof] li');
  const page = proof?.closest<SignalPage>('main');
  const title = page?.querySelector('h1');
  if (!page || !title || !proof) return;

  page.signalDetailStage = 'rendered';
  let target: Element = title;
  let stopped = false;
  let timer: number | undefined;
  const observer = new IntersectionObserver(
    (entries) => {
      if (stopped) return;
      const entry = entries.at(-1);
      if (!entry || entry.target !== target) return;
      window.clearTimeout(timer);
      if (entry.intersectionRatio < 0.5 || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => {
        if (stopped || !page.isConnected || document.visibilityState !== 'visible') return;
        observer.disconnect();
        if (target === title) {
          page.signalDetailStage = 'headline-visible';
          target = proof;
          observer.observe(target);
        } else {
          page.signalDetailStage = 'proof-visible';
        }
      }, 1000);
    },
    { threshold: 0.5 }
  );
  const resetVisibility = () => {
    window.clearTimeout(timer);
    observer.disconnect();
    if (
      !stopped &&
      document.visibilityState === 'visible' &&
      page.signalDetailStage !== 'proof-visible'
    ) {
      observer.observe(target);
    }
  };
  document.addEventListener('visibilitychange', resetVisibility);
  resetVisibility();
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', resetVisibility);
    window.clearTimeout(timer);
    observer.disconnect();
    delete page.signalDetailStage;
  };
}
