import express from 'express';
import { Readable } from 'stream';
import cors from 'cors';
import pg from 'pg';
import multer from 'multer';
import csv from 'csv-parser';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { ensureTeamAnalysis, getTeamPerformance, getTeamPerformanceV2, backfillEventSeasons, backfillEventStats, saveEventStats } from './services/analysis.js';
import { createStrengthCache, strengthDataChanged } from './services/strengthCache.js';
import { analysisWorker } from './services/analysis-worker.js';
import { publicLimiter, authLimiter, adminLimiter, supportLimiter } from './middleware/rateLimiter.js';
import { aiCrawlerGuard } from './middleware/aiCrawlers.js';
import { getCurrentSeasonId } from './services/seasonResolver.js';
import { ROBOTEVENTS_API_BASE } from './config/robotevents.js';
import cron from 'node-cron';
import { startDailyRefresh, startSeasonSync, startGradeBackfill, jobState, SKILLS_PROGRAMS } from './services/skillsRefresh.js';
import { migrateSkillsToSeasons } from './services/skillsMigration.js';
import * as skillsQueries from './services/skillsQueries.js';
import { parseRankingsQuery, RankingsParamError } from './services/rankingsParams.js';
import { buildEventRankings } from './services/eventRankings.js';
import { supportedPrograms, FALLBACK_PROGRAMS, SUPPORTED_MATCH_TYPES, SUPPORTED_PROGRAMS } from './services/programs.js';
import { re, ReError } from './services/reClient.js';
import { reData, eventPhase } from './services/reData.js';
import { createEventSync, SYNC_PROGRAMS } from './services/eventSync.js';
import { createMirror } from './services/mirror.js';
import { createLive, createLiveStore, LiveError } from './services/live.js';
import { createEventExtras, maxAgeFor, ExtrasBusyError } from './services/eventExtras.js';
import { parseSearch, searchEvents, searchKey, createSearchCache, SearchError, redactUrl } from './services/eventSearch.js';
import Stripe from 'stripe';
import { createSupport, SupportInputError } from './services/support.js';

// Background sync of current-season events (services/eventSync.js); created
// once the database pool exists. `mirror` reads from it (services/mirror.js).
let eventSync = null;
let mirror = null;
// VRC strength scores per season, computed again when their data changes
const strengthCache = createStrengthCache({ compute: (seasonId) => getTeamPerformanceV2(pool, null, seasonId) });
// Voluntary support through Stripe (services/support.js); created once the
// database pool exists.
let support = null;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load environment variables from .env file
dotenv.config({ path: path.join(__dirname, '../..', '.env') });

// Debug: Print environment variables (excluding sensitive data)
console.log('Environment variables loaded:', {
  NODE_ENV: process.env.NODE_ENV,
  PORT: process.env.PORT,
  CURRENT_SEASON_ID: process.env.CURRENT_SEASON_ID,
  hasApiToken: !!process.env.ROBOTEVENTS_API_TOKEN,
  hasJwtSecret: !!process.env.JWT_SECRET,
  hasDatabaseUrl: !!process.env.DATABASE_URL,
  hasPostgresHost: !!process.env.POSTGRES_HOST
});

const app = express();

// Trust proxy headers (Railway, Vercel, etc.) so express-rate-limit
// sees real client IPs instead of the reverse-proxy IP.
app.set('trust proxy', 1);

// --- CRITICAL DEBUGGING ---
// 1. Global Crash Handlers
process.on('uncaughtException', (err) => {
  console.error('🔥 CRITICAL UNCAUGHT EXCEPTION:', err);
  // In production, you typically want to exit, but for debugging we'll log hard.
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('🔥 UNHANDLED REJECTION:', reason);
});

// Logger removed (moved below body parser)

const PORT = process.env.PORT || 3000;
const { Pool } = pg;

// Middleware
const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);

    const allowedOrigins = [
      'http://localhost:3001',
      'http://localhost:3000',
      'http://127.0.0.1:3001',
      'https://localhost:3001'
    ];

    if (process.env.NODE_ENV === 'production') {
      // Add production frontend URL if configured
      if (process.env.FRONTEND_URL) {
        allowedOrigins.push(process.env.FRONTEND_URL);
      }

      // Allow all Vercel deployment URLs (both main and preview deployments)
      if (origin.includes('.vercel.app')) {
        return callback(null, true);
      }

      // Allow custom domains
      if (origin.includes('vexscouting.ca')) {
        return callback(null, true);
      }
    }

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    console.log('CORS blocked origin:', origin);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
  optionsSuccessStatus: 200
};

// First, so a refused crawler costs no rate-limit slot, database or VEX API call.
app.use(aiCrawlerGuard);
app.use(cors(corsOptions));
// Stripe's webhook needs the raw body to check its signature, so it is
// registered before the JSON body parser.
app.post('/api/support/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  if (!support || !process.env.STRIPE_WEBHOOK_SECRET || !process.env.STRIPE_SECRET_KEY) {
    return res.status(404).json({ error: 'Not found' });
  }
  try {
    const result = await support.handleWebhook(req.body, req.get('stripe-signature'));
    res.json({ received: true, recorded: result.recorded });
  } catch (err) {
    if (err instanceof SupportInputError) return res.status(400).json({ error: 'Invalid signature' });
    console.error('[support] webhook failed:', err.message);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});
app.use(express.json());

// Rate limiting
app.use('/api', publicLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/admin', adminLimiter);

// --- REQUEST LOGGER ---
// Development logs every request. Production logs only failed (5xx) or slow
// requests: logging every request ran into Railway's log rate limit under
// load. Request bodies are never logged (they include login passwords), nor
// the user's position in an event search (near=).
const LOG_ALL_REQUESTS = process.env.NODE_ENV !== 'production' || process.env.LOG_REQUESTS === '1';
app.use((req, res, next) => {
  const started = Date.now();
  if (LOG_ALL_REQUESTS) console.log(`📥 [${req.method}] ${redactUrl(req.url)}`);
  res.on('finish', () => {
    const ms = Date.now() - started;
    if (!LOG_ALL_REQUESTS && (res.statusCode >= 500 || ms > 3000)) {
      console.log(`📥 [${req.method}] ${redactUrl(req.url)} → ${res.statusCode} in ${ms}ms`);
    }
  });
  next();
});
// ---------------------------

// JWT Authentication Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }
    req.user = user;
    next();
  });
}

// Role-based authorization middleware
function requireRole(role) {
  return (req, res, next) => {
    if (!req.user || req.user.role !== role) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

// PostgreSQL connection configuration with Railway support
const POOL_MAX = parseInt(process.env.POOL_MAX || '20', 10);

const basePoolConfig = {
  max: POOL_MAX,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  statement_timeout: 30000,
};

let pool;
try {
  if (process.env.DATABASE_URL) {
    // Production/Railway environment - use DATABASE_URL
    console.log('🔗 Using Railway DATABASE_URL connection string');
    console.log('🌍 Environment: production');
    console.log(`🔗 Database: Railway PostgreSQL (pool max: ${POOL_MAX})`);

    const isPrivateNetwork = process.env.DATABASE_URL.includes('railway.internal');

    pool = new Pool({
      ...basePoolConfig,
      connectionString: process.env.DATABASE_URL,
      ssl: isPrivateNetwork ? false : { rejectUnauthorized: false },
    });
  } else if (process.env.POSTGRES_HOST) {
    // Development environment - use individual variables
    console.log('🔗 Using individual database environment variables');
    console.log('🌍 Environment: development');
    console.log(`🔗 Database: Local connection (pool max: ${POOL_MAX})`);

    pool = new Pool({
      ...basePoolConfig,
      host: process.env.POSTGRES_HOST || 'localhost',
      port: parseInt(process.env.POSTGRES_PORT) || 5432,
      database: process.env.POSTGRES_DB || 'vexscouting',
      user: process.env.POSTGRES_USER || 'postgres',
      password: process.env.POSTGRES_PASSWORD || 'postgres',
      ssl: false,
    });
  } else {
    // Fallback to default local PostgreSQL
    console.log('🔗 Using default local PostgreSQL configuration');
    console.log('🌍 Environment: development (fallback)');
    console.log(`🔗 Database: Local default (pool max: ${POOL_MAX})`);

    pool = new Pool({
      ...basePoolConfig,
      host: 'localhost',
      port: 5432,
      database: 'vexscouting',
      user: 'postgres',
      password: 'postgres',
      ssl: false,
    });
  }
} catch (error) {
  console.error('❌ Failed to create database pool:', error);
}

// Support (donations): offered only with SUPPORT_ON=on and a Stripe key.
// The key's mode is logged, never the key.
{
  const key = process.env.STRIPE_SECRET_KEY;
  support = createSupport({
    pool,
    stripe: key ? new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: 'VEX Scouting', url: 'https://www.vexscouting.ca' } }) : null,
    enabled: process.env.SUPPORT_ON === 'on',
    siteUrl: process.env.SUPPORT_SITE_URL || process.env.FRONTEND_URL || 'http://localhost:3001',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    portalUrl: process.env.STRIPE_PORTAL_URL || null,
  });
  // sk_ = secret key, rk_ = restricted key (recommended for live)
  const mode = !key ? 'no key' : /^(sk|rk)_live_/.test(key) ? 'live' : /^(sk|rk)_test_/.test(key) ? 'test' : 'unknown key type';
  console.log(`[support] ${support.offered() ? 'on' : 'off'} (Stripe: ${mode}; webhook: ${process.env.STRIPE_WEBHOOK_SECRET ? 'set' : 'not set'})`);
}

// Global DB trace
if (pool) {
  pool.on('error', (err, client) => {
    console.error('❌ Unexpected error on idle client', err);
    // Don't exit, just log.
  });
}

// Test database connection with better error handling
async function testDatabaseConnection() {
  try {
    console.log('🔍 Testing database connection...');
    // Set a short timeout for the test to avoid hanging
    const client = await pool.connect();

    // Check connection with explicit timeout
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Connection test timed out after 2000ms')), 2000)
    );
    const queryPromise = client.query('SELECT NOW()');

    const result = await Promise.race([queryPromise, timeoutPromise]);
    console.log('✅ Database connection successful:', result.rows[0]);
    client.release();
    return true;
  } catch (error) {
    console.error('❌ Database connection failed:', error.message);
    console.error('🔧 Please check your database configuration and ensure the database server is running');

    if (process.env.DATABASE_URL) {
      console.error('🔧 Railway DATABASE_URL format should be: postgresql://user:password@host:port/database');
    } else {
      console.error('🔧 For local development, ensure PostgreSQL is running on localhost:5432');
    }

    return false;
  }
}

// In-memory cache for team division assignments.
// Hits (resolved divisionId): cached for the process lifetime — division
// assignments don't change once published.
// Misses (divisionId === null): NOT cached. RobotEvents publishes division
// data progressively (matches first, then rankings); a null answer today can
// become a real answer tomorrow, and a permanent negative cache would freeze
// every team in the "unknown division" state until the dyno restarted.
// Key: "eventId:TEAMNUMBER" → value: { divisionId: number, divisionName: string }
const divisionCache = new Map();

