export interface Team {
  teamNumber: string;
  teamName: string;
  organization: string;
  eventRegion: string;
  city: string;
  country: string;
  countryRegion: string;
  // Skills fields are null when the team has no skills score this season.
  // World ranks are per grade: `grade` is the list `rank` is from.
  grade?: string | null;
  rank: number | null;
  score: number | null;
  autonomousSkills: number | null;
  driverSkills: number | null;
  highestAutonomousSkills: number | null;
  highestDriverSkills: number | null;
  highestAutonomousTimestamp: string | null;
  highestDriverTimestamp: string | null;
  highestAutonomousStopTime: number | null;
  highestDriverStopTime: number | null;
  matchType: string;
  // Season the skills fields are from (identity fields are from the team's latest season)
  seasonId?: number;
  lastUpdated?: string;
  // Computed properties for backward compatibility
  region?: string;
  skills?: SkillsData;
}

export interface SkillsData {
  programming: number;
  driver: number;
  maxProgramming: number;
  maxDriver: number;
  combined: number;
  rank: number;
  season: string;
}

export interface SearchResponse {
  teams: Team[];
  total: number;
}

export interface TeamEvent {
  id: number;
  name: string;
  start: string;
  end: string;
  season: {
    id: number;
    name: string;
  };
  location: {
    venue: string;
    city: string;
    region: string;
    country: string;
  };
  divisions: { id: number; name: string }[];
  level: string;
  upcoming: boolean;
  type: string;
  awards?: Award[]; // Optional awards for this event
}

export interface EventRanking {
  // Rank in the order the API sent (strength for VRC, skills otherwise)
  eventRank: number;
  // Rank among teams with a skills score, by skills (null: no skills score)
  skillsRank: number | null;
  teamNumber: string;
  teamName: string;
  // Skills fields are null for a team without a world skills score (VRC
  // lists every registered team)
  worldRank: number | null;
  combinedScore: number | null;
  autonomousSkills: number | null;
  driverSkills: number | null;
  highestAutonomousSkills: number | null;
  highestDriverSkills: number | null;
  organization: string;
  region: string;
  country: string;
  matchType?: string;
  grade: string;
  // VRC only: strength score this season (null: no analysed event yet)
  strength?: number | null;
  tier?: string | null;
  strengthEvents?: number;   // events the score is based on (1-2: unreliable)
  ccwm?: string | null;
  winRate?: string | null;
}

export interface EventRankingsResponse {
  eventId: number;
  eventName: string;
  eventStart?: string | null;
  matchType: string;
  // Season the world skills rankings are from (the event's season)
  seasonId?: number | null;
  grade: string;
  divisionId?: number | null;
  divisionName?: string | null;
  // A division was asked for but its team list is not out yet: these are all the event's teams
  divisionPending?: boolean;
  // When the event's team list was fetched from the VEX API (ISO)
  teamsUpdatedAt?: string | null;
  // What rankings are ordered by and teamsWithRankings counts
  rankedBy?: 'strength' | 'skills';
  rankings: EventRanking[];
  total: number;
  teamsInEvent: number;
  totalTeamsInEvent: number;
  teamsWithRankings: number;
  teamsWithoutRankings: number;
  teamsWithStrength?: number | null;
  teamsWithSkills?: number;
  gradeBreakdown: {
    'High School': number;
    'Middle School': number;
    'Elementary School': number;
    'Unknown': number;
  };
}

export interface Award {
  id: number;
  title: string;
  qualifications: string[];
  placement: number;
  eventId: number;
  teamId: number;
}

export interface Program {
  id: number;
  name: string;
  code: string;
} 