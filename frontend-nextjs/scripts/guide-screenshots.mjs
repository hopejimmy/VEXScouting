// Regenerates the user guide screenshots (public/guide/{vrc,iq}/*.png) from the live site.
// Re-run each season: update the example teams and events in P below, then check the crops
// still frame the right areas.
//   - team / pastEvent / futureEvent: a team, a past event it played and an upcoming one.
//   - live: an event with qualifications under way (run the script while it is on), a team
//     playing there, a match to open (round-instance-matchnum: an upcoming VRC match shows a
//     prediction) and the event's time zone, so times read as they did at the venue.
//   - finished: a finished event with its final rounds and awards, and a team that did well;
//     pick one with every qualification scored above 0 (a 0-0 match reads as not played).
//   - phone (optional, else live): the event for the phone shot, best one running on schedule.
//
// Playwright is not a project dependency; run it from a scratch folder:
//   mkdir /tmp/shots && cd /tmp/shots && npm init -y && npm i playwright
//   cp <repo>/frontend-nextjs/scripts/guide-screenshots.mjs . && node guide-screenshots.mjs <repo>/frontend-nextjs/public/guide
// It drives the installed Google Chrome (channel: 'chrome'); no browser download needed.
// ONLY=events-list,event-live (comma-separated shot names) retakes just those shots.
// Everything is read-only: follows, favorites and notes are seeded into the browser's storage.
import { chromium } from 'playwright';
import fs from 'node:fs';

// SITE / API can point at a local build to preview new features before they ship
const SITE = process.env.SITE || 'https://www.vexscouting.ca';
const API = process.env.API || 'https://vexscouting-production.up.railway.app';
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const outRoot = process.argv[2];
const W = 1280;

