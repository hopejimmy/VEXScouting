import type { Metadata } from 'next';
import { GuideArticle, type Guide } from '@/components/guide/GuideArticle';

export const metadata: Metadata = {
  title: 'VRC User Guide · VEX Scouting',
  description: 'A five-minute tour of VEX Scouting for V5 Robotics Competition teams: match predictions, strength scores, live event pages, event scouting, scouting notes with an alliance pick list, and team comparison.',
};

const img = (name: string, width: number, height: number, alt: string, extra: Partial<{ caption: string; maxWidth: number }> = {}) =>
  ({ src: `/guide/vrc/${name}.png`, width, height, alt, ...extra });

const guide: Guide = {
  program: 'V5 Robotics Competition (VRC)',
  title: 'Getting started with VEX Scouting for VRC',
  intro: (
    <p>
      VEX Scouting puts every V5 team&apos;s skills, events, awards and match history in one place, and adds analysis on top:
      a strength score for every team, match predictions, and a ranked list of who you&apos;ll face at your next event.
      This five-minute tour shows you where everything is. No account needed.
    </p>
  ),
  highlights: [
    { title: 'Match predictions', text: 'See which alliance is favoured in every match, before it is played.', stepId: 'predict' },
    { title: 'Strength score & tiers', text: 'One 0–100 number per team, built from CCWM, skills and win rate.', stepId: 'strength' },
    { title: 'Scout an upcoming event', text: 'Every registered team, ranked by strength score, the moment registration opens.', stepId: 'scout' },
    { title: 'Scouting notes & pick list', text: 'Rate and tag teams as you watch them, then pick your alliance from a ranked list.', stepId: 'notes' },
  ],
  steps: [
    {
      id: 'search',
      title: 'Find a team',
      body: (
        <>
          <p>
            On the home page choose <b>VRC</b> and the season, then type a team number or name. Results appear as you type,
            grouped by grade, with each team&apos;s world skills rank (for example <b>HS #3</b>) and its best autonomous and driver skills scores.
          </p>
          <p>Use the grade buttons to show only High School or Middle School teams.</p>
        </>
      ),
      images: [
        img('home', 1920, 750, 'Home page with the VEX IQ / VRC switch, season picker and search box'),
        img('search', 1920, 810, 'Search results for 2429 showing team 2429A ranked High School #3', { caption: 'Results show the world skills rank for the selected season.' }),
      ],
    },
    {
      id: 'team',
      title: 'The team page',
      body: (
        <>
          <p>
            Click a team to open its page: world rank, skills scores, and every event it has entered this season, marked <b>Past</b> or <b>Upcoming</b>,
            with the awards it won. Switch the season at the top right to look back at earlier seasons.
          </p>
          <p>
            The <b>heart</b> adds the team to your Favorites; the <b>compare</b> icon next to it adds it to your comparison list.
            <b>Follow</b> makes it <i>your</i> VRC team: it shows as <b>My team</b> at the top of the My Teams menu. You follow one team per program;
            following another replaces it, and clicking <b>Following</b> stops. If the team isn&apos;t a favorite yet, you&apos;re asked once whether to add it.
          </p>
        </>
      ),
      images: [
        img('team', 1920, 525, 'Team 2429A page header with rank, favorite and compare buttons, and skills scores'),
        img('team-events', 1920, 900, 'Season events for team 2429A with dates, locations and awards'),
      ],
      tip: <>Click an event to open its event page (step 4) on this team: its matches once the event has started, the teams registered for it before (step 9).</>,
    },
    {
      id: 'matches',
      title: 'Find an event: Matches',
      body: (
        <>
          <p>
            <b>Matches</b> in the top menu lists VRC and VEX IQ events. It opens on <b>Today</b>: events running today in North America,
            using each event&apos;s own local dates. Switch to <b>This weekend</b>, <b>Next 14 days</b>, <b>Last 14 days</b> or pick a date,
            or search by event name, SKU, city or venue. Filter by program and by area (a country, then a state or province); the area you pick is remembered.
          </p>
          <p>
            <b>Near me</b> lists only events within the distance you pick (250 km to start), nearest first, and shows how far away each one is.
            A name search still finds an event wherever it is. Leagues show only on their session days.
          </p>
          <p>
            If you follow a team or have favorites, <b>My teams&apos; events</b> at the top lists where they compete in the next two weeks,
            and <b>Only events with my teams</b> narrows the list to them. A team&apos;s chip on an event opens the event page on that team.
          </p>
        </>
      ),
      images: [
        img('events-list', 1920, 1725, 'The Matches page on Today: My teams’ events with the followed team’s chip, then the search box, date buttons, program and area filters and the list of events'),
      ],
    },
    {
      id: 'event',
      title: 'The event page',
      body: (
        <>
          <p>
            Every event has one page with tabs. Before the event it opens on <b>Teams</b>, who is coming; from its first day on <b>Live</b>, which is named <b>Results</b> once the event is over.
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li><b>Live</b>: the matches as they are played and the standings (next step), then the eliminations.</li>
            <li><b>Skills</b> and <b>Awards</b> appear once the event has them (step 6).</li>
            <li><b>Teams</b> ranks every registered team by strength (step 9).</li>
            <li><b>My team</b> shows the matches of the team you follow, with predictions (step 7).</li>
            <li><b>Scouting</b> holds your notes and pick list for this event (step 10).</li>
          </ul>
          <p>
            <b>Following</b> (or <b>Follow a team</b>) at the top picks the team you follow at this event: your favorites there are listed first,
            or search all its teams. Its awards show next to it, and at big events the page opens on its division (switch with <b>Division</b>).
            Tap any team number on the tabs to see that team&apos;s matches on <b>My team</b>, where <b>Follow</b> makes it the team you follow here;
            <b> Back</b> returns to the tab you came from.
          </p>
        </>
      ),
      images: [
        img('event-live', 1920, 1500, 'An event page during qualifications: Following 52222B, the tabs, progress with the next match, up next, after that, just played, and the team’s next matches'),
      ],
    },
    {
      id: 'live',
      title: 'Live: follow the matches',
      body: (
        <>
          <p>
            During the event <b>Live</b> shows the matches on the field, up next and just played, the next matches of the teams you follow,
            the whole schedule in time blocks and the <b>standings</b> with win-loss records and rank changes. It updates on its own about every minute
            while matches are played; times are in your time zone. When the event runs late, it says by how much, and the times of matches still to play are estimates marked ~.
          </p>
          <p>
            Tap a match for its details: each team&apos;s tier and strength score, and for a match still to come the <b>prediction</b> of who wins
            (step 7). The match has its own link, so you can share it. In the standings, tap <b>+ Note</b> or your stars to rate a team as you watch it.
          </p>
        </>
      ),
      images: [
        img('match-detail', 768, 912, 'Details of an upcoming qualification match: both alliances with tiers and strength scores, and a 52–48 Toss Up prediction', { maxWidth: 420 }),
      ],
      tip: <>The team you follow is highlighted on every tab, and its next matches are listed near the top of Live.</>,
    },
    {
      id: 'results',
      title: 'Eliminations, skills and awards',
      body: (
        <>
          <p>
            Once the eliminations start, Live switches to <b>Eliminations</b>: the bracket with each alliance&apos;s seed and scores, who meets next, and the
            alliance of the team you follow with its way through (on a phone, one round at a time). When the final is decided, the champions and how
            the team you follow did appear at the top.
          </p>
          <p>
            <b>Skills</b> appears once teams start their skills runs: the event&apos;s own skills ranking with each team&apos;s total, best driver
            and best autonomous score and how many attempts it used, refreshed about every 5 minutes during the event; filter by grade when middle
            and high school teams compete together. <b>Awards</b> appears once the awards are published: each award with its winners and what it
            qualifies for, such as the World Championship. Live then shows <b>Awards are in</b>, and the Excellence Award next to the champions.
          </p>
        </>
      ),
      images: [
        img('bracket', 1920, 2061, 'A finished event: champions Alliance 2 with 45133K and 2393S, the followed team’s way through each round, and the bracket from the round of 16 to the final'),
        img('awards', 1920, 1410, 'The Awards tab: Excellence Award and Tournament Champions qualify for the World Championship; the followed team 45133K highlighted'),
      ],
    },
    {
      id: 'predict',
      title: 'Match schedule and predictions',
      unique: true,
      body: (
        <>
          <p>
            <b>My team</b> on the event page lists every match the team played or will play: alliances, scores and whether they won. During an event,
            press <b>Refresh</b> for the latest results (<b>Live</b> updates by itself).
          </p>
          <p>
            Press <b>Predict Matches</b> to add analysis to every match. Each team gets a tier badge and a strength score (<b>S:</b>), and each match gets a
            prediction bar: the chance each alliance wins, based on the average strength of its teams. Labels read <b>Toss Up</b> (closer than 60–40),
            <b> Favored</b> (over 60%) or <b>Dominant</b> (over 75%). A team with no data yet this season counts as zero strength, which lowers its
            alliance&apos;s average; the card notes when that happens.
          </p>
          <p>
            Use it to see which upcoming matches are must-wins, which partners need support, and which opponents to study.
          </p>
        </>
      ),
      images: [
        img('matches', 1920, 1140, 'My team tab for team 2429A at its event: the match schedule with the Predict Matches button'),
        img('predict', 1920, 987, 'A qualification match with tier badges, strength scores and a 65–35 match prediction',
          { caption: 'Each team shows its tier and strength; the bar shows each alliance’s chance of winning.' }),
      ],
      tip: <>Predictions are a guide, not a guarantee. Strength reflects results so far this season; a team with a new robot can beat its numbers.</>,
    },
    {
      id: 'strength',
      title: 'How the strength score works',
      unique: true,
      body: (
        <>
          <p>Every team with processed match results gets a <b>strength score from 0 to 100</b>, made of:</p>
          <ul className="list-disc space-y-1 pl-6">
            <li><b>50% CCWM</b> (Calculated Contribution to Winning Margin): how many points a team adds to its alliance&apos;s winning margin, worked out from all its matches except practice.</li>
            <li><b>25% skills</b>: the team&apos;s best combined skills score.</li>
            <li><b>25% win rate</b> across its matches this season, practice not counted.</li>
          </ul>
          <p>
            Each part is compared with the best teams of the season, so the score is relative: very few teams are near the top in all three at once.
            Teams with only one or two events are pulled toward the season average so a single lucky event doesn&apos;t inflate them; they show a
            <b> ?</b> next to their score.
          </p>
          <p>Tiers group teams by where they stand this season:</p>
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="rounded-full border border-purple-200 bg-purple-100 px-2.5 py-0.5 text-purple-700">Elite · top 5%</span>
            <span className="rounded-full border border-blue-200 bg-blue-100 px-2.5 py-0.5 text-blue-700">High · next 15%</span>
            <span className="rounded-full border border-teal-200 bg-teal-100 px-2.5 py-0.5 text-teal-700">Mid-High · next 25%</span>
            <span className="rounded-full border border-gray-200 bg-gray-100 px-2.5 py-0.5 text-gray-700">Mid · next 30%</span>
            <span className="rounded-full border border-amber-200 bg-amber-100 px-2.5 py-0.5 text-amber-700">Developing · the rest</span>
          </div>
          <p>Hover over any <b>S:</b> badge to see the numbers behind it.</p>
        </>
      ),
      images: [
        img('strength-tooltip', 960, 390, 'Tooltip on a strength badge showing win rate 58.9%, CCWM 15.39, skills 256 and 6 events',
          { maxWidth: 640, caption: 'Hovering S:43 shows its win rate, CCWM, skills and number of events.' }),
      ],
      tip: <>Teams with no processed results yet count as zero in a prediction, and the match card says so. Early in the season, read predictions with that in mind.</>,
    },
    {
      id: 'scout',
      title: 'Scout an upcoming event',
      unique: true,
      body: (
        <>
          <p>
            Open an upcoming event (from a team page or <b>Matches</b>) and its <b>Teams</b> tab. You get every registered team ranked by its
            <b> strength score</b> from this season&apos;s matches, with your team highlighted, so you know who the strongest teams are weeks before match day.
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li><b>Rank by Strength or Skills</b>: strength is the default; switch to world skills with one click.</li>
            <li>Teams that haven&apos;t played a match this season have no strength yet and are listed last, by skills. <b>Coverage</b> shows how many have one.</li>
            <li>A <b>?</b> next to a score means it rests on only one or two events.</li>
            <li><b>Filter by grade</b> for mixed High School / Middle School events.</li>
            <li><b>Export CSV</b> to share the list with your team or build a pick list.</li>
            <li>Sort by strength, skills score, autonomous, driver or world rank.</li>
            <li><b>Scout this event</b> opens your scouting notes for it (next step).</li>
          </ul>
        </>
      ),
      images: [
        img('event-rankings-strength', 1920, 1725, 'Teams tab for Rumble in the Rockies ranked by strength: 112 teams, 103 with a strength score, 1744X ranked first',
          { caption: 'The team list shows when it was last updated; new registrations appear automatically.' }),
      ],
    },
    {
      id: 'notes',
      title: 'Scouting notes and your pick list',
      unique: true,
      body: (
        <>
          <p>
            Numbers only tell part of the story. Open the <b>Scouting</b> tab on the event page (or <b>My Teams → Scouting</b>) to
            keep your own notes on every team at the event while you watch their matches:
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li><b>My rating</b> from 1 to 5 stars, <b>strength</b> and <b>weakness</b> tags such as <i>Strong auton</i> or <i>Breaks down</i>, and free notes.</li>
            <li>Notes you wrote about the same team at <b>earlier events</b> show while you edit, so you can see how they have improved.</li>
            <li>Sort by your rating, strength or skills, and filter by tag, to find the partner that fits your robot.</li>
          </ul>
          <p>
            For <b>alliance selection</b>, press <b>Pick</b> on the teams you want and put them in order with the arrows. When another alliance takes a team,
            tick it: the pick list always shows your <b>next pick</b>, the first team still available.
          </p>
          <p>
            Notes are saved in your browser. To work as a team, press <b>Share notes</b> and send the file to a teammate, who presses <b>Import</b>;
            when you both noted the same team, the newer note is kept. <b>CSV</b> opens the notes in a spreadsheet.
          </p>
        </>
      ),
      images: [
        img('scouting', 1920, 1500, 'Scouting tab for an event: teams with star ratings and strength tags, and a pick list with the next pick highlighted'),
        img('scouting-editor', 1920, 1350, 'Editing a team note: star rating, strength and weakness tags, notes, and a note from an earlier event',
          { caption: 'The editor shows your notes on this team from earlier events.' }),
      ],
      tip: <>Split the scouting between teammates (one watches each field), then import each other&apos;s files before alliance selection.</>,
    },
    {
      id: 'compare',
      title: 'Compare teams',
      body: (
        <p>
          Add up to four teams with the compare icon, then open <b>My Teams → Compare</b> in the top bar. You get their ranks and skills side by side,
          which helps when choosing alliance partners. <b>Favorites</b>, also under My Teams, keeps a shortlist of teams you follow.
        </p>
      ),
      images: [img('compare', 1920, 1320, 'Comparison of teams 2429A, 11111Y and 2982X')],
    },
    {
      id: 'phone',
      title: 'Use it at the venue',
      body: (
        <p>
          Every page works on a phone, including predictions. Keep the event&apos;s <b>Live</b> tab open in the pits: it updates by itself.
          Before you queue, tap your next match to see the alliances&apos; strengths and the prediction.
        </p>
      ),
      images: [img('phone', 780, 1688, 'A match’s details on a phone: both alliances with tiers and strength scores, and the match prediction', { maxWidth: 360 })],
      tip: <>Add the site to your phone&apos;s home screen (Share → Add to Home Screen) to open it like an app.</>,
    },
  ],
  faq: [
    { q: 'Where does the data come from?', a: <>Teams, events, matches and awards come from the official VEX data at events.vex.com. Skills rankings are refreshed every day; event team lists and results are kept up to date in the background.</> },
    { q: 'Does Near me track my location?', a: <>No. Your browser asks first; the position is rounded to about 1 km, sent only with the event search to find events near you, and not saved by the site. Turn <b>Near me</b> off to stop using it.</> },
    { q: 'Do I need an account?', a: <>No. Everything in this guide works without signing in. Favorites, the team you follow, your compare list and your scouting notes are saved in your browser on this device.</> },
    { q: 'Who can see my scouting notes?', a: <>Only you: they stay in your browser and are never sent to the site. Clearing your browser data removes them, so use <b>Share all notes</b> on the Scouting page now and then to keep a copy.</> },
    { q: 'Why does a team have no strength score?', a: <>The score needs processed match results from this season. Teams that haven&apos;t played yet, or whose events haven&apos;t been processed, show no score until they have. In event rankings they are listed after the teams that have one, by world skills; the notice above the table tells you how many there are.</> },
  ],
  other: { label: 'VEX IQ guide', href: '/guide/iq' },
};

export default function VrcGuidePage() {
  return <GuideArticle guide={guide} />;
}
