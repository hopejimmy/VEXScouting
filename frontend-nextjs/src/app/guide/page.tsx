import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { Header } from '@/components/navigation/Header';
import { Footer } from '@/components/navigation/Footer';

export const metadata: Metadata = {
  title: 'User Guide · VEX Scouting',
  description: 'Learn how to use VEX Scouting for VRC and VEX IQ: search teams, scout events, predict matches and compare teams.',
};

const guides = [
  {
    href: '/guide/vrc',
    program: 'V5 Robotics Competition',
    short: 'VRC',
    text: 'Match predictions, strength scores and tiers, event scouting and team comparison.',
    image: '/guide/vrc/predict.png',
    alt: 'A VRC match with a win prediction',
  },
  {
    href: '/guide/iq',
    program: 'VEX IQ Robotics Competition',
    short: 'VEX IQ',
    text: 'Teamwork partner insights, event scouting, grade rankings and team comparison.',
    image: '/guide/iq/matches.png',
    alt: 'A VEX IQ teamwork match showing you and your partner',
  },
];

export default function GuideIndexPage() {
  return (
    <div className="min-h-screen">
      <Header />
      <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
        <h1 className="text-center text-3xl font-bold text-gray-900 sm:text-4xl">User Guide</h1>
        <p className="mx-auto mt-3 max-w-2xl text-center text-lg text-gray-600">
          New to VEX Scouting? Pick your program for a five-minute tour of what the site can do.
        </p>
        <div className="mt-10 grid gap-6 md:grid-cols-2">
          {guides.map(g => (
            <Link key={g.href} href={g.href}
              className="group overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm transition hover:border-purple-300 hover:shadow-md">
              <div className="aspect-[16/9] overflow-hidden border-b border-gray-100 bg-gray-50">
                <Image src={g.image} alt={g.alt} width={1920} height={1080} sizes="(max-width: 768px) 100vw, 480px"
                  className="h-full w-full object-cover object-top transition group-hover:scale-[1.02]" />
              </div>
              <div className="p-6">
                <div className="text-sm font-medium text-blue-600">{g.program}</div>
                <div className="mt-1 flex items-center gap-2 text-xl font-bold text-gray-900">
                  {g.short} guide <ArrowRight className="h-5 w-5 text-purple-500 transition group-hover:translate-x-1" />
                </div>
                <p className="mt-2 text-gray-600">{g.text}</p>
              </div>
            </Link>
          ))}
        </div>
      </main>
      <Footer />
    </div>
  );
}
