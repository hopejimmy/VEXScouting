// Regenerates the user guide screenshots (public/guide/{vrc,iq}/*.png) from the live site.
// Re-run each season: update the example teams and events in P below (a past event with
// matches and an upcoming one), then check the crops still frame the right areas.
//
// Playwright is not a project dependency; run it from a scratch folder:
//   mkdir /tmp/shots && cd /tmp/shots && npm init -y && npm i playwright
//   cp <repo>/frontend-nextjs/scripts/guide-screenshots.mjs . && node guide-screenshots.mjs <repo>/frontend-nextjs/public/guide
// It drives the installed Google Chrome (channel: 'chrome'); no browser download needed.
import { chromium } from 'playwright';
import fs from 'node:fs';

// SITE / API can point at a local build to preview new features before they ship
const SITE = process.env.SITE || 'https://www.vexscouting.ca';
const API = process.env.API || 'https://vexscouting-production.up.railway.app';
const outRoot = process.argv[2];
const W = 1280;

const P = {
  vrc: { mt: 'VRC', season: 204, team: '2429A', q: '2429', pastEvent: 64557, futureEvent: 65117 },
  iq: { mt: 'VEXIQ', season: 203, team: '95014X', q: '95014', pastEvent: 65966, futureEvent: 66559 },
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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
const browser = await chromium.launch({ channel: 'chrome' });

for (const [key, p] of Object.entries(P)) {
  const out = `${outRoot}/${key}`;
  fs.mkdirSync(out, { recursive: true });
  const list = await (await fetch(`${API}/api/teams?matchType=${p.mt}&season=${p.season}&limit=40`)).json();
  const compare = [list.find(t => t.teamNumber === p.team), ...list.filter(t => t.teamNumber !== p.team).slice(0, 2)];
  const ev = await (await fetch(`${API}/api/teams/${p.team}/events?matchType=${p.mt}&season=${p.season}`)).json();
  const past = ev.find(e => e.id === p.pastEvent);
  const fut = ev.find(e => e.id === p.futureEvent);
  const matchUrl = `/team/${p.team}/event/${p.pastEvent}?` + new URLSearchParams({ divisionId: String(past.divisions[0].id),
    divisionName: past.divisions[0].name, matchType: p.mt, eventName: past.name, start: past.start, end: past.end, season: String(p.season) });
  const rankUrl = `/event-rankings/${p.futureEvent}?` + new URLSearchParams({ matchType: p.mt, eventName: fut.name, highlightTeam: p.team,
    season: String(p.season), divisionId: String(fut.divisions[0].id), divisionName: fut.divisions[0].name });

  const scouting = await scoutingSeed(p, fut);
  const ctx = await browser.newContext({ viewport: { width: W, height: 900 }, deviceScaleFactor: 1.5 });
  await ctx.addInitScript(([c, notes]) => {
    localStorage.setItem('vex-scouting-compare', JSON.stringify(c));
    localStorage.setItem('vex-scouting-favorites', JSON.stringify(c));
    localStorage.setItem('vex-scouting-notes', JSON.stringify(notes));
  }, [compare, scouting.store]);
  const page = await ctx.newPage();
  const go = async (path, waitText) => {
    await page.goto(SITE + path, { waitUntil: 'networkidle', timeout: 60000 });
    if (waitText) await page.getByText(waitText).first().waitFor({ timeout: 45000 });
    await sleep(2500);
  };
  // Screenshot from the top of the page down to `h` CSS pixels (or a box)
  const shot = async (name, clip) => {
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true, clip: { x: 0, y: 0, width: W, ...clip } });
    console.log('saved', `${key}/${name}.png`);
  };
  // Box around a region that starts at an element (by text) and runs `h` px
  const fromText = async (text, h, before = 24) => {
    const el = page.getByText(text, { exact: true }).first();
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    const y = b.y + (await page.evaluate(() => window.scrollY)) - before;
    return { y, height: h };
  };

  await go(`/?matchType=${p.mt}&season=${p.season}`, 'Find VEX Teams');
  await shot('home', { height: 500 });
  await go(`/?q=${p.q}&matchType=${p.mt}&season=${p.season}`, p.team);
  await shot('search', { y: 270, height: 540 });

  await go(`/team/${p.team}?matchType=${p.mt}&season=${p.season}`, 'Season Events');
  await sleep(3000);
  await shot('team', { height: 350 });
  await shot('team-events', await fromText('Season Events', 600));

  await go(matchUrl, null);
  await page.getByText(/Qualifier|TeamWork/).first().waitFor({ timeout: 60000 });
  await sleep(3000);
  if (p.mt === 'VRC') {
    await shot('matches', { height: 480 });
    await page.getByRole('button', { name: /Predict Matches/ }).click();
    await page.getByText('MATCH PREDICTION').first().waitFor({ timeout: 60000 });
    await sleep(3000);
    await shot('predict', { y: 60, height: 830 });
    // Hover the focused team's strength badge to show its breakdown
    const badge = page.getByText(/^S:\d+$/).first();
    await badge.hover();
    await sleep(800);
    const b = await badge.boundingBox();
    await page.screenshot({ path: `${out}/strength-tooltip.png`, clip: { x: Math.max(0, b.x - 420), y: b.y - 120, width: 640, height: 260 } });
    console.log('saved', `${key}/strength-tooltip.png`);
  } else {
    await shot('matches', { y: 60, height: 820 });
  }

  await go(rankUrl, 'Total Teams');
  await sleep(2000);
  // VRC ranks by strength; a new file name so cached optimized copies of the old shot aren't served
  await shot(p.mt === 'VRC' ? 'event-rankings-strength' : 'event-rankings', { y: 110, height: 1050 });

  // Scouting notes for the upcoming event (seeded above)
  await go(`/scout/${p.futureEvent}?` + new URLSearchParams({ matchType: p.mt, season: String(p.season) }), 'teams noted');
  await shot('scouting', { y: 70, height: 900 });
  if (p.mt === 'VRC') {
    await page.getByRole('button', { name: `Edit notes for ${scouting.editTeam}` }).click();
    await page.getByRole('dialog').waitFor();
    await sleep(800);
    await page.screenshot({ path: `${out}/scouting-editor.png` });
    console.log('saved', `${key}/scouting-editor.png`);
    await page.keyboard.press('Escape');
  }

  await go('/compare', 'Performance Comparison');
  await shot('compare', { height: 880 });
  await ctx.close();

  // Phone: the match schedule at a venue
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const pp = await phone.newPage();
  await pp.goto(SITE + matchUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await pp.getByText(/Qualifier|TeamWork/).first().waitFor({ timeout: 60000 });
  if (p.mt === 'VRC') {
    await pp.getByRole('button', { name: /Predict Matches/ }).click().catch(() => {});
    await pp.getByText('MATCH PREDICTION').first().waitFor({ timeout: 60000 }).catch(() => {});
  }
  await sleep(3000);
  await pp.screenshot({ path: `${out}/phone.png` });
  console.log('saved', `${key}/phone.png`);
  await phone.close();
}
await browser.close();
