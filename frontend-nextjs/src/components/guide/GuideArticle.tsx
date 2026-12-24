import Image from 'next/image';
import Link from 'next/link';
import { Lightbulb, Sparkles, ArrowRight } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Footer } from '@/components/navigation/Footer';
import { SUPPORT_PAGE_ON } from '@/lib/support';

export interface GuideImage {
  src: string;
  width: number;
  height: number;
  alt: string;
  caption?: string;
  /** Show at most this wide (CSS px), centred: phone screenshots and close-ups */
  maxWidth?: number;
}

export interface GuideStep {
  id: string;
  title: string;
  /** Marks one of the analysis features only VEX Scouting has */
  unique?: boolean;
  body: React.ReactNode;
  images?: GuideImage[];
  tip?: React.ReactNode;
}

export interface Guide {
  program: string;
  title: string;
  intro: React.ReactNode;
  highlights: { title: string; text: string; stepId: string }[];
  steps: GuideStep[];
  faq: { q: string; a: React.ReactNode }[];
  other: { label: string; href: string };
}

/** Last "Good to know" entry in every guide, only when the support pages are on. */
const SUPPORT_FAQ: Guide['faq'][number] = {
  q: 'Is VEX Scouting free?',
  a: (
    <>
      Yes, every feature is free for everyone; if the site helps your team, a parent or coach can{' '}
      <Link href="/support" data-testid="guide-support" className="font-medium text-blue-600 hover:underline">support VEX Scouting</Link>{' '}
      with a one-time or monthly gift to help pay for the servers and daily data updates.
    </>
  ),
};

function Shot({ image }: { image: GuideImage }) {
  return (
    <figure className="mx-auto" style={image.maxWidth ? { maxWidth: image.maxWidth } : undefined}>
      <a href={image.src} target="_blank" rel="noopener" title="Open full size"
        className="block overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm transition hover:border-blue-300">
        <Image
          src={image.src}
          width={image.width}
          height={image.height}
          alt={image.alt}
          sizes={image.maxWidth ? `${image.maxWidth}px` : '(max-width: 896px) 100vw, 896px'}
          className="h-auto w-full"
        />
      </a>
      {image.caption && <figcaption className="mt-2 text-center text-sm text-gray-500">{image.caption}</figcaption>}
    </figure>
  );
}

export function GuideArticle({ guide }: { guide: Guide }) {
  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
        <p className="text-sm font-medium text-blue-600">
          <Link href="/guide" className="hover:underline">User Guide</Link> · {guide.program}
        </p>
        <h1 className="mt-2 text-3xl font-bold text-gray-900 sm:text-4xl">{guide.title}</h1>
        <div className="mt-4 text-lg leading-relaxed text-gray-600">{guide.intro}</div>

        {/* What makes VEX Scouting different */}
        <section className="mt-8 rounded-2xl border border-purple-200 bg-white/80 p-6">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
            <Sparkles className="h-5 w-5 text-purple-600" /> What you won&apos;t find elsewhere
          </h2>
          <ul className="mt-4 grid gap-4 sm:grid-cols-2">
            {guide.highlights.map(h => (
              <li key={h.title}>
                <a href={`#${h.stepId}`} className="group block rounded-xl border border-gray-100 bg-gradient-to-br from-blue-50 to-purple-50 p-4 transition hover:border-purple-300">
                  <div className="flex items-center justify-between font-semibold text-gray-900">
                    {h.title}
                    <ArrowRight className="h-4 w-4 text-purple-500 opacity-0 transition group-hover:opacity-100" />
                  </div>
                  <p className="mt-1 text-sm text-gray-600">{h.text}</p>
                </a>
              </li>
            ))}
          </ul>
        </section>

        {/* Contents */}
        <nav aria-label="Contents" className="mt-8 text-sm">
          <ol className="flex flex-wrap gap-2">
            {guide.steps.map((s, i) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="inline-block rounded-full border border-gray-200 bg-white px-3 py-1 text-gray-700 hover:border-blue-400 hover:text-blue-700">
                  {i + 1}. {s.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        {guide.steps.map((s, i) => (
          <section key={s.id} id={s.id} className="scroll-mt-24 border-t border-gray-200 pt-10 mt-10">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-purple-600 text-sm font-bold text-white">
                {i + 1}
              </span>
              <h2 className="text-2xl font-bold text-gray-900">{s.title}</h2>
              {s.unique && (
                <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-xs font-semibold text-purple-700">Only on VEX Scouting</span>
              )}
            </div>
            <div className="guide-body mt-4 space-y-3 leading-relaxed text-gray-700">{s.body}</div>
            {s.images && s.images.length > 0 && (
              <div className="mt-6 space-y-6">
                {s.images.map(img => <Shot key={img.src} image={img} />)}
              </div>
            )}
            {s.tip && (
              <div className="mt-6 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <Lightbulb className="mt-0.5 h-5 w-5 flex-none text-amber-500" />
                <div>{s.tip}</div>
              </div>
            )}
          </section>
        ))}

        <section id="faq" className="mt-12 border-t border-gray-200 pt-10">
          <h2 className="text-2xl font-bold text-gray-900">Good to know</h2>
          <dl className="mt-6 space-y-5">
            {(SUPPORT_PAGE_ON ? [...guide.faq, SUPPORT_FAQ] : guide.faq).map(f => (
              <div key={f.q}>
                <dt className="font-semibold text-gray-900">{f.q}</dt>
                <dd className="mt-1 leading-relaxed text-gray-700">{f.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <div className="mt-12 flex flex-col items-start gap-3 rounded-2xl bg-gradient-to-r from-blue-600 to-purple-600 p-6 text-white sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-lg font-semibold">Ready to scout?</div>
            <div className="text-sm text-blue-100">Search your own team number to get started.</div>
          </div>
          <div className="flex gap-3">
            <Link href="/" className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50">Search teams</Link>
            <Link href={guide.other.href} className="rounded-lg border border-white/60 px-4 py-2 text-sm font-semibold hover:bg-white/10">{guide.other.label}</Link>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
