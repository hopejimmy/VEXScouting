// Alliance aggregates and win probability for the VRC match prediction card.
// Pure so it can be unit tested (`npm test`).

/** The fields of a team's performance row the prediction uses. */
export interface PredictionStats {
  strength: number;
  ccwm?: string | null;
  skills: number;
}

export interface AllianceStats {
  strength: number;
  ccwm: string;
  skills: number;
  /** Teams on the alliance without performance data. */
  missing: number;
}

export interface MatchPrediction {
  red: AllianceStats;
  blue: AllianceStats;
  redWinProb: number;
  blueWinProb: number;
  label: 'Toss Up' | 'Red Favored' | 'Red Dominant' | 'Blue Favored' | 'Blue Dominant';
}

/**
 * Averages over every team on the alliance. A team without performance data
 * (no stats this season) counts as zero in each average. Leaving it out would
 * let one strong partner carry the alliance's whole average and could flip
 * the prediction.
 */
export function allianceStats(teams: string[], stats: Record<string, PredictionStats | undefined>): AllianceStats {
  let strength = 0;
  let ccwm = 0;
  let skills = 0;
  let missing = 0;
  for (const t of teams) {
    const d = stats[t];
    if (!d) { missing++; continue; }
    strength += d.strength || 0;
    const c = parseFloat(d.ccwm ?? '0');
    ccwm += Number.isFinite(c) ? c : 0;
    skills += d.skills || 0;
  }
  const n = teams.length;
  return {
    strength: n > 0 ? Math.round(strength / n) : 0,
    ccwm: n > 0 ? (ccwm / n).toFixed(1) : '0.0',
    skills: n > 0 ? Math.round(skills / n) : 0,
    missing,
  };
}

/**
 * Win probability = red strength / (red + blue strength), 50/50 when both are
 * zero. Naive (treats Strength as ratio-scale); a calibrated logistic mapping
 * would be more honest but needs data.
 */
export function predictMatch(red: string[], blue: string[], stats: Record<string, PredictionStats | undefined>): MatchPrediction {
  const r = allianceStats(red, stats);
  const b = allianceStats(blue, stats);
  const total = r.strength + b.strength;
  const redWinProb = total > 0 ? (r.strength / total) * 100 : 50;
  const blueWinProb = 100 - redWinProb;
  let label: MatchPrediction['label'] = 'Toss Up';
  if (redWinProb > 60) label = 'Red Favored';
  if (redWinProb > 75) label = 'Red Dominant';
  if (blueWinProb > 60) label = 'Blue Favored';
  if (blueWinProb > 75) label = 'Blue Dominant';
  return { red: r, blue: b, redWinProb, blueWinProb, label };
}
