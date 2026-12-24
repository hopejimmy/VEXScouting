// src/api/services/skillsQueries.js
//
// Season-scoped reads of skills_standings. Every function takes an explicit
// seasonId: a team's stats always come from that season's row (null when the
// team has no row in it), and its identity (name, organization, region) from
// its most recent season's row.

const STAT_COLUMNS = `
  s.grade, s.rank, s.score, s.autonomousSkills, s.driverSkills,
  s.highestAutonomousSkills, s.highestDriverSkills,
  s.highestAutonomousTimestamp, s.highestDriverTimestamp,
  s.highestAutonomousStopTime, s.highestDriverStopTime,
  s.lastUpdated`;

// World ranks are per grade (each grade list has its own #1), so ranked teams
// are listed grade by grade, in the order the VEX site lists the grades.
const GRADE_ORDER = `CASE s.grade WHEN 'High School' THEN 1 WHEN 'Middle School' THEN 2
  WHEN 'Elementary School' THEN 3 ELSE 4 END`;

const LIST_ORDER = `(s.rank IS NULL), ${GRADE_ORDER}, s.rank, i.teamNumber`;

/**
 * SQL for the teams of a program matching `teamFilter` (a condition on the
 * alias t, using parameters from $3 on), with identity from their latest
 * season and stats from season $2, plus `extraColumns`.
 */
const teamsSql = (teamFilter, extraColumns = '') => `
    WITH matched AS (
      SELECT DISTINCT t.teamNumber FROM skills_standings t
       WHERE t.matchType = $1 AND (${teamFilter})
    ),
    ident AS (
      SELECT DISTINCT ON (l.teamNumber)
             l.teamNumber, l.teamName, l.organization, l.eventRegion, l.countryRegion
        FROM skills_standings l
        JOIN matched m ON m.teamNumber = l.teamNumber
       WHERE l.matchType = $1
       ORDER BY l.teamNumber, l.seasonId DESC
    )
    SELECT i.teamNumber, i.teamName, i.organization, i.eventRegion, i.countryRegion,
           ${STAT_COLUMNS}${extraColumns}
      FROM ident i
      LEFT JOIN skills_standings s
        ON s.teamNumber = i.teamNumber AND s.matchType = $1 AND s.seasonId = $2`;

/** All matching teams (see teamsSql). Ranked teams first, grade by grade, by rank. */
async function teamsWithSeasonStats(pool, { matchType, seasonId, teamFilter, filterParams }) {
  const { rows } = await pool.query(
    `${teamsSql(teamFilter)} ORDER BY ${LIST_ORDER}`, [matchType, seasonId, ...filterParams]);
  return rows.map(row => formatTeam(row, matchType, seasonId));
}

const NUMBER_OR_NAME_LIKE = 'LOWER(t.teamNumber) LIKE LOWER($3) OR LOWER(t.teamName) LIKE LOWER($3)';

/** Every team whose number or name matches, within a program. */
export function searchTeams(pool, { q, matchType, seasonId }) {
  return teamsWithSeasonStats(pool, {
    matchType, seasonId,
    teamFilter: NUMBER_OR_NAME_LIKE,
    filterParams: [`%${q ?? ''}%`],
  });
}

/** Most teams of one grade a search returns; a three-digit number rarely matches more. */
export const SEARCH_PER_GRADE = 100;

/**
 * The search page's results: like searchTeams, but at most `perGrade` teams of
 * each grade, so a one-letter search does not send the whole program. The cap
 * is per grade so that the page's grade filter always has teams to show. Teams
 * kept are the closest matches: number or name equal to `q`, then starting
 * with it, then containing it; the better ranked first within each. They are
 * listed in the usual order.
 *
 * `counts` says how many matched, kept or not, by grade; teams without a rank
 * this season (or without a known grade) count as 'other'.
 */
