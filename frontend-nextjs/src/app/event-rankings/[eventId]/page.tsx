'use client';

import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Header } from '@/components/navigation/Header';
import { EventRankingsView } from '@/components/event/EventRankingsView';

export default function EventRankingsPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const eventId = params.eventId as string;
  const returnUrl = searchParams.get('returnUrl') || '/';

  const handleBack = () => {
    router.push(returnUrl);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
      <Header />
      
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Back Button */}
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.4 }}
          className="mb-6"
        >
          <Button
            variant="ghost"
            onClick={handleBack}
            className="flex items-center space-x-2 text-gray-600 hover:text-gray-900"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Team Details</span>
          </Button>
        </motion.div>

        <EventRankingsView
          eventId={eventId}
          matchType={searchParams.get('matchType') || 'VRC'}
          season={searchParams.get('season') || undefined}
          divisionId={searchParams.get('divisionId') || undefined}
          divisionName={searchParams.get('divisionName') || null}
          eventName={searchParams.get('eventName') || null}
          highlightTeam={searchParams.get('highlightTeam') || undefined}
        />
      </main>
    </div>
  );
}