const P = {
  vrc: {
    mt: 'VRC', program: 'VRC', label: 'VRC', season: 204, team: '2429A', q: '2429', pastEvent: 64557, futureEvent: 65117,
    live: { event: 64435, division: 1, team: '52222B', match: '2-1-51', tz: 'Asia/Shanghai' },
    finished: { event: 64727, team: '45133K', tz: 'America/New_York', board: 'live-bracket', extras: 'awards' },
  },
  iq: {
    mt: 'VEXIQ', program: 'VEXIQ', label: 'VEX IQ', season: 203, team: '95014X', q: '95014', pastEvent: 65966, futureEvent: 66559,
    live: { event: 64956, division: 1, team: '2285D', match: '2-1-231', tz: 'America/Chicago' },
    finished: { event: 64918, team: '48495D', tz: 'Pacific/Auckland', board: 'live-iq-finals', extras: 'skills' },
    phone: { event: 64433, division: 1, team: '68080C', tz: 'Asia/Shanghai' },
  },
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const want = (name) => !ONLY || ONLY.has(name);

// Sample scouting notes for the upcoming event (real teams, so only positive notes).
// `history`: a team also at the past event gets a note there, shown as "Earlier events".
const SAMPLE = {
  VRC: [
    { rating: 5, strengths: ['Strong auton', 'Skilled driver'], note: 'Consistent auton from both sides; fast cycles.' },
    { rating: 4, strengths: ['Reliable', 'Good defense'], note: 'Plays smart defense late in the match.' },
    { rating: 4, strengths: ['High scoring'], note: '' },
    { rating: 4, strengths: ['Good communication', 'Good endgame'], note: 'Happy to share their plan before the match.' },
  ],
  VEXIQ: [
    { rating: 5, strengths: ['Good communication', 'Skilled driver'], note: 'Talks through the plan before every match.' },
    { rating: 4, strengths: ['Consistent', 'Fast scoring'], note: '' },
    { rating: 4, strengths: ['Adapts plan'], note: 'Switched to our route without any trouble.' },
  ],
};
async function scoutingSeed(p, fut) {
  const ranked = async (id) => (await fetch(`${API}/api/events/${id}/rankings?matchType=${p.mt}&season=${p.season}&teams=all`)).json();
  const teams = ((await ranked(p.futureEvent)).rankings ?? []).map(r => r.teamNumber).filter(t => t !== p.team);
  const at = new Date().toISOString();
  const note = (n) => ({ rating: n.rating, strengths: n.strengths, weaknesses: [], note: n.note, updatedAt: at });
  const ev = (id, name, start, notes, picks = []) => ({ eventId: String(id), eventName: name, matchType: p.mt, season: String(p.season),
    start, teams: notes, pickList: picks, unavailable: [], pickUpdatedAt: picks.length ? at : null, updatedAt: at });
  const notes = Object.fromEntries(SAMPLE[p.mt].map((n, i) => [teams[i], note(n)]).filter(([t]) => t));
  const vrc = p.mt === 'VRC';
  const events = { [p.futureEvent]: ev(p.futureEvent, fut.name, fut.start, notes, vrc ? [teams[1], teams[0], teams[3]].filter(Boolean) : []) };
  const past = await ranked(p.pastEvent);
  const pastTeams = new Set((past.rankings ?? []).map(r => r.teamNumber));
  const both = teams.slice(0, 4).find(t => pastTeams.has(t)) ?? null;
  if (both) {
    events[p.pastEvent] = ev(p.pastEvent, past.eventName ?? `Event ${p.pastEvent}`, past.eventStart ?? null,
      { [both]: note({ rating: 4, strengths: vrc ? ['Skilled driver'] : ['Good communication'], note: 'Strong driver; finished high in skills.' }) });
  }
  return { store: { version: 1, events }, editTeam: both ?? teams[0] };
}

// The followed team (lib/myTeam.ts store): `team` is the program's team; `picks` are
// per-event picks ([eventId, team number]).
async function followSeed(p, team, picks = []) {
  const named = async (n) => {
    const t = await (await fetch(`${API}/api/teams/${n}?matchType=${p.mt}`)).json().catch(() => ({}));
    return { number: n, name: t.teamName || n };
  };
  const store = { version: 1, default: { [p.program]: await named(team) }, byEvent: {}, declinedFavorite: [] };
  let at = 1;
  for (const [ev, n] of picks) store.byEvent[String(ev)] = { program: p.program, team: await named(n), at: at++ };
  return store;
}

const browser = await chromium.launch({ channel: 'chrome' });

for (const [key, p] of Object.entries(P)) {
  const out = `${outRoot}/${key}`;
  fs.mkdirSync(out, { recursive: true });
  const list = await (await fetch(`${API}/api/teams?matchType=${p.mt}&season=${p.season}&limit=40`)).json();
  const compare = [list.find(t => t.teamNumber === p.team), ...list.filter(t => t.teamNumber !== p.team).slice(0, 2)];
  const ev = await (await fetch(`${API}/api/teams/${p.team}/events?matchType=${p.mt}&season=${p.season}`)).json();
  const fut = ev.find(e => e.id === p.futureEvent);
  // The event page on this team: its matches (My team tab)
  const matchUrl = `/matches/${p.pastEvent}?tab=team&team=${p.team}`;

  const scouting = await scoutingSeed(p, fut);
  const follow = await followSeed(p, p.team);

  // A browser context with seeded storage; `tz` shows times as at the venue
  const context = async ({ tz, follows = follow, phone = false } = {}) => {
    const ctx = await browser.newContext(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: tz }
      : { viewport: { width: W, height: 900 }, deviceScaleFactor: 1.5, timezoneId: tz });
    await ctx.addInitScript(([c, notes, f]) => {
      localStorage.setItem('vex-scouting-compare', JSON.stringify(c));
      localStorage.setItem('vex-scouting-favorites', JSON.stringify(c));
      localStorage.setItem('vex-scouting-notes', JSON.stringify(notes));
      localStorage.setItem('vex-my-team', JSON.stringify(f));
    }, [compare, scouting.store, follows]);
    return ctx;
  };
  let page;
  const go = async (path, wait) => {
    await page.goto(SITE + path, { waitUntil: 'networkidle', timeout: 60000 });
    if (typeof wait === 'string') await page.getByText(wait).first().waitFor({ timeout: 45000 });
    else if (wait) await wait.first().waitFor({ timeout: 45000 });
    await sleep(2500);
  };
  // Screenshot of a page box (CSS px from the top of the page)
  const shot = async (name, clip) => {
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true, clip: { x: 0, y: 0, width: W, ...clip } });
    console.log('saved', `${key}/${name}.png`);
  };
  // Page y of an element's top / bottom
  const topOf = async (loc) => (await loc.first().boundingBox()).y + await page.evaluate(() => window.scrollY);
  const bottomOf = async (loc) => { const b = await loc.first().boundingBox(); return b.y + b.height + await page.evaluate(() => window.scrollY); };
  // Box around a region that starts at an element (by text) and runs `h` px
  const fromText = async (text, h, before = 24) => {
    const el = page.getByText(text, { exact: true }).first();
    await el.scrollIntoViewIfNeeded();
    return { y: await topOf(el) - before, height: h };
  };
  // The event page from its "← Matches" link down to `bottom` (page y)
  const HUB_TOP = 70;
  const PRED_BELOW = 250;   // a prediction card's height below its "MATCH PREDICTION" title, plus a margin
  const hubTo = (bottom) => ({ y: HUB_TOP, height: Math.round(bottom - HUB_TOP) });

  let ctx = await context();
  page = await ctx.newPage();

  if (want('home')) {
    await go(`/?matchType=${p.mt}&season=${p.season}`, 'Find VEX Teams');
    await shot('home', { height: 500 });
  }
  if (want('search')) {
    await go(`/?q=${p.q}&matchType=${p.mt}&season=${p.season}`, p.team);
    await shot('search', { y: 270, height: 540 });
  }
  if (want('team') || want('team-events')) {
    await go(`/team/${p.team}?matchType=${p.mt}&season=${p.season}`, 'Season Events');
    await sleep(3000);
    await shot('team', { height: 350 });
    await shot('team-events', await fromText('Season Events', 600));
  }

  if (want('matches') || want('predict') || want('strength-tooltip')) {
    await go(matchUrl, page.getByText(/Qualifier|TeamWork/));
    await sleep(3000);
    if (p.mt === 'VRC') {
      await shot('matches', hubTo(HUB_TOP + 760));
      await page.getByRole('button', { name: /Predict Matches/ }).click();
      await page.getByText('MATCH PREDICTION').first().waitFor({ timeout: 60000 });
      await sleep(3000);
      // From the schedule's title down to the end of the first match's prediction
      const from = await topOf(page.getByText(/^Match Schedule for Team/)) - 16;
      const predTop = await topOf(page.getByText('MATCH PREDICTION'));
      await shot('predict', { y: Math.round(from), height: Math.round(predTop + PRED_BELOW - from) });
      // Hover the focused team's strength badge to show its breakdown
      const badge = page.getByText(/^S:\d+$/).first();
      await badge.scrollIntoViewIfNeeded();
      await badge.hover();
      await sleep(800);
      const b = await badge.boundingBox();
      await page.screenshot({ path: `${out}/strength-tooltip.png`, clip: { x: Math.max(0, b.x - 420), y: b.y - 120, width: 640, height: 260 } });
      console.log('saved', `${key}/strength-tooltip.png`);
    } else {
      await shot('matches', hubTo(HUB_TOP + 900));
    }
  }

  if (want('event-rankings') || want('event-rankings-strength')) {
    await go(`/matches/${p.futureEvent}?tab=teams`, 'Total Teams');
    await sleep(2000);
    // VRC ranks by strength
    await shot(p.mt === 'VRC' ? 'event-rankings-strength' : 'event-rankings', hubTo(HUB_TOP + 1150));
  }

  // Scouting notes for the upcoming event (seeded above)
  if (want('scouting') || want('scouting-editor')) {
    await go(`/matches/${p.futureEvent}?tab=scouting`, 'teams noted');
    await shot('scouting', hubTo(HUB_TOP + 1000));
    if (p.mt === 'VRC') {
      await page.getByRole('button', { name: `Edit notes for ${scouting.editTeam}` }).click();
      await page.getByRole('dialog').waitFor();
      await sleep(800);
      await page.screenshot({ path: `${out}/scouting-editor.png` });
      console.log('saved', `${key}/scouting-editor.png`);
      await page.keyboard.press('Escape');
    }
  }

  if (want('compare')) {
    await go('/compare', 'Performance Comparison');
    await shot('compare', { height: 880 });
  }
  await ctx.close();

  // ---- The Matches module: events list, Live, match details, final rounds, skills / awards ----
  const L = p.live;
  const F = p.finished;

  if (want('events-list')) {
    ctx = await context({ tz: L.tz, follows: await followSeed(p, L.team, [[L.event, L.team]]) });
    page = await ctx.newPage();
    await go('/matches', page.getByText(/\d+ events?$/));
    await page.getByRole('button', { name: p.label, exact: true }).click();
    await sleep(2500);
    await shot('events-list', { y: 80, height: 1150 });
    await ctx.close();
  }

  if (want('event-live') || want('match-detail')) {
    ctx = await context({ tz: L.tz, follows: await followSeed(p, L.team, [[L.event, L.team]]) });
    page = await ctx.newPage();
    const live = `/matches/${L.event}?tab=live&division=${L.division}`;
    if (want('event-live')) {
      await go(live, page.getByTestId('live-progress'));
      await shot('event-live', hubTo(HUB_TOP + 1000));
    }
    if (want('match-detail')) {
      await go(`${live}&match=${L.match}`, page.getByRole('dialog'));
      if (p.mt === 'VRC') await page.getByText('MATCH PREDICTION').waitFor({ timeout: 45000 });
      await sleep(1500);
      const d = await page.getByRole('dialog').boundingBox();
      await page.screenshot({ path: `${out}/match-detail.png`, clip: d });
      console.log('saved', `${key}/match-detail.png`);
    }
    await ctx.close();
  }

  const boardName = F.board === 'live-bracket' ? 'bracket' : 'finals';
  if (want(boardName) || want(F.extras)) {
    ctx = await context({ tz: F.tz, follows: await followSeed(p, F.team, [[F.event, F.team]]) });
    page = await ctx.newPage();
    if (want(boardName)) {
      await go(`/matches/${F.event}?tab=live`, page.getByTestId(F.board));
      await shot(boardName, hubTo(await bottomOf(page.getByTestId(F.board)) + 16));
    }
    if (want(F.extras)) {
      await go(`/matches/${F.event}?tab=${F.extras}`, page.getByTestId(`${F.extras}-tab`));
      await shot(F.extras, hubTo(Math.min(await bottomOf(page.getByTestId(`${F.extras}-tab`)) + 16, HUB_TOP + 1100)));
    }
    await ctx.close();
  }

  // Phone at the venue: VRC a match's details with its prediction, VEX IQ the Live tab
  if (want('phone')) {
    const Ph = p.phone || L;
    const phone = await context({ phone: true, tz: Ph.tz, follows: await followSeed(p, Ph.team, [[Ph.event, Ph.team]]) });
    const pp = await phone.newPage();
    const live = `/matches/${Ph.event}?tab=live&division=${Ph.division}`;
    if (p.mt === 'VRC') {
      await pp.goto(`${SITE}${live}&match=${Ph.match}`, { waitUntil: 'networkidle', timeout: 60000 });
      await pp.getByText('MATCH PREDICTION').waitFor({ timeout: 60000 });
    } else {
      await pp.goto(SITE + live, { waitUntil: 'networkidle', timeout: 60000 });
      const progress = pp.getByTestId('live-progress');
      await progress.waitFor({ timeout: 60000 });
      // Below the sticky site header (64 px)
      await pp.evaluate((y) => window.scrollTo(0, y), (await progress.boundingBox()).y - 64 - 12);
    }
    await sleep(3000);
    await pp.screenshot({ path: `${out}/phone.png` });
    console.log('saved', `${key}/phone.png`);
    await phone.close();
  }
}
await browser.close();
