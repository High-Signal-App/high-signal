'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { observeSignalExposure } from './exposure';
import { canReportProof, reportProof } from './report-proof';

export function SignalArticle({ children, eligible }: { children: ReactNode; eligible: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (eligible && ref.current && canReportProof())
      return observeSignalExposure(ref.current, reportProof);
  }, [eligible]);

  return (
    <main ref={ref} className="mx-auto max-w-4xl px-6 py-16">
      {children}
    </main>
  );
}
