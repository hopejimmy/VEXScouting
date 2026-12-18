import React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PerformanceData } from '@/hooks/useTeamPerformance';
import { predictMatch } from '@/lib/prediction';

interface MatchAnalysisCardProps {
    redAlliance: string[];
    blueAlliance: string[];
    performanceMap: Record<string, PerformanceData>;
}

/**
 * Alliance-level aggregate for the v2 prediction view.
 *
 * Sitting teams are filtered at the call site (see VrcMatchCard) — they
 * don't appear in the redAlliance/blueAlliance arrays this component
 * receives, so they don't influence the averages or the win probability.
 *
 * The averages and win probability come from `predictMatch` in
 * lib/prediction.ts: a team without performance data counts as zero in each
 * average (it is not left out), as the warning below says.
 */
export function MatchAnalysisCard({ redAlliance, blueAlliance, performanceMap }: MatchAnalysisCardProps) {
    const { red: redStats, blue: blueStats, redWinProb, blueWinProb, label: prediction } =
        predictMatch(redAlliance, blueAlliance, performanceMap);
    const redMissing = redStats.missing;
    const blueMissing = blueStats.missing;

    return (
        <Card className="mt-2 border-dashed border-gray-200 bg-gray-50/50">
            <CardContent className="p-4">
                <div className="flex justify-between items-center mb-4">
                    <span className="text-sm font-semibold text-gray-500">MATCH PREDICTION</span>
                    <Badge variant={prediction.includes('Red') ? 'destructive' : prediction.includes('Blue') ? 'default' : 'secondary'}>
                        {prediction} {Math.max(redWinProb, blueWinProb).toFixed(0)}%
                    </Badge>
                </div>

                <div className="relative h-4 w-full bg-blue-100 rounded-full overflow-hidden mb-4 flex">
                    <div
                        className="h-full bg-red-500 transition-all duration-1000"
                        style={{ width: `${redWinProb}%` }}
                    />
                </div>
                <div className="flex justify-between text-xs font-bold mb-4">
                    <span className="text-red-600">{redWinProb.toFixed(0)}%</span>
                    <span className="text-blue-600">{blueWinProb.toFixed(0)}%</span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center text-sm">
                    <div className="space-y-2">
                        <div className="text-red-700 font-bold">{redStats.strength}</div>
                        <div className="text-gray-600">{redStats.ccwm}</div>
                        <div className="text-gray-600">{redStats.skills}</div>
                    </div>
                    <div className="space-y-2 text-gray-400 font-medium">
                        <div>STRENGTH</div>
                        <div>CCWM (Avg)</div>
                        <div>SKILLS (Avg)</div>
                    </div>
                    <div className="space-y-2">
                        <div className="text-blue-700 font-bold">{blueStats.strength}</div>
                        <div className="text-gray-600">{blueStats.ccwm}</div>
                        <div className="text-gray-600">{blueStats.skills}</div>
                    </div>
                </div>

                {(redMissing > 0 || blueMissing > 0) && (
                    <div className="mt-3 text-xs text-amber-600 text-center">
                        ⚠ {redMissing > 0 && `${redMissing} red team(s) without data`}
                        {redMissing > 0 && blueMissing > 0 && ' • '}
                        {blueMissing > 0 && `${blueMissing} blue team(s) without data`}
                        {' '}— counted as zero in the averages.
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
