// src/api/services/skillsMigration.js
//
// One-time migration of skills_standings from one row per (teamNumber,
// matchType) to one row per (teamNumber, matchType, seasonId).
//
// Before this change the table had no season. The rows of teams on the current
// season's standings are kept and tagged with the current season; all other
// VRC/VEXIQ rows are leftovers of an unknown earlier season and are deleted
// (a backup is taken by hand before deploying, and earlier seasons are loaded
// again from the VEX API through the admin page). VEXU rows were uploaded by
// hand and are never refreshed, so they are kept with seasonId 0 (unknown).

// Rows refreshed within this window of the program's latest refresh are taken
// to be the current season's standings.
const LATEST_REFRESH_WINDOW = '6 hours';

/**
 * Run the migration if the table still has the old shape. Idempotent: does
 * nothing once the seasonId column exists. Runs in one transaction.
 *
 * @param pool pg pool
 * @param currentSeasons { VRC: number|null, VEXIQ: number|null }
 * @returns {{ migrated: boolean, kept?: object, deleted?: number, vexu?: number }}
 */
export async function migrateSkillsToSeasons(pool, currentSeasons) {
  const { rows: cols } = await pool.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_name = 'skills_standings' AND column_name = 'seasonid'`
  );
  if (cols.length > 0) return { migrated: false };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE skills_standings ADD COLUMN seasonId INTEGER');

    const kept = {};
    for (const matchType of ['VRC', 'VEXIQ']) {
      const { rows: [{ n }] } = await client.query(
        'SELECT COUNT(*)::int AS n FROM skills_standings WHERE matchType = $1', [matchType]
      );
      if (n === 0) { kept[matchType] = 0; continue; }

      const seasonId = currentSeasons[matchType];
      if (!seasonId) {
        throw new Error(`no current season known for ${matchType}; cannot tag its ${n} rows`);
      }
      const result = await client.query(`
        UPDATE skills_standings SET seasonId = $2
         WHERE matchType = $1
           AND rank IS NOT NULL
           AND lastUpdated >= (
             SELECT MAX(lastUpdated) - INTERVAL '${LATEST_REFRESH_WINDOW}'
               FROM skills_standings WHERE matchType = $1 AND rank IS NOT NULL
           )
      `, [matchType, seasonId]);
      kept[matchType] = result.rowCount;
    }

    const deleted = await client.query(
      `DELETE FROM skills_standings WHERE matchType IN ('VRC', 'VEXIQ') AND seasonId IS NULL`
    );
    const other = await client.query(
      'UPDATE skills_standings SET seasonId = 0 WHERE seasonId IS NULL'
    );

    await client.query('ALTER TABLE skills_standings ALTER COLUMN seasonId SET NOT NULL');

    const { rows: pk } = await client.query(`
      SELECT constraint_name FROM information_schema.table_constraints
       WHERE table_name = 'skills_standings' AND constraint_type = 'PRIMARY KEY'
    `);
    for (const { constraint_name } of pk) {
      await client.query(`ALTER TABLE skills_standings DROP CONSTRAINT "${constraint_name}"`);
    }
    await client.query('ALTER TABLE skills_standings ADD PRIMARY KEY (teamNumber, matchType, seasonId)');

    await client.query('COMMIT');
    return { migrated: true, kept, deleted: deleted.rowCount, vexu: other.rowCount };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
