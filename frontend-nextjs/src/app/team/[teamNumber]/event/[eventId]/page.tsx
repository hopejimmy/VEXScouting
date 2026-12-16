'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Footer } from '@/components/navigation/Footer';
import { TeamEventView } from '@/components/event/TeamEventView';

export default function MatchListPage() {
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();

    const teamNumber = params.teamNumber as string;
    const eventId = params.eventId as string;

    const [mounted, setMounted] = useState(false);
    useEffect(() => {
        setMounted(true);
    }, []);

    const handleBackClick = () => {
        router.back();
    };

    if (!mounted) return null;

    return (
        <div className="min-h-screen bg-gradient-to-br from-blue-50 via-white to-purple-50">
            {/* Header */}
            <header className="bg-white/80 backdrop-blur-md border-b border-gray-200 sticky top-0 z-50">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                    <div className="flex items-center justify-between h-16">
                        <div className="flex items-center space-x-3">
                            <div className="w-8 h-8 bg-gradient-to-br from-blue-600 to-purple-600 rounded-lg flex items-center justify-center">
                                <Trophy className="w-5 h-5 text-white" />
                            </div>
                            <h1 className="text-xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                                VEX Scouting
                            </h1>
                        </div>
                    </div>
                </div>
            </header>

            <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
                <TeamEventView
                    teamNumber={teamNumber}
                    eventId={eventId}
                    divisionId={searchParams.get('divisionId') || ''}
                    divisionName={searchParams.get('divisionName') || ''}
                    matchType={searchParams.get('matchType') || 'VRC'}
                    season={searchParams.get('season') || undefined}
                    eventName={searchParams.get('eventName') || 'Event Matches'}
                    eventStart={searchParams.get('start') || ''}
                    eventEnd={searchParams.get('end') || ''}
                    back={
                        <Button
                            variant="ghost"
                            onClick={handleBackClick}
                            className="mb-4 flex items-center space-x-2 text-gray-600 hover:text-gray-900 pl-0"
                        >
                            <ArrowLeft className="w-4 h-4" />
                            <span>Back to Team Details</span>
                        </Button>
                    }
                />
            </main>
            <Footer />
        </div>
    );
}