export async function searchTopTeams(pool, { q, matchType, seasonId, perGrade = SEARCH_PER_GRADE }) {
  const text = q ?? '';
  const { rows } = await pool.query(`
    SELECT * FROM (
      SELECT c.*,
             ROW_NUMBER() OVER (PARTITION BY c.search_group ORDER BY c.closeness, c.list_position) AS group_place,
             (COUNT(*) OVER (PARTITION BY c.search_group))::int AS group_total
        FROM (${teamsSql(NUMBER_OR_NAME_LIKE, `,
           CASE WHEN s.rank IS NOT NULL AND s.grade IN ('High School', 'Middle School', 'Elementary School')
                THEN s.grade ELSE 'other' END AS search_group,
           CASE WHEN LOWER($4) IN (LOWER(i.teamNumber), LOWER(i.teamName)) THEN 1
                WHEN LOWER(i.teamNumber) LIKE LOWER($5) OR LOWER(i.teamName) LIKE LOWER($5) THEN 2
                ELSE 3 END AS closeness,
           ROW_NUMBER() OVER (ORDER BY ${LIST_ORDER}) AS list_position`)}) c
    ) g WHERE group_place <= $6 ORDER BY list_position`,
    [matchType, seasonId, `%${text}%`, text.trim(), `${text}%`, perGrade]);
  const counts = {};
  for (const row of rows) counts[row.search_group] = row.group_total;
  return { teams: rows.map(row => formatTeam(row, matchType, seasonId)), counts };
}

/** Several teams by number within a program. */
export function getTeams(pool, { teamNumbers, matchType, seasonId }) {
  return teamsWithSeasonStats(pool, {
    matchType, seasonId,
    teamFilter: 't.teamNumber = ANY($3)',
    filterParams: [teamNumbers],
  });
}

/** One team, or null if the team has no row in the program at all. */
export async function getTeam(pool, { teamNumber, matchType, seasonId }) {
  const [team] = await getTeams(pool, { teamNumbers: [teamNumber], matchType, seasonId });
  return team || null;
}

/**
 * The program a team most recently had standings in, for requests that do
 * not name one. Null if the team is unknown.
 */
export async function latestMatchTypeOf(pool, teamNumber) {
  const { rows } = await pool.query(
    `SELECT matchType FROM skills_standings WHERE teamNumber = $1
      ORDER BY seasonId DESC, lastUpdated DESC NULLS LAST LIMIT 1`,
    [teamNumber]
  );
  return rows[0]?.matchtype || null;
}

/** Driver skills, world rank and grade of the given teams in one season (match-up cards). */
export async function getSkillsBatch(pool, { teamNumbers, matchType, seasonId }) {
  const { rows } = await pool.query(
    `SELECT teamNumber, highestDriverSkills, rank, grade
       FROM skills_standings
      WHERE teamNumber = ANY($1) AND matchType = $2 AND seasonId = $3`,
    [teamNumbers, matchType, seasonId]
  );
  return rows.map(r => ({
    teamNumber: r.teamnumber,
    highestDriverSkills: r.highestdriverskills,
    rank: r.rank,
    grade: r.grade,
  }));
}

/** Map of teamNumber -> { rank, grade } (world rank in one season) for match list enrichment. */
export async function getRankMap(pool, { teamNumbers, matchType, seasonId }) {
  const rows = await getSkillsBatch(pool, { teamNumbers, matchType, seasonId });
  return new Map(rows.map(r => [r.teamNumber, { rank: r.rank, grade: r.grade }]));
}

/**
 * Season rows of the given teams that have a score, best first: event
 * rankings. Sorted by combined score, then autonomous, driver, world rank.
 */
export async function getEventSkills(pool, { teamNumbers, matchType, seasonId }) {
  const { rows } = await pool.query(`
    SELECT * FROM skills_standings
     WHERE teamNumber = ANY($1) AND matchType = $2 AND seasonId = $3
       AND score IS NOT NULL
     ORDER BY score DESC, highestAutonomousSkills DESC, highestDriverSkills DESC, rank ASC
  `, [teamNumbers, matchType, seasonId]);
  return rows;
}

// What a rankings list can be ordered by. Fixed SQL, never user input.
const RANKING_SORTS = {
  overall: 's.rank ASC',
  driver: 's.driverSkills DESC NULLS LAST',
  autonomous: 's.autonomousSkills DESC NULLS LAST',
};
export const RANKING_SORT_KEYS = Object.keys(RANKING_SORTS);

/** Text to match literally inside a LIKE pattern. */
const likeText = (text) => text.replace(/[\\%_]/g, '\\$&');

/**
 * One page of a grade's world skills ranking in a season, best first.
 *
 * `country` and `region` narrow the list; `sort` orders it. Each team's
 * `position` is its place in that list (ties share a place). `q` (team number
 * or name) only picks which rows are returned, so a team found by name still
 * shows its real position.
 */
