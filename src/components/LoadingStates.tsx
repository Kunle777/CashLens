import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { NavSection } from '../types/finance';

const shimmer = 'bg-slate-200/70 rounded motion-safe:animate-pulse motion-reduce:animate-none';

function Block({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`${shimmer} ${className}`} />;
}

export function WorkspaceSkeleton({ section }: { section: NavSection }) {
  const title = section === 'overview' ? 'Loading dashboard' : 'Loading workspace';
  return (
    <div aria-busy="true" aria-label={title} className="space-y-6">
      <span className="sr-only" role="status">{title}…</span>
      <div className="space-y-2"><Block className="h-7 w-48" /><Block className="h-3 w-72 max-w-full" /></div>
      {section === 'analyst' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6"><div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 space-y-5"><Block className="h-5 w-52" /><Block className="h-24 w-4/5 ml-auto" /><Block className="h-20 w-full" /><Block className="h-11 w-full" /></div><div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"><Block className="h-5 w-44" />{[0,1,2,3,4].map((n)=><Block key={n} className="h-7 w-full" />)}</div></div>
      ) : section === 'transactions' ? (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"><Block className="h-9 w-full" />{[0,1,2,3,4,5,6].map((n)=><Block key={n} className="h-12 w-full" />)}</div>
      ) : section === 'settings' ? (
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5"><Block className="h-6 w-48" />{[0,1,2,3,4].map((n)=><Block key={n} className="h-12 w-full" />)}</div>
      ) : (
        <><div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-5">{[0,1,2,3].map((n)=><div key={n} className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3"><Block className="h-3 w-24"/><Block className="h-7 w-36 max-w-full"/><Block className="h-3 w-28"/></div>)}</div><div className="grid grid-cols-1 lg:grid-cols-2 gap-5">{[0,1].map((n)=><div key={n} className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"><Block className="h-5 w-44"/><Block className="h-64 w-full"/></div>)}</div><div className="grid grid-cols-1 lg:grid-cols-3 gap-5"><Block className="lg:col-span-2 h-44 rounded-xl"/><Block className="h-44 rounded-xl"/></div></>
      )}
    </div>
  );
}

const messages = ['Preparing your request…', 'Putting your response together…', 'This is taking a little longer than usual…'];

export function AiRequestStatus({ label = 'AI is working', requestPath }: { label?: string; requestPath?: string }) {
  const [elapsed, setElapsed] = useState(0);
  const [messageIndex, setMessageIndex] = useState(0);
  const [typicalRange, setTypicalRange] = useState<string | null>(null);
  useEffect(() => {
    if (requestPath) {
      try {
        const values = JSON.parse(window.localStorage.getItem(`cashlens:ai-duration:${requestPath}`) || '[]') as unknown;
        if (Array.isArray(values) && values.length >= 5) {
          const sorted = values.filter((value): value is number => typeof value === 'number').sort((a, b) => a - b);
          const low = Math.round(sorted[Math.floor((sorted.length - 1) * 0.25)] / 1000);
          const high = Math.round(sorted[Math.ceil((sorted.length - 1) * 0.75)] / 1000);
          setTypicalRange(`${low}–${high} seconds based on recent successful requests`);
        }
      } catch { /* Ignore unavailable optional timing history. */ }
    }
    const started = Date.now();
    const tick = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    const rotate = window.setInterval(() => setMessageIndex((index) => (index + 1) % messages.length), 7000);
    return () => { window.clearInterval(tick); window.clearInterval(rotate); };
  }, []);
  const displayed = elapsed >= 20 ? messages[2] : messages[messageIndex];
  return <div role="status" aria-live="polite" className="rounded-xl border border-slate-200 bg-[#F7F8F6] p-4 text-xs text-slate-700">
    <div className="flex items-center gap-2 font-medium text-[#0F1E36]"><Sparkles className="h-4 w-4 text-emerald-700"/><span>{label}</span><span className="ml-auto tabular-nums text-slate-500">{elapsed}s</span></div>
    <p className="mt-2">{displayed}</p>
    <p className="mt-1 text-slate-500">{typicalRange || 'Complex analyses can take longer; request times vary.'}</p>
    <div aria-hidden="true" className="mt-3 h-1 overflow-hidden rounded bg-slate-200"><div className="h-full w-1/3 rounded bg-emerald-600 motion-safe:animate-[indeterminate_1.5s_ease-in-out_infinite] motion-reduce:animate-none" /></div>
  </div>;
}