// Run the skills_standings season migration. A failure is logged loudly but
// does not stop the server: everything except skills data keeps working, and
// the next start retries the migration.
async function migrateSkillsStandings() {
  try {
    const currentSeasons = {
      VRC: await getCurrentSeasonId(pool, 1),
      VEXIQ: await getCurrentSeasonId(pool, 41),
    };
    const result = await migrateSkillsToSeasons(pool, currentSeasons);
    if (result.migrated) {
      console.log(`✅ skills_standings migrated to per-season rows: kept ${JSON.stringify(result.kept)} as current season ` +
        `${JSON.stringify(currentSeasons)}, deleted ${result.deleted} rows of earlier seasons, tagged ${result.vexu} VEXU rows season 0`);
    }
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_skills_season_rank ON skills_standings (matchType, seasonId, rank)`);
    // World ranks are per grade; rows synced before this column existed get
    // their grade from the backfill started after the server is up.
    await pool.query(`ALTER TABLE skills_standings ADD COLUMN IF NOT EXISTS grade TEXT`);
  } catch (error) {
    console.error('🔥 skills_standings season migration FAILED — skills data will not load until it succeeds:', error);
  }
}

const PROGRAM_IDS = { VRC: 1, VEXIQ: 41, VEXU: 4 };
const EVENT_PROGRAM_CODES = { 1: 'VRC', 41: 'VEXIQ', 4: 'VEXU' };

/**
 * Season to read skills for: the `season` query value when given, else the
 * program's current season. VEXU has no tracked current season; its legacy
 * uploaded rows live in season 0.
 */
async function resolveSkillsSeason(matchType, season) {
  const requested = parseInt(season, 10);
  if (Number.isInteger(requested) && requested >= 0) return requested;
  if (matchType === 'VRC' || matchType === 'VEXIQ') {
    return await getCurrentSeasonId(pool, PROGRAM_IDS[matchType]);
  }
  return 0;
}

/**
 * Season to read skills for on an event page: the `season` query value when
 * given, else the event's season from the VEX API, else the program's current
 * season.
 */
async function resolveEventSkillsSeason(eventId, matchType, season) {
  if (season !== undefined && season !== '') return resolveSkillsSeason(matchType, season);
  try {
    const event = await reData.event(eventId);
    if (event?.season?.id) return event.season.id;
  } catch (err) {
    console.warn(`Could not read the season of event ${eventId}: ${err.message}`);
  }
  return resolveSkillsSeason(matchType);
}

/**
 * All seasons of a program from the VEX API (cached a day), most recent first:
 * [{ id, name, start, end }]. Throws if the API cannot be reached.
 */
async function fetchProgramSeasons(matchType) {
  return reData.programSeasons(matchType);
}

/**
 * Answer a failed VEX API read: 503 when the API is over quota (and no cached
 * copy exists), 404 when it does not know the thing, else `status`.
 */
function sendVexError(res, err, message, status = 500) {
  if (err instanceof ReError && err.status === 503) {
    return res.status(503).json({ error: 'VEX event data is busy right now. Please try again in a moment.' });
  }
  if (err instanceof ReError && err.status === 404) {
    return res.status(404).json({ error: `${message}: not found on the VEX events site` });
  }
  console.error(`${message}:`, err);
  return res.status(status).json({ error: message, details: err.message });
}

/** A list from the VEX API, or [] if it fails for any reason except quota. */
async function listOrEmpty(promise, what) {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof ReError && err.status === 503) throw err;
    console.warn(`${what} unavailable: ${err.message}`);
    return [];
  }
}

/**
 * Run `fn(matchType, seasonId)` for one program (with the requested or current
 * season), or, when no program is given, for every program in turn with its
 * current season, concatenating the results. Old clients did not send a
 * program; new ones always do.
 */
async function forSkillsPrograms(matchType, season, fn) {
  if (matchType) return fn(matchType, await resolveSkillsSeason(matchType, season));
  const all = [];
  for (const mt of SUPPORTED_MATCH_TYPES) {
    all.push(...await fn(mt, await resolveSkillsSeason(mt)));
  }
  return all;
}

// Initialize database schema
async function initializeDatabase() {
  try {
    console.log('📊 Initializing database schema...');

    // First test the connection
    const connected = await testDatabaseConnection();
    if (!connected) {
      throw new Error('Database connection test failed');
    }

    // Create skills_standings table with composite primary key
    await pool.query(`
      CREATE TABLE IF NOT EXISTS skills_standings (
        teamNumber TEXT NOT NULL,
        teamName TEXT,
        organization TEXT,
        eventRegion TEXT,
        countryRegion TEXT,
        rank INTEGER,
        score INTEGER,
        autonomousSkills INTEGER,
        driverSkills INTEGER,
        highestAutonomousSkills INTEGER,
        highestDriverSkills INTEGER,
        highestAutonomousTimestamp TEXT,
        highestDriverTimestamp TEXT,
        highestAutonomousStopTime INTEGER,
        highestDriverStopTime INTEGER,
        matchType TEXT NOT NULL DEFAULT 'VRC',
        lastUpdated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        seasonId INTEGER NOT NULL,
        PRIMARY KEY (teamNumber, matchType, seasonId)
      )
    `);

    // Add the matchType column if it doesn't exist (for existing databases)
    await pool.query(`
      ALTER TABLE skills_standings 
      ADD COLUMN IF NOT EXISTS matchType TEXT DEFAULT 'VRC'
    `);

    // Create events table for caching
    await pool.query(`
      CREATE TABLE IF NOT EXISTS events (
        sku TEXT PRIMARY KEY,
        name TEXT,
        seasonId INTEGER,
        start_date TIMESTAMP,
        processed BOOLEAN DEFAULT false,
        last_updated TIMESTAMP
      )
    `);
    // STATS_VERSION its team ratings were calculated with (services/analysis.js)
    await pool.query('ALTER TABLE events ADD COLUMN IF NOT EXISTS stats_version INTEGER');

    // Create team_event_stats table for performance metrics
    await pool.query(`
      CREATE TABLE IF NOT EXISTS team_event_stats (
        team_number TEXT,
        sku TEXT REFERENCES events(sku),
        opr FLOAT,
        dpr FLOAT,
        ccwm FLOAT,
        win_rate FLOAT,
        rank INTEGER,
        wins INTEGER,
        losses INTEGER,
        ties INTEGER,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (team_number, sku)
      )
    `);

    // Create tracked_teams table for background analysis syncing
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tracked_teams (
        team_number VARCHAR(20) PRIMARY KEY,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create events table for caching
    await pool.query(`
      CREATE TABLE IF NOT EXISTS events (
        sku TEXT PRIMARY KEY,
        name TEXT,
        seasonId INTEGER,
        start_date TIMESTAMP,
        processed BOOLEAN DEFAULT false
      )
    `);

    // Create team_event_stats table for performance metrics
    await pool.query(`
      CREATE TABLE IF NOT EXISTS team_event_stats (
        team_number TEXT,
        sku TEXT REFERENCES events(sku),
        opr FLOAT,
        dpr FLOAT,
        ccwm FLOAT,
        win_rate FLOAT,
        rank INTEGER,
        wins INTEGER,
        losses INTEGER,
        ties INTEGER,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (team_number, sku)
      )
    `);

    // Create authentication tables
    await pool.query(`
      CREATE TABLE IF NOT EXISTS roles (
        id SERIAL PRIMARY KEY,
        name VARCHAR(50) UNIQUE NOT NULL,
        description TEXT,
        active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS permissions (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) UNIQUE NOT NULL,
        description TEXT,
        resource VARCHAR(50) NOT NULL,
        action VARCHAR(50) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(50) UNIQUE NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role_id INTEGER REFERENCES roles(id),
        active BOOLEAN DEFAULT true,
        last_login TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS role_permissions (
        role_id INTEGER REFERENCES roles(id) ON DELETE CASCADE,
        permission_id INTEGER REFERENCES permissions(id) ON DELETE CASCADE,
        granted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (role_id, permission_id)
      )
    `);

    // Create season_config table for caching auto-detected season IDs
    await pool.query(`
      CREATE TABLE IF NOT EXISTS season_config (
        program TEXT PRIMARY KEY,
        season_id INTEGER NOT NULL,
        season_name TEXT,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Insert default roles if they don't exist
    await pool.query(`
      INSERT INTO roles (name, description) VALUES 
      ('admin', 'Full access to all features including user management')
      ON CONFLICT (name) DO NOTHING
    `);

    await pool.query(`
      INSERT INTO roles (name, description) VALUES 
      ('guest', 'Basic access excluding upload and user management')
      ON CONFLICT (name) DO NOTHING
    `);

    // Insert default permissions if they don't exist
    const permissions = [
      ['teams:search', 'Search and view teams', 'teams', 'search'],
      ['teams:compare', 'Compare teams', 'teams', 'compare'],
      ['teams:favorites', 'Manage favorite teams', 'teams', 'favorites'],
      ['upload:create', 'Upload data files', 'upload', 'create'],
      ['users:read', 'View users', 'users', 'read'],
      ['users:create', 'Create users', 'users', 'create'],
      ['users:update', 'Update users', 'users', 'update'],
      ['users:delete', 'Delete users', 'users', 'delete'],
      ['roles:read', 'View roles', 'roles', 'read'],
      ['roles:create', 'Create roles', 'roles', 'create'],
      ['roles:update', 'Update roles', 'roles', 'update'],
      ['roles:delete', 'Delete roles', 'roles', 'delete'],
      ['admin:access', 'Access admin panel', 'admin', 'access'],
      ['admin:users', 'Manage users in admin panel', 'admin', 'users'],
      ['admin:roles', 'Manage roles in admin panel', 'admin', 'roles'],
      ['admin:settings', 'Manage system settings', 'admin', 'settings'],
      ['admin:database', 'View database status', 'admin', 'database']
    ];

    for (const [name, description, resource, action] of permissions) {
      await pool.query(`
        INSERT INTO permissions (name, description, resource, action) VALUES ($1, $2, $3, $4)
        ON CONFLICT (name) DO NOTHING
      `, [name, description, resource, action]);
    }

    // Assign all permissions to admin role
    const adminRoleResult = await pool.query(`SELECT id FROM roles WHERE name = 'admin'`);
    const permissionsResult = await pool.query(`SELECT id FROM permissions`);

    if (adminRoleResult.rows.length > 0) {
      const adminRoleId = adminRoleResult.rows[0].id;
      for (const permission of permissionsResult.rows) {
        await pool.query(`
          INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)
          ON CONFLICT (role_id, permission_id) DO NOTHING
        `, [adminRoleId, permission.id]);
      }
    }

    // Assign basic permissions to guest role
    const guestRoleResult = await pool.query(`SELECT id FROM roles WHERE name = 'guest'`);
    const basicPermissions = ['teams:search', 'teams:compare', 'teams:favorites'];

    if (guestRoleResult.rows.length > 0) {
      const guestRoleId = guestRoleResult.rows[0].id;
      for (const permName of basicPermissions) {
        const permResult = await pool.query(`SELECT id FROM permissions WHERE name = $1`, [permName]);
        if (permResult.rows.length > 0) {
          await pool.query(`
            INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)
            ON CONFLICT (role_id, permission_id) DO NOTHING
          `, [guestRoleId, permResult.rows[0].id]);
        }
      }
    }

    // Create default admin user if no admin exists
    const adminCheck = await pool.query(`
      SELECT u.* FROM users u 
      JOIN roles r ON u.role_id = r.id 
      WHERE r.name = 'admin' AND u.active = true
    `);

    if (adminCheck.rows.length === 0) {
      const hashedPassword = await bcrypt.hash('admin123!', 10);
      const adminRoleId = adminRoleResult.rows[0].id;

      await pool.query(`
        INSERT INTO users (username, email, password_hash, role_id, active)
        VALUES ('admin', 'admin@vexscouting.com', $1, $2, true)
      `, [hashedPassword, adminRoleId]);

      console.log('Default admin user created');
    }

    // Skills standings per season (one-time migration from the season-less table)
    await migrateSkillsStandings();

    // Cache of VEX API answers (services/reClient.js)
    re.attachPool(pool);
    await re.ensureSchema();
    // Live results' copies, saved while watched; the ones saved before this
    // deploy are loaded before requests are taken (waiting at most 5 s)
    // (a failure here only means live results start empty, unsaved)
    try {
      const liveStore = createLiveStore(pool);
      await liveStore.ensureSchema();
      live.attachStore(liveStore);
      if (process.env.LIVE_API !== 'off') {
        const restoring = live.restore().then(
          n => console.log(`[live] loaded ${n} saved division copies`),
          err => console.warn(`[live] loading saved copies failed: ${err.message}`));
        await Promise.race([restoring, new Promise(r => setTimeout(r, 5000).unref())]);
      }
    } catch (err) {
      console.warn(`[live] saved copies unavailable: ${err.message}`);
    }

    // Mirror of current-season events (services/eventSync.js)
    eventSync = createEventSync({
      pool,
      currentSeasons: async () => ({
        VRC: await getCurrentSeasonId(pool, 1),
        VEXIQ: await getCurrentSeasonId(pool, 41),
      }),
      budget: Number(process.env.EVENT_SYNC_BUDGET || 60),
      // VRC team ratings (strength scores) from every synced event's results
      onResults: (ev, program, matches) => program === 'VRC'
        ? saveEventStats(pool, { sku: ev.sku, seasonId: ev.season?.id ?? null, start: ev.start ?? null }, matches)
        : null,
      // Divisions the live results refreshed in the last 5 min are not fetched again
      liveMatches: (eventId, divisionId) => live.recentMatches(eventId, divisionId),
      // A finished event's skills are kept for good at its final sync
      finalSkills: (ev) => extras.storeFinalSkills(ev),
    });
    await eventSync.ensureSchema();

    // Recorded support payments (services/support.js)
    try {
      await support.ensureSchema();
    } catch (err) {
      console.warn(`[support] donations table unavailable: ${err.message}`);
    }

    // Pages read team IDs, a team's events and awards, and event details from
    // the mirror once it is complete (services/mirror.js); EVENT_SYNC_READS=off
    // sends them to the VEX API as before.
    mirror = createMirror({ pool });
    reData.attachMirror(mirror);
    console.log(`[mirror] reads ${process.env.EVENT_SYNC_READS === 'off' ? 'off (EVENT_SYNC_READS=off)' : 'on'}`);

    // Performance indexes for high-traffic endpoints
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_skills_teamNumber_lower ON skills_standings (LOWER(teamNumber))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_skills_teamName_lower ON skills_standings (LOWER(teamName))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_skills_matchType ON skills_standings (matchType)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_skills_rank ON skills_standings (rank)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_team_event_stats_team ON team_event_stats (team_number)`);
    console.log('✅ Performance indexes verified');

    console.log('✅ Database schema initialized successfully');
  } catch (error) {
    console.error('❌ Error initializing database schema:', error);
    throw error; // Re-throw to handle at startup level
  }
}

// Initialize database on startup with proper error handling
async function startApplication() {
  try {
    await initializeDatabase();
    console.log('🎉 Application initialization completed successfully');
  } catch (error) {
    console.error('❌ Database initialization failed:', error.message);
    console.error('⚠️  Server will continue to run, but database operations may fail');
    console.error('🔧 Please check your database configuration and environment variables');

    // In production, we might want to fail fast, but for debugging we'll continue
    if (process.env.NODE_ENV === 'production' && !process.env.ALLOW_DB_FAIL) {
      console.error('💥 Exiting due to database connection failure in production');
      process.exit(1);
    }
  }
}

// --- Admin Analysis Endpoints ---

// 1. Get Analysis Status
app.get('/api/admin/analysis/status', authenticateToken, requireRole('admin'), (req, res) => {
  res.json({
    isRunning: analysisWorker.isRunning,
    currentTeam: analysisWorker.currentTeam,
    progress: analysisWorker.progress
  });
});

// 2. Start Analysis
app.post('/api/admin/analysis/start', authenticateToken, requireRole('admin'), async (req, res) => {
  if (analysisWorker.isRunning) {
    return res.status(409).json({ error: 'Analysis already running' });
  }

  const { force } = req.body;

  // Start in background
  const seasonId = await getCurrentSeasonId(pool, 1); // VRC
  if (!seasonId) {
    return res.status(503).json({ error: 'Current VRC season is unavailable; try again later' });
  }
  analysisWorker.start(pool, process.env.ROBOTEVENTS_API_TOKEN, seasonId, !!force);

  res.json({ success: true, message: 'Analysis started' });
});

// 3. Stop Analysis
app.post('/api/admin/analysis/stop', authenticateToken, requireRole('admin'), (req, res) => {
  console.log('[API] /stop called'); // Debug Log
  analysisWorker.requestStop();
  res.json({ message: 'Stop requested' });
});

// 4. SSE Stream for Logs
app.get('/api/admin/analysis/stream', (req, res) => {
  console.log('[API] /stream connection attempt'); // Debug Log
  // Custom Auth for SSE which doesn't support headers easily
  const token = req.query.token;
  if (!token) {
    console.log('[API] /stream no token');
    return res.status(401).json({ error: 'Token required' });
  }

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err || user.role !== 'admin') {
      console.log('[API] /stream auth failed', err?.message);
      return res.status(403).json({ error: 'Unauthorized' });
    }

    console.log('[API] /stream connected for', user.username);

    // Auth Success - Setup Stream
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sendEvent = (data) => {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent({ type: 'info', message: `Connected to Analysis Stream` });

    const onLog = (data) => sendEvent(data);
    analysisWorker.on('log', onLog);

    req.on('close', () => {
      analysisWorker.off('log', onLog);
    });
  });
});

// Skills data jobs: the running job (with per-list progress) and recent history
app.get('/api/admin/skills-refresh/status', authenticateToken, requireRole('admin'), (req, res) => {
  res.json(jobState);
});

// Run the daily refresh (current season of each program) now
app.post('/api/admin/skills-refresh/trigger', authenticateToken, requireRole('admin'), (req, res) => {
  const started = startDailyRefresh(pool);
  if (!started) {
    return res.status(409).json({ error: 'A skills data job is already running', current: jobState.current });
  }
  res.status(202).json({ message: 'Skills refresh started', job: started.job });
});

// Event sync: progress per season, row counts and the last round
app.get('/api/admin/event-sync/status', authenticateToken, requireRole('admin'), async (req, res) => {
  if (!eventSync) return res.status(503).json({ error: 'Event sync is not initialized' });
  try {
    const status = await eventSync.status();
    // Whether pages read each season's team events and awards locally yet
    const readsOn = process.env.EVENT_SYNC_READS !== 'off';
    for (const s of status.seasons) {
      const coverage = mirror && readsOn ? await mirror.seasonCoverage(s.seasonId) : null;
      s.readsLocal = { teams: !!coverage?.teams, awards: !!coverage?.awards };
    }
    status.readsEnabled = readsOn;
    res.json(status);
  } catch (error) {
    console.error('Error reading event sync status:', error);
    res.status(500).json({ error: 'Error reading event sync status' });
  }
});

// Event sync: also mirror an earlier season (its events are synced once)
app.post('/api/admin/event-sync/seasons', authenticateToken, requireRole('admin'), async (req, res) => {
  if (!eventSync) return res.status(503).json({ error: 'Event sync is not initialized' });
  const { matchType } = req.body || {};
  const seasonId = Number(req.body?.seasonId);
  if (!SYNC_PROGRAMS.includes(matchType)) {
    return res.status(400).json({ error: `matchType must be one of ${SYNC_PROGRAMS.join(', ')}` });
  }
  if (!Number.isInteger(seasonId) || seasonId <= 0) {
    return res.status(400).json({ error: 'seasonId must be a positive integer' });
  }
  try {
    const seasons = await fetchProgramSeasons(matchType);
    if (!seasons.some(s => s.id === seasonId)) {
      return res.status(400).json({ error: `Season ${seasonId} is not a ${matchType} season` });
    }
  } catch (err) {
    return res.status(502).json({ error: `Could not verify the season with the VEX API: ${err.message}` });
  }
  try {
    await eventSync.addSeason(matchType, seasonId);
    res.status(202).json({ message: `${matchType} season ${seasonId} added; its events sync in the background` });
  } catch (error) {
    console.error('Error adding event sync season:', error);
    res.status(500).json({ error: 'Error adding the season' });
  }
});

// VEX API client: quota queue and cache statistics
app.get('/api/admin/re-cache/stats', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    res.json({ client: re.stats(), cache: await re.dbStats(), live: { ...live.stats(), enabled: process.env.LIVE_API !== 'off' }, extras: extras.stats() });
  } catch (error) {
    console.error('Error reading VEX API cache stats:', error);
    res.status(500).json({ error: 'Error reading VEX API cache stats' });
  }
});

// Seasons of a program with how much skills data each has (admin Skills Data page)
app.get('/api/admin/skills/seasons', authenticateToken, requireRole('admin'), async (req, res) => {
  const { matchType } = req.query;
  if (!SKILLS_PROGRAMS[matchType]) {
    return res.status(400).json({ error: `matchType must be one of ${Object.keys(SKILLS_PROGRAMS).join(', ')}` });
  }
  try {
    const [withData, currentSeasonId] = await Promise.all([
      skillsQueries.listSeasonsWithData(pool, matchType),
      getCurrentSeasonId(pool, PROGRAM_IDS[matchType]),
    ]);
    let vexSeasons = [];
    let vexSeasonsError = null;
    try {
      vexSeasons = (await fetchProgramSeasons(matchType)).filter(s => !s.start || new Date(s.start) <= new Date());
    } catch (err) {
      vexSeasonsError = err.message;
    }

    const byId = new Map(withData.map(d => [d.seasonId, d]));
    const seasons = vexSeasons.map(s => ({
      seasonId: s.id,
      name: s.name,
      start: s.start,
      teams: byId.get(s.id)?.teams || 0,
      lastUpdated: byId.get(s.id)?.lastUpdated || null,
      isCurrent: s.id === currentSeasonId,
    }));
    // Seasons with data that the VEX list did not include (e.g. the list failed to load)
    for (const d of withData) {
      if (!vexSeasons.some(s => s.id === d.seasonId)) {
        seasons.push({ seasonId: d.seasonId, name: null, start: null, teams: d.teams, lastUpdated: d.lastUpdated, isCurrent: d.seasonId === currentSeasonId });
      }
    }
    seasons.sort((a, b) => b.seasonId - a.seasonId);
    res.json({ matchType, currentSeasonId, seasons, vexSeasonsError });
  } catch (error) {
    console.error('Error listing skills seasons:', error);
    res.status(500).json({ error: 'Error listing skills seasons' });
  }
});

// Load or re-sync one season of skills standings from the VEX API
app.post('/api/admin/skills/sync', authenticateToken, requireRole('admin'), async (req, res) => {
  const { matchType } = req.body || {};
  const seasonId = parseInt(req.body?.seasonId, 10);
  if (!SKILLS_PROGRAMS[matchType]) {
    return res.status(400).json({ error: `matchType must be one of ${Object.keys(SKILLS_PROGRAMS).join(', ')}` });
  }
  if (!Number.isInteger(seasonId) || seasonId <= 0) {
    return res.status(400).json({ error: 'seasonId must be a positive integer' });
  }

  // The skills endpoint returns any program's season, so make sure the season
  // belongs to this program: syncing an IQ season as VRC would store IQ teams
  // as VRC teams.
  try {
    const seasons = await fetchProgramSeasons(matchType);
    if (!seasons.some(s => s.id === seasonId)) {
      return res.status(400).json({ error: `Season ${seasonId} is not a ${matchType} season` });
    }
  } catch (err) {
    return res.status(502).json({ error: `Could not verify the season with the VEX API: ${err.message}` });
  }

  const started = startSeasonSync(pool, { matchType, seasonId });
  if (!started) {
    return res.status(409).json({ error: 'A skills data job is already running', current: jobState.current });
  }
  res.status(202).json({ message: `Sync of ${matchType} season ${seasonId} started`, job: started.job });
});

// 5. Manage Tracked Teams (Get)
app.get('/api/admin/tracked-teams', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    console.log('[API] Fetching tracked teams...');
    const result = await pool.query('SELECT team_number, created_at FROM tracked_teams ORDER BY created_at DESC');
    console.log(`[API] Found ${result.rows.length} tracked teams:`, result.rows.map(r => r.team_number));
    res.json(result.rows);
  } catch (error) {
    console.error('[API] Error fetching tracked teams:', error);
    res.status(500).json({ error: 'Failed to fetch tracked teams' });
  }
});

// Configure Multer for memory storage
const upload = multer({ storage: multer.memoryStorage() });

// 6. Manage Tracked Teams (Add/Remove)
app.post('/api/admin/tracked-teams', authenticateToken, requireRole('admin'), async (req, res) => {
  const { teamNumber, action } = req.body;
  console.log(`[API] Tracked Teams Request: ${action} ${teamNumber}`);

  if (!teamNumber || (Array.isArray(teamNumber) && teamNumber.length === 0)) {
    return res.status(400).json({ error: 'Team Number(s) required' });
  }

  try {
    if (action === 'add') {
      await pool.query('INSERT INTO tracked_teams (team_number) VALUES ($1) ON CONFLICT DO NOTHING', [teamNumber]);
      console.log(`[API] Added team ${teamNumber}`);
    } else if (action === 'remove') {
      // Support batch removal if teamNumber is an array
      if (Array.isArray(teamNumber)) {
        await pool.query('DELETE FROM tracked_teams WHERE team_number = ANY($1)', [teamNumber]);
        console.log(`[API] Batch removed teams: ${teamNumber.join(', ')}`);
      } else {
        await pool.query('DELETE FROM tracked_teams WHERE team_number = $1', [teamNumber]);
        console.log(`[API] Removed team ${teamNumber}`);
      }
    }
    res.json({ success: true });
  } catch (error) {
    console.error('[API] Tracked Teams Error:', error);
    res.status(500).json({ error: 'Database error' });
  }
});

// 6.5 Import Teams from Event
app.post('/api/admin/tracked-teams/import-event', authenticateToken, requireRole('admin'), async (req, res) => {
  const { eventSku } = req.body; // Keeping param name for compatibility, but it can be ID too

  if (!eventSku) return res.status(400).json({ error: 'Event SKU or ID required' });

  try {
    console.log(`[API] Importing teams from event input: ${eventSku}`);

    let eventId = null;
    let eventName = '';

    // Check if input is numeric ID or SKU
    const isNumericId = /^\d+$/.test(eventSku);

    if (isNumericId) {
      // Direct ID lookup
      const eventRes = await re.fetch(`${ROBOTEVENTS_API_BASE}/events/${eventSku}`, {
        headers: {
          'Authorization': `Bearer ${process.env.ROBOTEVENTS_API_TOKEN}`,
          'Accept': 'application/json'
        }
      });

      if (!eventRes.ok) {
        if (eventRes.status === 404) return res.status(404).json({ error: 'Event ID not found' });
        throw new Error('Failed to fetch event details');
      }

      const eventData = await eventRes.json();
      eventId = eventData.id;
      eventName = eventData.name;

    } else {
      // SKU lookup
      const eventParams = new URLSearchParams({ sku: eventSku });
      const eventRes = await re.fetch(`${ROBOTEVENTS_API_BASE}/events?${eventParams}`, {
        headers: {
          'Authorization': `Bearer ${process.env.ROBOTEVENTS_API_TOKEN}`,
          'Accept': 'application/json'
        }
      });

      if (!eventRes.ok) throw new Error('Failed to fetch event by SKU');
      const eventData = await eventRes.json();

      if (eventData.data.length === 0) {
        return res.status(404).json({ error: 'Event SKU not found' });
      }

      eventId = eventData.data[0].id;
      eventName = eventData.data[0].name;
    }

    // 2. Fetch Teams for Event
    let allTeams = [];
    let page = 1;

    while (true) {
      const teamRes = await re.fetch(`${ROBOTEVENTS_API_BASE}/events/${eventId}/teams?page=${page}&per_page=250`, {
        headers: {
          'Authorization': `Bearer ${process.env.ROBOTEVENTS_API_TOKEN}`,
          'Accept': 'application/json'
        }
      });

      if (!teamRes.ok) throw new Error('Failed to fetch teams');
      const teamData = await teamRes.json();

      allTeams.push(...teamData.data);

      if (teamData.meta.current_page >= teamData.meta.last_page) break;
      page++;
      await new Promise(resolve => setTimeout(resolve, 500)); // Be nice to API
    }

    // 3. Insert Teams
    const teamsToAdd = allTeams.map(t => t.number);
    if (teamsToAdd.length > 0) {
      // Use batch insert logic (INSERT ... ON CONFLICT DO NOTHING)
      // Since pg library doesn't support bulk insert easily with standard param arrays without unnest or format, 
      // we'll loop or use the ANY/UNNEST approach if we were fancy. 
      // For simplicity and safety with existing pool query style:

      let addedCount = 0;
      await pool.query('BEGIN');
      for (const teamNum of teamsToAdd) {
        const res = await pool.query('INSERT INTO tracked_teams (team_number) VALUES ($1) ON CONFLICT DO NOTHING RETURNING team_number', [teamNum]);
        if (res.rowCount > 0) addedCount++;
      }
      await pool.query('COMMIT');

      return res.json({
        success: true,
        message: `Imported ${addedCount} new teams from "${eventName}"`,
        totalFound: teamsToAdd.length,
        added: addedCount
      });
    }

    res.json({ success: true, message: 'No teams found in event', added: 0 });

  } catch (error) {
    console.error('[API] Event Import Error:', error);
    await pool.query('ROLLBACK');
    res.status(500).json({ error: 'Failed to import event teams' });
  }
});

// 7. Bulk Upload Tracked Teams (CSV)

app.post('/api/admin/tracked-teams/upload', authenticateToken, requireRole('admin'), upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  const results = [];
  const stream = Readable.from(req.file.buffer.toString());

  stream
    .pipe(csv())
    .on('data', (data) => {
      // Look for common headers: 'team', 'Team', 'team_number', 'number'
      // Or if no header, maybe first column?
      // Let's assume headers or flexible mapping
      const team = data['team'] || data['Team'] || data['team_number'] || data['number'] || Object.values(data)[0];
      if (team && typeof team === 'string') {
        results.push(team.trim());
      }
    })
    .on('end', async () => {
      if (results.length === 0) {
        return res.status(400).json({ error: 'No valid teams found in CSV' });
      }

      console.log(`[API] CSV Upload: Found ${results.length} teams.`);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let added = 0;

        for (const team of results) {
          // Clean inputs
          const teamNum = team.toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (teamNum.length < 2) continue;

          const res = await client.query(
            'INSERT INTO tracked_teams (team_number) VALUES ($1) ON CONFLICT DO NOTHING RETURNING 1',
            [teamNum]
          );
          if (res.rowCount > 0) added++;
        }
        await client.query('COMMIT');

        console.log(`[API] Bulk added ${added} new teams.`);
        res.json({ success: true, count: results.length, added: added });
      } catch (err) {
        await client.query('ROLLBACK');
        console.error('CSV Import Error:', err);
        res.status(500).json({ error: 'Failed to import teams' });
      } finally {
        client.release();
      }
    })
    .on('error', (err) => {
      console.error('CSV Parsing Error:', err);
      res.status(500).json({ error: 'Failed to parse CSV' });
    });
});

// Start server with proper error handling
async function startServer() {
  console.log('--- SERVER STARTUP DEBUG (Pre-Init) ---');
  console.log(`PORT: ${PORT}`);
  console.log(`NODE_ENV: ${process.env.NODE_ENV}`);
  console.log(`DATABASE_URL Provided: ${!!process.env.DATABASE_URL}`);

  try {
    // Initialize database first
    console.log('⏳ calling startApplication()...');
    await startApplication();
    console.log('✅ startApplication() complete.');

    const server = app.listen(PORT, '0.0.0.0', () => {
      console.log(`🚀 Server running on http://0.0.0.0:${PORT}`);
      console.log(`📊 API endpoints available at http://0.0.0.0:${PORT}/api`);
      console.log(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`🔗 Database: ${process.env.DATABASE_URL ? 'Railway PostgreSQL' : 'Local connection'}`);

      // Start daily skills refresh cron job
      const cronSchedule = process.env.SKILLS_REFRESH_CRON || '0 3 * * *';
      cron.schedule(cronSchedule, () => {
        console.log('[skills-sync] Cron triggered');
        if (!startDailyRefresh(pool)) {
          console.warn('[skills-sync] Cron run skipped: another skills data job is running');
        }
      }, { timezone: 'UTC' });
      console.log(`⏰ Skills refresh cron scheduled: ${cronSchedule} (UTC)`);

      // Fill in the grade of skills rows stored before grades were kept (one-off)
      startGradeBackfill(pool).then(started => {
        if (!started) console.warn('[skills-sync] Grade backfill skipped: another skills data job is running');
        else if (started.seasons.length) console.log(`[skills-sync] Grade backfill started for ${JSON.stringify(started.seasons)}`);
      }).catch(err => console.error('[skills-sync] Grade backfill failed to start:', err.message));

      // Season of analysed events stored before it was kept (one-off; strength
      // scores count only the events of the season asked for)
      // then ratings of events synced before the sync computed them (from the
      // cache, no API calls)
      backfillEventSeasons(pool, reData.eventsBySku)
        .catch(err => console.error('[event-seasons] backfill failed:', err.message))
        .then(() => backfillEventStats(pool, (eventId, divisionId) =>
          reData.divisionMatches(eventId, divisionId, { priority: 'background' })))
        .catch(err => console.error('[event-stats] backfill failed:', err.message));

      // Mirror current-season events in the background (EVENT_SYNC=off disables it)
      if (process.env.EVENT_SYNC === 'off') {
        console.log('[event-sync] disabled (EVENT_SYNC=off)');
      } else {
        eventSync.start();
        console.log(`[event-sync] started: one round a minute, up to ${process.env.EVENT_SYNC_BUDGET || 60} background API calls each`);
      }

      // Live results: refresh watched divisions as they come due
      if (process.env.LIVE_API !== 'off') live.start();

      // Drop VEX API cache entries that expired more than a week ago
      cron.schedule('30 4 * * *', async () => {
        try {
          console.log(`[re-cache] pruned ${await re.pruneExpired()} expired entries`);
        } catch (err) {
          console.warn(`[re-cache] prune failed: ${err.message}`);
        }
      }, { timezone: 'UTC' });
    });

    // Handle server startup errors
    server.on('error', (err) => {
      console.error('❌ Server startup error:', err);
      if (err.code === 'EADDRINUSE') {
        console.error(`🔧 Port ${PORT} is already in use. Please close other applications using this port or change the PORT environment variable.`);
      }
      process.exit(1);
    });

    // Graceful shutdown
    process.on('SIGINT', () => {
      console.log('\n🛑 Shutting down server...');
      pool.end();
      console.log('Database connection closed.');
      process.exit(0);
    });

    process.on('SIGTERM', () => {
      console.log('\n🛑 Received SIGTERM, shutting down gracefully...');
      pool.end();
      console.log('Database connection closed.');
      process.exit(0);
    });

    return server;
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

// Start the application
// Start server moved to end of file

// Configure multer for file upload (Already done above)
// const upload = multer({ dest: 'uploads/' });

// Helper function to validate password strength
function validatePassword(password) {
  const minLength = 6;
  const hasNumber = /\d/;
  const hasUpperCase = /[A-Z]/;
  const hasSpecialChar = /[!@#$%^&*(),.?":{}|<>]/;

  if (password.length < minLength) {
    return { valid: false, message: 'Password must be at least 6 characters long' };
  }
  if (!hasNumber.test(password)) {
    return { valid: false, message: 'Password must contain at least one number' };
  }
  if (!hasUpperCase.test(password)) {
    return { valid: false, message: 'Password must contain at least one uppercase letter' };
  }
  if (!hasSpecialChar.test(password)) {
    return { valid: false, message: 'Password must contain at least one special character' };
  }
  return { valid: true };
}

// Authentication Routes

// Login endpoint
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    // Get user with role information
    const result = await pool.query(`
      SELECT u.*, r.name as role_name 
      FROM users u 
      JOIN roles r ON u.role_id = r.id 
      WHERE u.username = $1 AND u.active = true
    `, [username]);

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = result.rows[0];
    const isPasswordValid = await bcrypt.compare(password, user.password_hash);

    if (!isPasswordValid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Update last login
    await pool.query(`UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = $1`, [user.id]);

    // Get user permissions
    const permissionsResult = await pool.query(`
      SELECT p.name, p.resource, p.action 
      FROM permissions p
      JOIN role_permissions rp ON p.id = rp.permission_id
      WHERE rp.role_id = $1
    `, [user.role_id]);

    const permissions = permissionsResult.rows.map(p => p.name);

    // Generate JWT token
    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role_name,
        permissions: permissions
      },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role_name,
        permissions: permissions,
        lastLogin: user.last_login
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Verify token endpoint
app.get('/api/auth/verify', authenticateToken, async (req, res) => {
  try {
    // Get fresh user data
    const result = await pool.query(`
      SELECT u.*, r.name as role_name 
      FROM users u 
      JOIN roles r ON u.role_id = r.id 
      WHERE u.id = $1 AND u.active = true
    `, [req.user.id]);

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'User not found or inactive' });
    }

    const user = result.rows[0];

    // Get current permissions
    const permissionsResult = await pool.query(`
      SELECT p.name, p.resource, p.action 
      FROM permissions p
      JOIN role_permissions rp ON p.id = rp.permission_id
      WHERE rp.role_id = $1
    `, [user.role_id]);

    const permissions = permissionsResult.rows.map(p => p.name);

    res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role_name,
        permissions: permissions,
        lastLogin: user.last_login
      }
    });
  } catch (error) {
    console.error('Token verification error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Logout endpoint (client-side token removal, but we can log it)
app.post('/api/auth/logout', authenticateToken, async (req, res) => {
  try {
    // We could add token blacklisting here if needed
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// API Routes

// Protected upload endpoint - requires admin role
app.post('/api/upload', authenticateToken, requireRole('admin'), upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  // Get matchType from request body, default to 'VRC'
  const matchType = req.body.matchType || 'VRC';

  // Validate matchType
  if (!SUPPORTED_MATCH_TYPES.includes(matchType)) {
    return res.status(400).json({ error: `Invalid match type. Must be one of: ${SUPPORTED_MATCH_TYPES.join(', ')}` });
  }

  // Season the rows belong to: the given seasonId, else the program's current season.
  const seasonId = await resolveSkillsSeason(matchType, req.body.seasonId);
  if (seasonId === null || seasonId === undefined) {
    return res.status(400).json({ error: `No current season known for ${matchType}; pass seasonId` });
  }

  const results = [];
  const stream = Readable.from(req.file.buffer.toString());

  stream
    .pipe(csv())
    .on('data', (data) => results.push(data))
    .on('end', async () => {
      // A transaction needs one dedicated client
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        for (const record of results) {
          const mappedRecord = {
            rank: parseInt(record['Rank']) || 0,
            score: parseInt(record['Score']) || 0,
            autonomousSkills: parseInt(record['Autonomous Coding Skills']) || 0,
            driverSkills: parseInt(record['Driver Skills']) || 0,
            highestAutonomousSkills: parseInt(record['Highest Autonomous Coding Skills']) || 0,
            highestDriverSkills: parseInt(record['Highest Driver Skills']) || 0,
            teamNumber: record['Team Number'],
            teamName: record['Team Name'],
            organization: record['Organization'],
            eventRegion: record['Event Region'] || '',
            countryRegion: record['Country / Region'] || '',
            matchType: matchType
          };

          // Upsert query using ON CONFLICT with composite key
          await client.query(`
            INSERT INTO skills_standings (
              teamNumber, teamName, organization, eventRegion, countryRegion,
              rank, score, autonomousSkills, driverSkills,
              highestAutonomousSkills, highestDriverSkills, matchType, seasonId
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            ON CONFLICT (teamNumber, matchType, seasonId) DO UPDATE SET
              teamName = EXCLUDED.teamName,
              organization = EXCLUDED.organization,
              eventRegion = EXCLUDED.eventRegion,
              countryRegion = EXCLUDED.countryRegion,
              rank = EXCLUDED.rank,
              score = EXCLUDED.score,
              autonomousSkills = EXCLUDED.autonomousSkills,
              driverSkills = EXCLUDED.driverSkills,
              highestAutonomousSkills = EXCLUDED.highestAutonomousSkills,
              highestDriverSkills = EXCLUDED.highestDriverSkills,
              lastUpdated = CURRENT_TIMESTAMP
          `, [
            mappedRecord.teamNumber,
            mappedRecord.teamName,
            mappedRecord.organization,
            mappedRecord.eventRegion,
            mappedRecord.countryRegion,
            mappedRecord.rank,
            mappedRecord.score,
            mappedRecord.autonomousSkills,
            mappedRecord.driverSkills,
            mappedRecord.highestAutonomousSkills,
            mappedRecord.highestDriverSkills,
            mappedRecord.matchType,
            seasonId
          ]);
        }

        await client.query('COMMIT');
        if (matchType === 'VRC') strengthDataChanged(seasonId);

        // matches memory storage now, so no file to unlink

        res.json({
          message: `CSV data processed successfully for ${matchType} season ${seasonId}`,
          recordsProcessed: results.length,
          matchType: matchType,
          seasonId
        });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('CSV processing error:', error);
        res.status(500).json({ error: 'Error processing CSV file' });
      } finally {
        client.release();
      }
    });
});

// Get all teams
app.get('/api/teams', async (req, res) => {
  try {
    // ?teams=1A,2B&matchType=VEXIQ&season=196 — identity from each team's
    // latest season, stats from the requested (default: current) season.
    const { matchType, teams: teamsParam, season } = req.query;
    const teamList = teamsParam ? teamsParam.split(',').map(t => t.trim()).filter(Boolean) : null;

    const teams = await forSkillsPrograms(matchType, season, (mt, seasonId) => teamList
      ? skillsQueries.getTeams(pool, { teamNumbers: teamList, matchType: mt, seasonId })
      : skillsQueries.searchTeams(pool, { q: '', matchType: mt, seasonId }));
    res.json(teams);
  } catch (error) {
    console.error('Error fetching teams:', error);
    res.status(500).json({ error: 'Error fetching teams' });
  }
});

// Batch driver-skills lookup for VEXIQ match-up pages.
// Returns only the fields needed for per-match cards: driver skill + rank, scoped by matchType.
// MUST be defined BEFORE /api/teams/:teamNumber, otherwise Express matches "skills-batch"
// as the :teamNumber param and routes the request into the wrong handler.
app.get('/api/teams/skills-batch', async (req, res) => {
  try {
    const { teams, matchType, season } = req.query;
    if (!teams) {
      return res.status(400).json({ error: 'teams parameter required (comma-separated list)' });
    }
    if (!matchType) {
      return res.status(400).json({ error: 'matchType parameter required (e.g. VEXIQ)' });
    }

    const teamList = teams.split(',').map(t => t.trim()).filter(Boolean);
    if (teamList.length === 0) {
      return res.json([]);
    }

    const seasonId = await resolveSkillsSeason(matchType, season);
    res.json(await skillsQueries.getSkillsBatch(pool, { teamNumbers: teamList, matchType, seasonId }));
  } catch (error) {
    console.error('Error fetching skills batch:', error);
    res.status(500).json({ error: 'Error fetching skills batch' });
  }
});

// Get team by number
app.get('/api/teams/:teamNumber', async (req, res) => {
  try {
    // Identity from the team's latest season in the program; stats from the
    // requested (default: current) season, null when it has none there.
    const { teamNumber } = req.params;
    const matchType = req.query.matchType || await skillsQueries.latestMatchTypeOf(pool, teamNumber);
    const seasonId = matchType ? await resolveSkillsSeason(matchType, req.query.season) : null;
    const team = matchType
      ? await skillsQueries.getTeam(pool, { teamNumber, matchType, seasonId })
      : null;
    if (!team) {
      res.status(404).json({ error: 'Team not found' });
    } else {
      res.json(team);
    }
  } catch (error) {
    console.error('Error fetching team:', error);
    res.status(500).json({ error: 'Error fetching team' });
  }
});

// Performance Analysis Endpoint
app.get('/api/analysis/performance', async (req, res) => {
  try {
    const { teams } = req.query;
    if (!teams) {
      return res.status(400).json({ error: 'Teams parameter required (comma-separated list)' });
    }

    const teamList = teams.split(',').map(t => t.trim());
    const matchType = req.query.matchType || 'VRC';
    const seasonId = await resolveSkillsSeason(matchType, req.query.season);

    // 1. Ensure caching (Trigger orchestrator)
    // 1. Ensure caching: SKIPPED
    // Requirement: Use Admin Dashboard to pre-process data.
    // This endpoint should only read existing stats to avoid API limits during browsing.
    /*
    if (process.env.ROBOTEVENTS_API_TOKEN) { ... }
    */

    // 2. Get calculated stats
    // VRC uses v2 (CCWM/Skills/WinRate weighted with shrinkage). VEXU and any
    // other program continues to use the legacy formula until they get their
    // own v2.
    const performanceData = matchType === 'VRC'
      ? await strengthCache.get(teamList, seasonId)
      : await getTeamPerformance(pool, teamList, seasonId);

    // 3. Return results
    res.json(performanceData);

  } catch (error) {
    console.error('Analysis Error:', error);
    res.status(500).json({ error: 'Error analyzing team performance' });
  }
});

// Search teams
app.get('/api/search', async (req, res) => {
  // Any team known in the program (any season) whose number or name matches;
  // stats from the requested (default: current) season, unranked teams last.
  // At most the 100 closest matches of each grade; `total` and `counts` (by
  // grade) say how many there are.
  const { q, matchType, season } = req.query;
  try {
    const teams = [];
    const counts = {};
    await forSkillsPrograms(matchType, season, async (mt, seasonId) => {
      const found = await skillsQueries.searchTopTeams(pool, { q: q || '', matchType: mt, seasonId });
      teams.push(...found.teams);
      for (const [grade, n] of Object.entries(found.counts)) counts[grade] = (counts[grade] || 0) + n;
      return [];
    });
    res.json({ teams, total: Object.values(counts).reduce((a, b) => a + b, 0), counts });
  } catch (error) {
    console.error('Error searching teams:', error);
    res.status(500).json({ error: 'Error searching teams' });
  }
});

// Resolve which division a team belongs to at a multi-division event (e.g. World Championship).
// The frontend passes division IDs and names it already knows (from the team events response)
// as comma-separated query params, avoiding a redundant GET /events/{id} API call.
//
// GET /api/events/:eventId/teams/:teamNumber/division
//   ?divisionIds=101,102,103
//   &divisionNames=Science Division,Math Division,Technology Division
//
// Returns: { divisionId: 102, divisionName: "Math Division" }
//      or: { divisionId: null, divisionName: null }  (team not found in any division)
app.get('/api/events/:eventId/teams/:teamNumber/division', async (req, res) => {
  const { eventId, teamNumber } = req.params;
  const { divisionIds, divisionNames } = req.query;

  if (!divisionIds) {
    return res.status(400).json({ error: 'divisionIds query param is required' });
  }

  const cacheKey = `${eventId}:${teamNumber.toUpperCase()}`;
  if (divisionCache.has(cacheKey)) {
    return res.json(divisionCache.get(cacheKey));
  }

  const ids = divisionIds.split(',').map(id => parseInt(id.trim())).filter(Boolean);
  const names = divisionNames ? divisionNames.split(',').map(n => n.trim()) : [];
  const wanted = teamNumber.toUpperCase();
  const found = (divId, i) => {
    const result = { divisionId: divId, divisionName: names[i] || `Division ${divId}` };
    divisionCache.set(cacheKey, result);
    return res.json(result);
  };

  try {
    // Division rankings list exactly the teams of that division (the event
    // teams endpoint cannot be filtered by division).
    for (let i = 0; i < ids.length; i++) {
      const rankings = await listOrEmpty(reData.divisionRankings(eventId, ids[i]), `Division ${ids[i]} rankings`);
      if (rankings.some(r => r.team?.name?.toUpperCase() === wanted)) return found(ids[i], i);
    }

    // Fallback: rankings only exist once matches have been played, but the
    // match schedule is published earlier, so early in an event the team is
    // findable in match alliances.
    for (let i = 0; i < ids.length; i++) {
      const matches = await listOrEmpty(reData.divisionMatches(eventId, ids[i]), `Division ${ids[i]} matches`);
      if (matches.some(m => m.alliances.some(a => a.teams.some(t => t.team?.name?.toUpperCase() === wanted)))) {
        return found(ids[i], i);
      }
    }

    // Team not found in any division — return null but DO NOT cache. Division
    // data may be published later in the event lifecycle, and a permanent
    // negative cache would make the team's "unknown division" state stick
    // until the dyno restarts.
    return res.json({ divisionId: null, divisionName: null });

  } catch (error) {
    return sendVexError(res, error, 'Failed to resolve team division');
  }
});

// Event search for the Matches page (services/eventSearch.js): from the event
// mirror only, always narrowed, one page of at most 50 rows. Results are kept
// 5 minutes (the mirror's event lists change hourly); Express adds an ETag, so
// a repeated request is answered 304.
const eventSearchCache = createSearchCache();
app.get('/api/events', async (req, res) => {
  let params;
  try {
    params = parseSearch(req.query);
  } catch (err) {
    if (err instanceof SearchError) return res.status(400).json({ error: err.message });
    console.error('[event-search] bad query:', err.message);
    return res.status(500).json({ error: 'Error searching events' });
  }
  try {
    const key = searchKey(params);
    let result = eventSearchCache.get(key);
    if (!result) {
      result = await searchEvents(pool, params);
      eventSearchCache.set(key, result);
    }
    // With the user's position only the browser may keep it
    res.set('Cache-Control', `${params.near ? 'private' : 'public'}, max-age=300`);
    res.json(result);
  } catch (error) {
    console.error('[event-search] failed:', error.message);
    res.status(500).json({ error: 'Error searching events' });
  }
});

/**
 * An event's details for the event pages' header: name, dates, place,
 * program, season, divisions, team count and phase ('upcoming' | 'live' |
 * 'finished'). From the event mirror (Postgres) when the event is synced, so
 * usually no VEX API call; only VRC and VEX IQ events.
 */
app.get('/api/events/:eventId', async (req, res) => {
  const { eventId } = req.params;
  if (!/^\d{1,9}$/.test(eventId)) return res.status(400).json({ error: 'Invalid event ID' });
  try {
    let ev;
    try {
      ev = await reData.event(eventId);
    } catch (err) {
      if (err instanceof ReError && err.status === 404) return res.status(404).json({ error: 'Event not found on RobotEvents' });
      throw err;
    }
    const matchType = SUPPORTED_PROGRAMS[ev?.program?.id];
    if (!ev || !matchType) return res.status(404).json({ error: 'Not a VRC or VEX IQ event' });

    // The team count is a nice-to-have: leave it out rather than fail the header
    let teamCount = null;
    try {
      teamCount = (await reData.eventTeamsWithTime(eventId)).teams.length;
    } catch (err) {
      console.warn(`[event] team count of ${eventId} unavailable: ${err.message}`);
    }

    // A missing team count is usually a passing API problem: don't keep it long
    res.set('Cache-Control', `public, max-age=${teamCount === null ? 30 : 300}`);
    res.json({
      id: ev.id, sku: ev.sku, name: ev.name, start: ev.start, end: ev.end,
      matchType, season: ev.season, location: ev.location || {},
      divisions: ev.divisions || [], level: ev.level, type: ev.event_type,
      teamCount, phase: eventPhase(ev),
    });
  } catch (error) {
    sendVexError(res, error, 'Error fetching event');
  }
});

// Live results of one division: matches and rankings, refreshed while
// watched (services/live.js). Polls send If-None-Match and mostly get 304;
// X-Checked-At is when RobotEvents was last asked, X-Next-Update-At when it
// will be asked again (absent once the event is final). LIVE_API=off turns
// it off.
const live = createLive({
  loadEvent: async (eventId) => {
    try {
      const ev = await reData.event(eventId);
      return ev && SUPPORTED_PROGRAMS[ev.program?.id] ? ev : null;
    } catch (err) {
      if (err instanceof ReError && err.status === 404) return null;
      throw err;
    }
  },
});

app.get('/api/events/:eventId/live', async (req, res) => {
  if (process.env.LIVE_API === 'off') {
    res.set({ 'Retry-After': '300', 'Access-Control-Expose-Headers': 'Retry-After' });
    return res.status(503).json({ error: 'Live results are turned off' });
  }
  const { eventId } = req.params;
  const division = String(req.query.division ?? '');
  if (!/^\d{1,9}$/.test(eventId) || !/^\d{1,6}$/.test(division)) {
    return res.status(400).json({ error: 'Invalid event or division ID' });
  }
  try {
    const out = await live.get(Number(eventId), Number(division), { client: req.ip });
    res.set({
      ETag: out.etag,
      'Cache-Control': `public, max-age=${out.maxAge}`,
      'X-Checked-At': new Date(out.checkedAt).toISOString(),
      ...(out.nextUpdateAt != null && { 'X-Next-Update-At': new Date(out.nextUpdateAt).toISOString() }),
      'Access-Control-Expose-Headers': 'ETag, X-Checked-At, X-Next-Update-At',
    });
    res.vary('Accept-Encoding');   // added to the Vary: Origin set by cors
    if (live.notModified(req.get('If-None-Match'), out.etag)) return res.status(304).end();
    res.type('application/json');
    if (req.acceptsEncodings('gzip')) {   // honours gzip;q=0
      res.set('Content-Encoding', 'gzip');
      return res.send(out.gzip);
    }
    res.send(out.json);
  } catch (error) {
    const retryAfter = error instanceof LiveError ? error.retryAfter : error.status === 503 ? 5 : null;
    if (retryAfter) res.set({ 'Retry-After': String(retryAfter), 'Access-Control-Expose-Headers': 'Retry-After' });
    if (error instanceof LiveError) return res.status(error.status).json({ error: error.message });
    if (error.status === 504) {
      res.set({ 'Retry-After': '5', 'Access-Control-Expose-Headers': 'Retry-After' });
      return res.status(503).json({ error: 'Live results are slow to load, please try again in a moment' });
    }
    sendVexError(res, error, 'Error fetching live results');
  }
});

// An event's skills ranking and awards, for the hub's Skills and Awards tabs
// (services/eventExtras.js). Read through the shared cache / the event
// mirror; Express adds a weak ETag, so a poll that sends If-None-Match gets 304.
const extras = createEventExtras({
  client: re,
  db: () => pool,
  tryCharge: (n) => live.tryCharge(n),
  charge: (n) => live.charge(n),
  storeAwards: (eventId, awards) => eventSync.storeAwards(eventId, awards),
  canStoreAwards: () => !!eventSync?.state.enabled,
});

function sendExtrasError(res, error, what) {
  if (error instanceof ExtrasBusyError) {
    res.set({ 'Retry-After': String(error.retryAfter), 'Access-Control-Expose-Headers': 'Retry-After' });
    return res.status(503).json({ error: error.message });
  }
  sendVexError(res, error, what);
}

/** The event for the Skills / Awards routes, or a response already sent. */
async function extrasEvent(req, res) {
  const { eventId } = req.params;
  if (!/^\d{1,9}$/.test(eventId)) {
    res.status(400).json({ error: 'Invalid event ID' });
    return null;
  }
  let ev;
  try {
    ev = await reData.event(eventId);
  } catch (err) {
    if (err instanceof ReError && err.status === 404) {
      res.status(404).json({ error: 'Event not found' });
      return null;
    }
    throw err;
  }
  if (!ev || !SUPPORTED_PROGRAMS[ev.program?.id]) {
    res.status(404).json({ error: 'Not a VRC or VEX IQ event' });
    return null;
  }
  return ev;
}

app.get('/api/events/:eventId/skills', async (req, res) => {
  try {
    const ev = await extrasEvent(req, res);
    if (!ev) return;
    const { teams, checkedAt } = await extras.skills(ev);
    res.set('Cache-Control', `public, max-age=${maxAgeFor(ev)}`);
    res.json({ eventId: ev.id, phase: eventPhase(ev), checkedAt: checkedAt ? new Date(checkedAt).toISOString() : null, teams });
  } catch (error) {
    sendExtrasError(res, error, 'Error fetching event skills');
  }
});

app.get('/api/events/:eventId/awards', async (req, res) => {
  try {
    const ev = await extrasEvent(req, res);
    if (!ev) return;
    const { awards, syncedAt } = await extras.awards(ev);
    res.set('Cache-Control', `public, max-age=${maxAgeFor(ev)}`);
    res.json({ eventId: ev.id, phase: eventPhase(ev), syncedAt, awards });
  } catch (error) {
    sendExtrasError(res, error, 'Error fetching event awards');
  }
});

// Get event rankings - teams in a specific event with their world rankings
app.get('/api/events/:eventId/rankings', async (req, res) => {
  const { eventId } = req.params;
  const { grade, divisionId, divisionName } = req.query;
  let parsedDivisionId = divisionId ? parseInt(divisionId) : null;

  try {
    let eventInfo;
    try {
      eventInfo = await reData.event(eventId);
    } catch (err) {
      if (err instanceof ReError && err.status === 404) {
        return res.status(404).json({ error: 'Event not found on RobotEvents' });
      }
      throw err;
    }

    // The event's own program wins over the query (a link without matchType
    // used to fall back to VRC and show a VEX IQ event as empty).
    const matchType = EVENT_PROGRAM_CODES[eventInfo?.program?.id] || req.query.matchType || 'VRC';

    // An event with one division: the division is the whole event, so there
    // is nothing to filter (its rankings and schedule are empty before the
    // event, which used to filter every team out).
    if (parsedDivisionId && (eventInfo?.divisions?.length ?? 0) <= 1) parsedDivisionId = null;

    // Step 1a: Teams of the requested division. The event teams endpoint cannot
    // be filtered by division; division rankings list exactly its teams.
    let divisionTeamNumbers = null;
    let divisionPending = false;
    if (parsedDivisionId) {
      const rankings = await listOrEmpty(reData.divisionRankings(eventId, parsedDivisionId), 'Division rankings');
      divisionTeamNumbers = new Set(rankings.map(r => r.team?.name?.toUpperCase()).filter(Boolean));

      // Fallback: rankings only exist once matches have been played; before
      // that, take division membership from the published match schedule.
      if (divisionTeamNumbers.size === 0) {
        const matches = await listOrEmpty(reData.divisionMatches(eventId, parsedDivisionId), 'Division matches');
        matches.forEach(m => m.alliances.forEach(a => a.teams.forEach(t => {
          if (t.team?.name) divisionTeamNumbers.add(t.team.name.toUpperCase());
        })));
      }
    }

    // Step 1b: All teams registered for the event (grades and team details);
    // narrowed to the division below when one was requested.
    // From the event mirror when its copy is recent enough (no VEX API call).
    const eventTeams = await reData.eventTeamsWithTime(eventId);
    let allTeams = eventTeams.teams;
    const teamsUpdatedAt = eventTeams.updatedAt;

    // If filtering by division, narrow allTeams to only those in the division.
    // Before a multi-division event, neither rankings nor a schedule exist, so
    // membership is unknown: show the whole event and say so (divisionPending)
    // rather than an empty list.
    if (divisionTeamNumbers && divisionTeamNumbers.size === 0) {
      divisionPending = true;
      divisionTeamNumbers = null;
    }
    if (divisionTeamNumbers) {
      allTeams = allTeams.filter(t => divisionTeamNumbers.has(t.number.toUpperCase()));
      console.log(`Filtered to ${allTeams.length} teams in division ${parsedDivisionId}`);
    }

    const validGrades = ['High School', 'Middle School', 'Elementary School'];

    // Filter by grade if specified
    let filteredTeams = allTeams;
    if (grade) {
      if (validGrades.includes(grade)) {
        filteredTeams = allTeams.filter(team => team.grade === grade);
        console.log(`Filtered to ${filteredTeams.length} ${grade} teams out of ${allTeams.length} total`);
      }
    }

    // Extract team numbers
    const teamNumbers = filteredTeams.map(team => team.number);

    if (teamNumbers.length === 0) {
      return res.json({
        eventId: parseInt(eventId),
        eventName: eventInfo?.name || 'Unknown Event',
        eventStart: eventInfo?.start || null,
        matchType,
        divisionPending,
        teamsUpdatedAt,
        rankedBy: matchType === 'VRC' ? 'strength' : 'skills',
        rankings: [],
        total: 0,
        teamsInEvent: 0,
        teamsWithRankings: 0
      });
    }

    // Step 2: World skills standings of these teams in the event's season,
    // sorted by combined score, autonomous, driver, world rank; for VRC also
    // their strength scores in that season.
    const seasonId = await resolveEventSkillsSeason(eventId, matchType, req.query.season);
    const skillsRows = await skillsQueries.getEventSkills(pool, { teamNumbers, matchType, seasonId });
    const rankedBy = matchType === 'VRC' ? 'strength' : 'skills';
    const perfRows = rankedBy === 'strength' ? await strengthCache.get(teamNumbers, seasonId) : null;

    // Step 3: Ranking (VRC: every registered team, by strength; otherwise
    // teams with skills scores, by skills)
    // teams=all: every registered team even without a score (the scouting page)
    const rankings = buildEventRankings({ teams: filteredTeams, skillsRows, perfRows, allTeams: req.query.teams === 'all' });
    const teamsWithStrength = rankings.filter(r => r.strength != null).length;
    const teamsWithSkills = skillsRows.length;
    const teamsWithRankings = rankedBy === 'strength' ? teamsWithStrength : teamsWithSkills;

    // Calculate grade statistics
    const gradeStats = {
      'High School': allTeams.filter(t => t.grade === 'High School').length,
      'Middle School': allTeams.filter(t => t.grade === 'Middle School').length,
      'Elementary School': allTeams.filter(t => t.grade === 'Elementary School').length,
      'Unknown': allTeams.filter(t => !validGrades.includes(t.grade || '')).length
    };

    res.json({
      eventId: parseInt(eventId),
      eventName: eventInfo?.name || 'Unknown Event',
      eventStart: eventInfo?.start || null,
      matchType,
      seasonId,
      grade: grade || 'All',
      divisionId: parsedDivisionId || null,
      divisionName: parsedDivisionId ? divisionName || null : null,
      divisionPending,
      teamsUpdatedAt,
      // What the rankings are ordered by; "with rankings" counts teams with
      // that score (strength for VRC, skills otherwise)
      rankedBy,
      rankings,
      total: rankings.length,
      teamsInEvent: filteredTeams.length,
      totalTeamsInEvent: allTeams.length,
      teamsWithRankings,
      teamsWithoutRankings: filteredTeams.length - teamsWithRankings,
      teamsWithStrength: rankedBy === 'strength' ? teamsWithStrength : null,
      teamsWithSkills,
      gradeBreakdown: gradeStats
    });

  } catch (error) {
    sendVexError(res, error, 'Failed to fetch event rankings');
  }
});

// Get team events for the current season
app.get('/api/teams/:teamNumber/events', async (req, res) => {
  try {
    const { teamNumber } = req.params;
    const { season, matchType } = req.query;
    const currentSeasonId = await getCurrentSeasonId(pool, PROGRAM_IDS[matchType] || 1);
    const seasonId = parseInt(season, 10) || currentSeasonId;
    if (!seasonId) {
      return res.status(503).json({ error: 'Current season is unavailable; pass ?season=' });
    }

    const team = await reData.teamByNumber(teamNumber, matchType);
    if (!team) {
      return res.status(404).json({ error: 'Team not found' });
    }
    const teamEvents = await reData.teamEvents(team.id, seasonId, { isCurrentSeason: seasonId === currentSeasonId });

    const now = new Date();
    const events = teamEvents.map(event => ({
      id: event.id,
      name: event.name,
      start: event.start,
      end: event.end,
      season: event.season,
      location: event.location,
      divisions: event.divisions,
      level: event.level,
      upcoming: new Date(event.start) > now, // upcoming only until it starts
      type: event.event_type,
    })).sort((a, b) => new Date(a.start) - new Date(b.start));

    res.json(events);
  } catch (error) {
    sendVexError(res, error, 'Error fetching team events');
  }
});

// New endpoint: Get matches for a team at a specific event division
app.get('/api/teams/:teamNumber/events/:eventId/divisions/:divId/matches', async (req, res) => {
  const { teamNumber, eventId, divId } = req.params;
  const { matchType } = req.query;

  try {
    // The whole division's schedule is fetched (and cached) once and shared by
    // every team looking at this event; this team's matches are picked from it.
    let divisionMatches;
    try {
      divisionMatches = await reData.divisionMatches(eventId, divId);
    } catch (err) {
      if (err instanceof ReError && err.status === 404) return res.json([]);
      throw err;
    }
    const wanted = teamNumber.toUpperCase();
    const matches = divisionMatches.filter(m =>
      m.alliances.some(a => a.teams.some(t => t.team?.name?.toUpperCase() === wanted)));

    if (matches.length === 0) {
      return res.json([]);
    }

    // Step 3: Extract all unique team numbers involved in these matches
    const teamNumbers = new Set();
    matches.forEach(match => {
      match.alliances.forEach(alliance => {
        alliance.teams.forEach(team => {
          if (team.team && team.team.name) {
            teamNumbers.add(team.team.name); // RobotEvents API returns team number in 'name' field for team object
          }
        });
      });
    });

    // Step 4: Fetch rankings for all these teams from internal database
    // World ranks are from the event's season.
    const teamList = Array.from(teamNumbers);
    if (teamList.length > 0) {
      const skillsMatchType = matchType || 'VRC';
      const seasonId = await resolveEventSkillsSeason(eventId, skillsMatchType, req.query.season);
      const rankingsMap = await skillsQueries.getRankMap(pool, { teamNumbers: teamList, matchType: skillsMatchType, seasonId });

      // Step 5: Enrich matches with rankings
      const enrichedMatches = matches.map(match => ({
        id: match.id,
        name: match.name,
        round: match.round,
        instance: match.instance,
        matchnum: match.matchnum,
        scheduled: match.scheduled,
        started: match.started,
        field: match.field,
        alliances: match.alliances.map(alliance => ({
          color: alliance.color,
          score: alliance.score,
          teams: alliance.teams.map(t => ({
            team: {
              id: t.team?.id,
              name: t.team?.name,
              rank: rankingsMap.get(t.team?.name)?.rank || null,
              grade: rankingsMap.get(t.team?.name)?.grade || null
            },
            sitting: t.sitting
          }))
        }))
      }));

      res.json(enrichedMatches);
    } else {
      res.json(matches);
    }

  } catch (error) {
    sendVexError(res, error, 'Error fetching matches');
  }
});

/**
 * Awards of a team in a season: [{ id, title, qualifications, placement,
 * eventId, teamId }]. One VEX API call per team and season (cached), instead
 * of one per event.
 */
async function teamSeasonAwards(teamNumber, matchType, seasonId) {
  const team = await reData.teamByNumber(teamNumber, matchType);
  if (!team || !seasonId) return [];
  const currentSeasonId = await getCurrentSeasonId(pool, PROGRAM_IDS[matchType] || 1);
  const awards = await reData.teamSeasonAwards(team.id, seasonId, { isCurrentSeason: seasonId === currentSeasonId });
  return awards.map(award => ({
    id: award.id,
    title: award.title,
    qualifications: award.qualifications,
    placement: award.order || 1, // Some awards don't have placement
    eventId: award.event?.id,
    teamId: team.id,
  }));
}

// All awards of a team in a season (?season=, default current)
app.get('/api/teams/:teamNumber/awards', async (req, res) => {
  try {
    const matchType = req.query.matchType || 'VRC';
    const seasonId = parseInt(req.query.season, 10) || await getCurrentSeasonId(pool, PROGRAM_IDS[matchType] || 1);
    res.json(await teamSeasonAwards(req.params.teamNumber, matchType, seasonId));
  } catch (error) {
    sendVexError(res, error, 'Error fetching team awards');
  }
});

// Awards of a team at one event (clients from before the season endpoint)
app.get('/api/teams/:teamNumber/events/:eventId/awards', async (req, res) => {
  try {
    const { teamNumber, eventId } = req.params;
    const matchType = req.query.matchType || 'VRC';
    const event = await reData.event(eventId);
    const awards = await teamSeasonAwards(teamNumber, matchType, event?.season?.id);
    res.json(awards.filter(award => award.eventId === Number(eventId)));
  } catch (error) {
    console.error('Error fetching team awards:', error.message);
    // Return empty array instead of error to avoid breaking UI
    res.json([]);
  }
});

// World skills rankings: one grade of one program in one season, a page at a time.
// ?matchType=VRC&grade=HS&season=204&country=Canada&region=Ontario&q=1234&sort=overall|driver|autonomous&page=1&pageSize=50
// Reads only the stored standings, never the VEX API (except for the current season's ID).
app.get('/api/rankings', async (req, res) => {
  try {
    const { season, ...params } = parseRankingsQuery(req.query);
    const { matchType, grade, page, pageSize } = params;
    const seasonId = await resolveSkillsSeason(matchType, season);
    const [{ teams, total }, places] = await Promise.all([
      skillsQueries.getRankings(pool, { ...params, seasonId }),
      skillsQueries.getRankingPlaces(pool, { matchType, seasonId, grade }),
    ]);
    res.json({
      matchType, seasonId, grade, page, pageSize, total, teams,
      totalInGrade: places.teams, countries: places.countries, lastUpdated: places.lastUpdated,
    });
  } catch (error) {
    if (error instanceof RankingsParamError) return res.status(400).json({ error: error.message });
    console.error('Error fetching rankings:', error);
    res.status(500).json({ error: 'Error fetching rankings' });
  }
});

// Seasons of a program that have skills standings, for the season pickers.
// The program's current season is always included, even before its first sync.
// [{ seasonId, name, teams, lastUpdated, isCurrent }], newest first.
app.get('/api/skills/seasons', async (req, res) => {
  const matchType = req.query.matchType || 'VRC';
  if (!SKILLS_PROGRAMS[matchType]) {
    return res.status(400).json({ error: `matchType must be one of ${Object.keys(SKILLS_PROGRAMS).join(', ')}` });
  }
  try {
    const [withData, currentSeasonId] = await Promise.all([
      skillsQueries.listSeasonsWithData(pool, matchType),
      getCurrentSeasonId(pool, PROGRAM_IDS[matchType]),
    ]);
    let names = new Map();
    try {
      names = new Map((await fetchProgramSeasons(matchType)).map(s => [s.id, s.name]));
    } catch (err) {
      console.warn(`Season names unavailable for ${matchType}: ${err.message}`);
    }

    const seasons = withData.map(d => ({ ...d, name: names.get(d.seasonId) || null, isCurrent: d.seasonId === currentSeasonId }));
    if (currentSeasonId && !seasons.some(s => s.seasonId === currentSeasonId)) {
      seasons.push({ seasonId: currentSeasonId, teams: 0, lastUpdated: null, name: names.get(currentSeasonId) || null, isCurrent: true });
    }
    seasons.sort((a, b) => b.seasonId - a.seasonId);
    res.json(seasons);
  } catch (error) {
    console.error('Error listing skills seasons:', error);
    res.status(500).json({ error: 'Error listing skills seasons' });
  }
});

// Get seasons for a specific program (VRC, VEXIQ, VEXU)
// Query param: matchType (VRC, VEXIQ, VEXU) - defaults to VRC for backward compatibility
app.get('/api/seasons', async (req, res) => {
  try {
    // Most recent first; defaults to VRC (backward compatibility)
    res.json(await fetchProgramSeasons(req.query.matchType || 'VRC'));
  } catch (error) {
    sendVexError(res, error, 'Error fetching seasons');
  }
});

// Programs for the upload page: only the ones VEX Scouting supports (V5 and IQ)
app.get('/api/programs', async (req, res) => {
  try {
    res.json(supportedPrograms(await reData.programs()));
  } catch (error) {
    console.error('Error fetching programs:', error);
    res.json(FALLBACK_PROGRAMS);
  }
});

// Admin Routes - All require admin role

// Get all users
app.get('/api/admin/users', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.username, u.email, u.active, u.last_login, u.created_at, u.updated_at,
             r.name as role_name, r.id as role_id
      FROM users u
      JOIN roles r ON u.role_id = r.id
      ORDER BY u.created_at DESC
    `);

    const users = result.rows.map(user => ({
      id: user.id,
      username: user.username,
      email: user.email,
      role: {
        id: user.role_id,
        name: user.role_name
      },
      active: user.active,
      lastLogin: user.last_login,
      createdAt: user.created_at,
      updatedAt: user.updated_at
    }));

    res.json(users);
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Error fetching users' });
  }
});

// Create new user
app.post('/api/admin/users', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { username, email, password, roleId } = req.body;

    if (!username || !email || !password || !roleId) {
      return res.status(400).json({ error: 'Username, email, password, and role are required' });
    }

    // Validate password
    const passwordValidation = validatePassword(password);
    if (!passwordValidation.valid) {
      return res.status(400).json({ error: passwordValidation.message });
    }

    // Check if username or email already exists
    const existingUser = await pool.query(`
      SELECT id FROM users WHERE username = $1 OR email = $2
    `, [username, email]);

    if (existingUser.rows.length > 0) {
      return res.status(409).json({ error: 'Username or email already exists' });
    }

    // Verify role exists
    const roleExists = await pool.query(`SELECT id FROM roles WHERE id = $1`, [roleId]);
    if (roleExists.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid role ID' });
    }

    // Hash password and create user
    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await pool.query(`
      INSERT INTO users (username, email, password_hash, role_id)
      VALUES ($1, $2, $3, $4)
      RETURNING id, username, email, active, created_at
    `, [username, email, hashedPassword, roleId]);

    res.status(201).json({
      message: 'User created successfully',
      user: result.rows[0]
    });
  } catch (error) {
    console.error('Error creating user:', error);
    res.status(500).json({ error: 'Error creating user' });
  }
});

// Update user
app.put('/api/admin/users/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const userId = req.params.id;
    const { username, email, roleId, active, password } = req.body;

    // Build dynamic update query
    const updates = [];
    const values = [];
    let paramCount = 1;

    if (username !== undefined) {
      updates.push(`username = $${paramCount++}`);
      values.push(username);
    }
    if (email !== undefined) {
      updates.push(`email = $${paramCount++}`);
      values.push(email);
    }
    if (roleId !== undefined) {
      updates.push(`role_id = $${paramCount++}`);
      values.push(roleId);
    }
    if (active !== undefined) {
      updates.push(`active = $${paramCount++}`);
      values.push(active);
    }
    if (password) {
      const passwordValidation = validatePassword(password);
      if (!passwordValidation.valid) {
        return res.status(400).json({ error: passwordValidation.message });
      }
      const hashedPassword = await bcrypt.hash(password, 10);
      updates.push(`password_hash = $${paramCount++}`);
      values.push(hashedPassword);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    updates.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(userId);

    const query = `
      UPDATE users 
      SET ${updates.join(', ')}
      WHERE id = $${paramCount}
      RETURNING id, username, email, active, updated_at
    `;

    const result = await pool.query(query, values);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      message: 'User updated successfully',
      user: result.rows[0]
    });
  } catch (error) {
    console.error('Error updating user:', error);
    res.status(500).json({ error: 'Error updating user' });
  }
});

// Delete user (soft delete by setting active = false)
app.delete('/api/admin/users/:id', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const userId = req.params.id;

    // Prevent deleting yourself
    if (parseInt(userId) === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }

    const result = await pool.query(`
      UPDATE users 
      SET active = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING id, username
    `, [userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      message: 'User deactivated successfully',
      user: result.rows[0]
    });
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: 'Error deleting user' });
  }
});

// Get all roles with their permissions
app.get('/api/admin/roles', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT r.id, r.name, r.description, r.active, r.created_at,
             COALESCE(
               json_agg(
                 json_build_object(
                   'id', p.id,
                   'name', p.name,
                   'description', p.description,
                   'resource', p.resource,
                   'action', p.action
                 )
               ) FILTER (WHERE p.id IS NOT NULL), 
               '[]'
             ) as permissions
      FROM roles r
      LEFT JOIN role_permissions rp ON r.id = rp.role_id
      LEFT JOIN permissions p ON rp.permission_id = p.id
      WHERE r.active = true
      GROUP BY r.id, r.name, r.description, r.active, r.created_at
      ORDER BY r.created_at ASC
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching roles:', error);
    res.status(500).json({ error: 'Error fetching roles' });
  }
});

// Get all permissions
app.get('/api/admin/permissions', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, name, description, resource, action, created_at
      FROM permissions
      ORDER BY resource, action
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching permissions:', error);
    res.status(500).json({ error: 'Error fetching permissions' });
  }
});

// Update role permissions
app.put('/api/admin/roles/:id/permissions', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const roleId = req.params.id;
    const { permissionIds } = req.body;

    if (!Array.isArray(permissionIds)) {
      return res.status(400).json({ error: 'permissionIds must be an array' });
    }

    await pool.query('BEGIN');

    // Remove existing permissions
    await pool.query(`DELETE FROM role_permissions WHERE role_id = $1`, [roleId]);

    // Add new permissions
    for (const permissionId of permissionIds) {
      await pool.query(`
        INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)
      `, [roleId, permissionId]);
    }

    await pool.query('COMMIT');

    res.json({ message: 'Role permissions updated successfully' });
  } catch (error) {
    await pool.query('ROLLBACK');
    console.error('Error updating role permissions:', error);
    res.status(500).json({ error: 'Error updating role permissions' });
  }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Root endpoint for debugging
app.get('/', (req, res) => {
  res.json({
    message: 'VEX Scouting API Server',
    status: 'running',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    endpoints: {
      health: '/api/health',
      teams: '/api/search',
      programs: '/api/programs',
      admin: '/api/admin/*'
    }
  });
});

// --- Support (donations) ---
// Settings for the /support page; enabled is false until SUPPORT_ON=on.
app.get('/api/support/config', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(support.config());
});

// { amountCents, interval: 'once' | 'month' } → { url } of Stripe Checkout
app.post('/api/support/checkout', supportLimiter, async (req, res) => {
  if (!support.offered()) return res.status(404).json({ error: 'Support is not available' });
  try {
    res.json(await support.createCheckout(req.body));
  } catch (err) {
    if (err instanceof SupportInputError) return res.status(400).json({ error: err.message });
    console.error('[support] checkout failed:', err.type || '', err.message);
    res.status(502).json({ error: 'Could not start the payment. Please try again.' });
  }
});

// The thank-you page's view of its Checkout Session (amount, one-time / monthly, paid)
app.get('/api/support/session/:id', supportLimiter, async (req, res) => {
  if (!support.canLookUp()) return res.status(404).json({ error: 'Support is not available' });
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await support.summary(req.params.id));
  } catch (err) {
    if (err instanceof SupportInputError) return res.status(400).json({ error: err.message });
    if (err?.code === 'resource_missing') return res.status(404).json({ error: 'Session not found' });
    console.error('[support] session lookup failed:', err.type || '', err.message);
    res.status(502).json({ error: 'Could not look up the payment' });
  }
});

// API info endpoint - Must be after all other /api routes to avoid conflicts
app.get('/api', (req, res) => {
  res.json({
    message: 'VEX Scouting API',
    version: '1.0.0',
    endpoints: [
      'GET /api/health - Health check',
      'GET /api/programs - Get competition programs',
      'GET /api/search - Search teams',
      'GET /api/rankings - World skills rankings by grade',
      'GET /api/support/config, POST /api/support/checkout - Voluntary support (Stripe)',
      'GET /api/teams/:number - Get team details',
      'POST /api/auth/login - User login',
      'POST /api/logout - User logout',
      'GET /api/admin/* - Admin endpoints (requires authentication)'
    ]
  });
});

// SQL Query Runner for skills_standings table - Admin only
// Helper function to detect dangerous SQL operations
function isDangerousQuery(query) {
  const upperQuery = query.trim().toUpperCase();
  const dangerousPatterns = [
    /DROP\s+TABLE/i,
    /DROP\s+DATABASE/i,
    /TRUNCATE\s+TABLE/i,
    /ALTER\s+TABLE/i,
    /CREATE\s+TABLE/i,
    /CREATE\s+DATABASE/i,
    /GRANT/i,
    /REVOKE/i,
  ];

  return dangerousPatterns.some(pattern => pattern.test(upperQuery));
}

// Helper function to ensure query only operates on skills_standings table
function validateSkillsStandingsQuery(query) {
  const upperQuery = query.trim().toUpperCase();

  // Check for SELECT queries
  if (upperQuery.startsWith('SELECT')) {
    // Must have FROM skills_standings
    if (!upperQuery.includes('FROM SKILLS_STANDINGS')) {
      return { valid: false, error: 'SELECT queries must reference skills_standings table only' };
    }
    // Check for JOINs to other tables
    const joinMatches = upperQuery.match(/JOIN\s+(\w+)/gi);
    if (joinMatches) {
      for (const join of joinMatches) {
        const tableName = join.replace(/JOIN\s+/i, '').trim();
        if (tableName.toUpperCase() !== 'SKILLS_STANDINGS') {
          return { valid: false, error: `Query joins with table ${tableName}. Only skills_standings is allowed.` };
        }
      }
    }
  }

  // Check for UPDATE queries
  if (upperQuery.startsWith('UPDATE')) {
    // Must be UPDATE skills_standings
    const updateMatch = upperQuery.match(/UPDATE\s+(\w+)/i);
    if (!updateMatch || updateMatch[1].toUpperCase() !== 'SKILLS_STANDINGS') {
      return { valid: false, error: 'UPDATE queries must target skills_standings table only' };
    }
  }

  // Check for DELETE queries
  if (upperQuery.startsWith('DELETE')) {
    // Must be DELETE FROM skills_standings
    if (!upperQuery.includes('FROM SKILLS_STANDINGS')) {
      return { valid: false, error: 'DELETE queries must target skills_standings table only' };
    }
  }

  // Check for INSERT queries
  if (upperQuery.startsWith('INSERT')) {
    // Must be INSERT INTO skills_standings
    if (!upperQuery.includes('INTO SKILLS_STANDINGS')) {
      return { valid: false, error: 'INSERT queries must target skills_standings table only' };
    }
  }

  return { valid: true };
}

// Execute SELECT queries on skills_standings (read-only, safe)
app.post('/api/admin/database/query', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { query, limit = 1000 } = req.body;

    if (!query || typeof query !== 'string') {
      return res.status(400).json({ error: 'Query is required and must be a string' });
    }

    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
      return res.status(400).json({ error: 'Query cannot be empty' });
    }

    // Check for dangerous operations
    if (isDangerousQuery(trimmedQuery)) {
      return res.status(403).json({
        error: 'Dangerous query detected. This operation is not allowed for security reasons.',
        blockedOperations: ['DROP TABLE', 'TRUNCATE', 'ALTER TABLE', 'CREATE TABLE', 'GRANT', 'REVOKE']
      });
    }

    // Only allow SELECT queries for read operations
    const upperQuery = trimmedQuery.toUpperCase();
    if (!upperQuery.startsWith('SELECT')) {
      return res.status(400).json({
        error: 'Only SELECT queries are allowed. Use /api/admin/database/execute for INSERT/UPDATE/DELETE.'
      });
    }

    // Validate that query only operates on skills_standings
    const validation = validateSkillsStandingsQuery(trimmedQuery);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    // Add LIMIT if not present (prevent large result sets)
    let finalQuery = trimmedQuery;
    if (!upperQuery.includes('LIMIT')) {
      finalQuery = `${trimmedQuery} LIMIT ${Math.min(parseInt(limit) || 1000, 5000)}`;
    }

    // Execute query with timeout
    const startTime = Date.now();
    const result = await pool.query(finalQuery);
    const executionTime = Date.now() - startTime;

    res.json({
      success: true,
      query: finalQuery,
      rows: result.rows,
      rowCount: result.rows.length,
      executionTime: `${executionTime}ms`,
      columns: result.rows.length > 0 ? Object.keys(result.rows[0]) : [],
      message: `Query executed successfully. Returned ${result.rows.length} row(s).`
    });
  } catch (error) {
    console.error('Error executing query:', error);
    res.status(500).json({
      error: 'Error executing query',
      details: error.message,
      hint: error.hint || null
    });
  }
});

// Execute INSERT/UPDATE/DELETE queries on skills_standings (requires confirmation)
app.post('/api/admin/database/execute', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const { query, confirm } = req.body;

    if (!query || typeof query !== 'string') {
      return res.status(400).json({ error: 'Query is required and must be a string' });
    }

    if (!confirm || confirm !== 'EXECUTE') {
      return res.status(400).json({
        error: 'Execution not confirmed. Send { confirm: "EXECUTE" } in request body.'
      });
    }

    const trimmedQuery = query.trim();

    if (!trimmedQuery) {
      return res.status(400).json({ error: 'Query cannot be empty' });
    }

    // Check for dangerous operations
    if (isDangerousQuery(trimmedQuery)) {
      return res.status(403).json({
        error: 'Dangerous query detected. This operation is not allowed for security reasons.',
        blockedOperations: ['DROP TABLE', 'TRUNCATE', 'ALTER TABLE', 'CREATE TABLE', 'GRANT', 'REVOKE']
      });
    }

    // Only allow INSERT, UPDATE, DELETE
    const upperQuery = trimmedQuery.toUpperCase();
    const allowedOperations = ['INSERT', 'UPDATE', 'DELETE'];
    const operation = allowedOperations.find(op => upperQuery.startsWith(op));

    if (!operation) {
      return res.status(400).json({
        error: `Only ${allowedOperations.join(', ')} operations are allowed. Use /api/admin/database/query for SELECT.`
      });
    }

    // Validate that query only operates on skills_standings
    const validation = validateSkillsStandingsQuery(trimmedQuery);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    // Execute query in transaction
    await pool.query('BEGIN');

    try {
      const startTime = Date.now();
      const result = await pool.query(trimmedQuery);
      const executionTime = Date.now() - startTime;

      await pool.query('COMMIT');
      strengthDataChanged();   // the query may have changed any season's skills

      res.json({
        success: true,
        query: trimmedQuery,
        operation,
        rowCount: result.rowCount || 0,
        executionTime: `${executionTime}ms`,
        message: `${operation} query executed successfully. ${result.rowCount || 0} row(s) affected.`
      });
    } catch (error) {
      await pool.query('ROLLBACK');
      throw error;
    }
  } catch (error) {
    console.error('Error executing query:', error);
    res.status(500).json({
      error: 'Error executing query',
      details: error.message,
      hint: error.hint || null
    });
  }
});

// Get skills_standings table schema
app.get('/api/admin/database/schema', authenticateToken, requireRole('admin'), async (req, res) => {
  try {
    const schemaQuery = `
      SELECT 
        column_name,
        data_type,
        is_nullable,
        column_default
      FROM information_schema.columns
      WHERE table_name = 'skills_standings'
      ORDER BY ordinal_position
    `;

    const result = await pool.query(schemaQuery);

    res.json({
      tableName: 'skills_standings',
      columns: result.rows
    });
  } catch (error) {
    console.error('Error fetching schema:', error);
    res.status(500).json({ error: 'Error fetching table schema', details: error.message });
  }
});

// Error handling middleware
app.use((err, req, res, next) => {
  // A malformed JSON body is the client's mistake: 400, not a logged 500
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  console.error(err.stack);
  res.status(500).json({ error: 'Something went wrong!' });
});

// 404 handler - This must be LAST
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
}); startServer();