export async function getRankings(pool, {
  matchType, seasonId, grade, country = null, region = null, q = '', sort = 'overall', page = 1, pageSize = 50,
}) {
  const order = RANKING_SORTS[sort];
  const list = `
    WITH list AS (
      SELECT s.teamNumber, s.teamName, s.organization, s.eventRegion, s.countryRegion, ${STAT_COLUMNS},
             (RANK() OVER (ORDER BY ${order}))::int AS position
        FROM skills_standings s
       WHERE s.matchType = $1 AND s.seasonId = $2 AND s.grade = $3 AND s.rank IS NOT NULL
         AND ($4::text IS NULL OR s.countryRegion = $4)
         AND ($5::text IS NULL OR s.eventRegion = $5)
    ), found AS (
      SELECT * FROM list
       WHERE $6::text = '' OR LOWER(teamNumber) LIKE LOWER($7) OR LOWER(teamName) LIKE LOWER($7)
    )`;
  const params = [matchType, seasonId, grade, country, region, q, `%${likeText(q)}%`];
  const [{ rows }, { rows: [{ total }] }] = await Promise.all([
    pool.query(`${list} SELECT * FROM found ORDER BY position, rank, teamNumber LIMIT $8 OFFSET $9`,
      [...params, pageSize, (page - 1) * pageSize]),
    pool.query(`${list} SELECT COUNT(*)::int AS total FROM found`, params),
  ]);
  return { teams: rows.map(row => ({ ...formatTeam(row, matchType, seasonId), position: row.position })), total };
}

/**
 * Countries and their regions in a grade's world ranking, for the filters:
 * { countries: [{ name, teams, regions: [{ name, teams }] }], teams, lastUpdated }.
 * Both lists are alphabetical.
 */
export async function getRankingPlaces(pool, { matchType, seasonId, grade }) {
  const { rows } = await pool.query(`
    SELECT countryRegion, eventRegion, COUNT(*)::int AS teams, MAX(lastUpdated) AS lastupdated
      FROM skills_standings
     WHERE matchType = $1 AND seasonId = $2 AND grade = $3 AND rank IS NOT NULL
     GROUP BY countryRegion, eventRegion
  `, [matchType, seasonId, grade]);

  const byName = (a, b) => a.name.localeCompare(b.name);
  const countries = new Map();
  let teams = 0;
  let lastUpdated = null;
  for (const row of rows) {
    teams += row.teams;
    if (row.lastupdated && (!lastUpdated || row.lastupdated > lastUpdated)) lastUpdated = row.lastupdated;
    if (!row.countryregion) continue;
    const country = countries.get(row.countryregion) ?? { name: row.countryregion, teams: 0, regions: [] };
    country.teams += row.teams;
    if (row.eventregion) country.regions.push({ name: row.eventregion, teams: row.teams });
    countries.set(country.name, country);
  }
  return {
    countries: [...countries.values()].map(c => ({ ...c, regions: c.regions.sort(byName) })).sort(byName),
    teams,
    lastUpdated,
  };
}

/** Seasons of a program that have standings: [{ seasonId, teams, lastUpdated }], newest first. */
export async function listSeasonsWithData(pool, matchType) {
  const { rows } = await pool.query(`
    SELECT seasonId, COUNT(*)::int AS teams, MAX(lastUpdated) AS lastupdated
      FROM skills_standings
     WHERE matchType = $1 AND seasonId > 0
     GROUP BY seasonId
     ORDER BY seasonId DESC
  `, [matchType]);
  return rows.map(r => ({ seasonId: r.seasonid, teams: r.teams, lastUpdated: r.lastupdated }));
}

export function formatTeam(row, matchType, seasonId) {
  return {
    teamNumber: row.teamnumber,
    teamName: row.teamname,
    organization: row.organization,
    eventRegion: row.eventregion,
    city: row.eventregion?.split(',')[0]?.trim() || '',
    country: row.countryregion || '',
    countryRegion: row.countryregion,
    grade: row.grade ?? null,
    rank: row.rank,
    score: row.score,
    autonomousSkills: row.autonomousskills,
    driverSkills: row.driverskills,
    highestAutonomousSkills: row.highestautonomousskills,
    highestDriverSkills: row.highestdriverskills,
    highestAutonomousTimestamp: row.highestautonomoustimestamp,
    highestDriverTimestamp: row.highestdrivertimestamp,
    highestAutonomousStopTime: row.highestautonomousstoptime,
    highestDriverStopTime: row.highestdriverstoptime,
    matchType,
    seasonId,
    lastUpdated: row.lastupdated,
  };
}
