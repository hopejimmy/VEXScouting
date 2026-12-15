'use client';

// "Follow" on the team page: makes this team "my team" for its program (one
// per program, shared by the whole site; see contexts/MyTeamContext). After
// following a team that isn't a favorite, asks once whether to add it
// ("Not now" is remembered for that team).

import { useState } from 'react';
import { UserCheck, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMyTeam } from '@/contexts/MyTeamContext';
import { useFavorites } from '@/contexts/FavoritesContext';
import { isProgram } from '@/lib/myTeam';
import type { Team } from '@/types/skills';

const PROGRAM_LABEL = { VRC: 'VRC', VEXIQ: 'VEX IQ' } as const;

export function FollowButton({ team }: { team: Team }) {
  const { loaded, followed, setFollowed, hasDeclinedFavorite, declineFavorite } = useMyTeam();
  const { isFavorite, addToFavorites } = useFavorites();
  const [askFavorite, setAskFavorite] = useState(false);

  const program = team.matchType;
  if (!loaded || !isProgram(program)) return null;   // only VRC and VEX IQ are followed

  const number = team.teamNumber.toUpperCase();
  const current = followed(program);
  const following = current?.number === number;
  const label = following
    ? `Following ${number} as your ${PROGRAM_LABEL[program]} team. Stop following`
    : current
      ? `Follow ${number} instead of ${current.number} as your ${PROGRAM_LABEL[program]} team`
      : `Follow ${number} as your ${PROGRAM_LABEL[program]} team`;

  const onClick = () => {
    if (following) {
      setFollowed(program, null);
      setAskFavorite(false);
      return;
    }
    setFollowed(program, { number, name: team.teamName || '' });
    setAskFavorite(!isFavorite(team.teamNumber, program) && !hasDeclinedFavorite(number, program));
  };

  return (
    <div className="relative" onKeyDown={(e) => { if (e.key === 'Escape') setAskFavorite(false); }}>
      <Button
        variant="outline"
        onClick={onClick}
        aria-label={label}
        title={label}
        className={`h-10 gap-2 px-3 ${following
          ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
          : 'text-gray-600 hover:text-indigo-700'}`}
      >
        {following ? <UserCheck className="h-5 w-5" /> : <UserPlus className="h-5 w-5" />}
        <span className="hidden sm:inline">{following ? 'Following' : 'Follow'}</span>
      </Button>

      <div aria-live="polite">
        {askFavorite && (
          <div className="absolute right-0 top-full z-20 mt-2 w-64 rounded-md border border-gray-200 bg-white p-3 text-sm shadow-lg">
            <p className="text-gray-800">
              Following {number}. Add it to your favorites too?
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => {
                declineFavorite(number, program);
                setAskFavorite(false);
              }}>
                Not now
              </Button>
              <Button size="sm" className="bg-indigo-600 text-white hover:bg-indigo-700" onClick={() => {
                addToFavorites(team);
                setAskFavorite(false);
              }}>
                Add
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
