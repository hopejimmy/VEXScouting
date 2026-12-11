// src/api/services/eventRankings.js
//
// Ranking of an event's registered teams (the event rankings page).
//
// VRC: every registered team, by strength (services/analysis.js
// getTeamPerformanceV2: match play this season plus skills). Teams without a
// strength score yet (no analysed event this season) come after, by world
// skills, then by team number. Each team also gets its rank by skills alone,
// so the page can switch order without asking again.
// Other programs (VEX IQ is cooperative, no match ratings): teams with world
// skills scores, by skills, as before.

/** World skills order (rows come sorted from skillsQueries.getEventSkills). */
const key = (n) => String(n || '').toUpperCase();

/**
 * @param teams       event teams (slim: number, team_name, organization, grade)
 * @param skillsRows  skills_standings rows of these teams, in skills order
 * @param perfRows    getTeamPerformanceV2 rows (VRC), or null for skills-only
 * @returns rankings, in rank order
 */
export function buildEventRankings({ teams, skillsRows, perfRows = null }) {
  const skillsByTeam = new Map(skillsRows.map((r, i) => [key(r.teamnumber), { row: r, skillsRank: i + 1 }]));
  const teamByNumber = new Map(teams.map(t => [key(t.number), t]));

  const entry = (number) => {
    const t = teamByNumber.get(key(number));
    const s = skillsByTeam.get(key(number));
    const r = s?.row;
    return {
      teamNumber: r?.teamnumber || t?.number || number,
      teamName: r?.teamname || t?.team_name || '',
      grade: t?.grade || 'Unknown',
      organization: r?.organization || t?.organization || '',
      region: r?.eventregion || '',
      country: r?.countryregion || '',
      matchType: r?.matchtype,
      skillsRank: s ? s.skillsRank : null,
      worldRank: r ? r.rank : null,
      combinedScore: r ? r.score : null,
      autonomousSkills: r ? r.autonomousskills : null,
      driverSkills: r ? r.driverskills : null,
      highestAutonomousSkills: r ? r.highestautonomousskills : null,
      highestDriverSkills: r ? r.highestdriverskills : null,
    };
  };

  if (!perfRows) {
    return skillsRows.map((r, i) => ({ eventRank: i + 1, ...entry(r.teamnumber) }));
  }

  const perfByTeam = new Map(perfRows.map(p => [key(p.teamNumber), p]));
  const rows = teams.map(t => {
    const p = perfByTeam.get(key(t.number));
    return {
      ...entry(t.number),
      strength: p ? p.strength : null,
      tier: p ? p.tier : null,
      strengthEvents: p ? p.n : 0,
      ccwm: p ? p.ccwm : null,
      winRate: p ? p.winRate : null,
    };
  });
  const bySkills = (a, b) => (a.skillsRank ?? Infinity) - (b.skillsRank ?? Infinity);
  rows.sort((a, b) =>
    (a.strength === null) - (b.strength === null)
    || (b.strength ?? 0) - (a.strength ?? 0)
    || bySkills(a, b)
    || a.teamNumber.localeCompare(b.teamNumber, undefined, { numeric: true }));
  return rows.map((r, i) => ({ eventRank: i + 1, ...r }));
}
