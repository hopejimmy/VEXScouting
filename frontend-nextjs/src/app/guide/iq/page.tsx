import type { Metadata } from 'next';
import { GuideArticle, type Guide } from '@/components/guide/GuideArticle';

export const metadata: Metadata = {
  title: 'VEX IQ User Guide · VEX Scouting',
  description: 'A five-minute tour of VEX Scouting for VEX IQ teams: teamwork partner insights, live event pages, event scouting, partner notes, skills rankings and team comparison.',
};

const img = (name: string, width: number, height: number, alt: string, extra: Partial<{ caption: string; maxWidth: number }> = {}) =>
  ({ src: `/guide/iq/${name}.png`, width, height, alt, ...extra });

const guide: Guide = {
  program: 'VEX IQ Robotics Competition',
  title: 'Getting started with VEX Scouting for VEX IQ',
  intro: (
    <p>
      VEX Scouting puts every VEX IQ team&apos;s skills, events, awards and match history in one place, and helps you prepare:
      who your teamwork partners are and how strong they are, and how you stack up against everyone registered for your next event.
      This five-minute tour shows you where everything is. No account needed.
    </p>
  ),
  highlights: [
    { title: 'Know your partners', text: 'Every teamwork match shows your partner’s world rank and best driver skill.', stepId: 'teamwork' },
    { title: 'Scout an upcoming event', text: 'Every registered team, ranked by world skills, the moment registration opens.', stepId: 'scout' },
    { title: 'Ranks by grade', text: 'Elementary and Middle School teams are ranked within their own grade.', stepId: 'search' },
    { title: 'Partner notes', text: 'Note how each team plays with a partner, so you can plan together when you are paired.', stepId: 'notes' },
  ],
  steps: [
    {
      id: 'search',
      title: 'Find a team',
      body: (
        <>
          <p>
            On the home page choose <b>VEX IQ</b> and the season, then type a team number or name. Results appear as you type, grouped by grade.
            Each team shows its world skills rank within its grade (for example <b>MS #1</b> for Middle School) and its best autonomous and driver skills scores.
          </p>
          <p>Use the grade buttons to show only Elementary School or Middle School teams.</p>
        </>
      ),
      images: [
        img('home', 1920, 750, 'Home page with the VEX IQ / VRC switch, season picker and search box'),
        img('search', 1920, 810, 'Search results for 95014 showing team 95014X ranked Middle School #1', { caption: 'Ranks are within the team’s grade.' }),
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
            <b>Follow</b> makes it <i>your</i> VEX IQ team: it shows as <b>My team</b> at the top of the My Teams menu. You follow one team per program;
            following another replaces it, and clicking <b>Following</b> stops. If the team isn&apos;t a favorite yet, you&apos;re asked once whether to add it.
          </p>
        </>
      ),
      images: [
        img('team', 1920, 525, 'Team 95014X page header with rank, favorite and compare buttons, and skills scores'),
        img('team-events', 1920, 900, 'Season events for team 95014X with dates, locations and awards'),
      ],
      tip: <>Click an event to open its event page (step 4) on this team: its matches once the event has started, the teams registered for it before (step 8).</>,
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
        img('events-list', 1920, 1725, 'The Matches page on Today with VEX IQ picked: My teams’ events with the followed team’s and a favorite’s chips, then the search box, date buttons, program and area filters and the list of events'),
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
            <li><b>Live</b>: the matches as they are played and the standings (next step), then the finals.</li>
            <li><b>Skills</b> and <b>Awards</b> appear once the event has them (step 6).</li>
            <li><b>Teams</b> ranks every registered team by world skills (step 8).</li>
            <li><b>My team</b> shows the matches of the team you follow, each with its partner (step 7).</li>
            <li><b>Scouting</b> holds your partner notes for this event (step 9).</li>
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
        img('event-live', 1920, 1500, 'An event page during qualifications: Following 2285D, the tabs, progress with the next match, up next, after that, just played, the team’s next match, the schedule and the standings'),
      ],
    },
    {
      id: 'live',
      title: 'Live: follow the matches',
      body: (
        <>
          <p>
            During the event <b>Live</b> shows the matches on the field, up next and just played, the next matches of the teams you follow,
            the whole schedule in time blocks and the <b>standings</b> with average scores and rank changes. It updates on its own about every minute
            while matches are played; times are in your time zone. When the event runs late, it says by how much, and the times of matches still to play are estimates marked ~.
          </p>
          <p>
            Tap a match to see both partners and their shared teamwork score. The match has its own link, so you can share it.
            In the standings, tap <b>+ Note</b> or your stars to note how a team plays with a partner.
          </p>
        </>
      ),
      images: [
        img('match-detail', 768, 336, 'Details of a played teamwork match: the two partners and their shared score of 240 points', { maxWidth: 420 }),
      ],
      tip: <>The team you follow is highlighted on every tab, and its next matches are listed near the top of Live.</>,
    },
    {
      id: 'results',
      title: 'Finals, skills and awards',
      body: (
        <>
          <p>
            Once the finals start, Live switches to <b>Finals</b>: each pair&apos;s score and place as they play, from the lowest qualification ranks up,
            and the pairs still to come. When the last pair has played, the champions and how the team you follow did appear at the top.
          </p>
          <p>
            <b>Skills</b> appears once teams start their skills runs: the event&apos;s own skills ranking with each team&apos;s total, best driver
            and best autonomous score and how many attempts it used, refreshed about every 5 minutes during the event; switch between Elementary
            and Middle School when both compete. <b>Awards</b> appears once the awards are published: each award with its winners and what it
            qualifies for, such as the World Championship. Live then shows <b>Awards are in</b>, and the Excellence Award next to the champions.
          </p>
        </>
      ),
      images: [
        img('finals', 1920, 1160, 'A finished event: champions 48495D and 2996E with 228 points, the Excellence Award, how the followed team 48495D did, and the finals board with each pair’s place, qualification ranks and score'),
        img('skills', 1920, 1650, 'The Skills tab: the event’s skills ranking of 50 teams with each team’s total, best driver and autonomous score and attempts; the followed team 48495D highlighted'),
      ],
    },
    {
      id: 'teamwork',
      title: 'Teamwork matches: know your partner',
      unique: true,
      body: (
        <>
          <p>
            In VEX IQ teamwork matches the two teams work together and share one score. So <b>My team</b> on the event page shows each match as
            <b> You + Partner</b>: your team in blue, your partner in yellow, each with their <b>world rank</b> in their grade and their
            <b> best driver skill</b> this season, plus the match score once it&apos;s played.
          </p>
          <p>
            Before you queue, check who your next partners are and how experienced they are. A strong partner means you can
            plan an ambitious route; a newer team may need a simpler plan and clear instructions. During an event, press
            <b> Refresh</b> for the latest scores (<b>Live</b> updates by itself).
          </p>
        </>
      ),
      images: [
        img('matches', 1920, 1350, 'My team tab for team 95014X at its event: each match shows You and Partner with world rank, best driver skill and the match score',
          { caption: 'Practice, teamwork and finals matches, each with your partner’s level.' }),
      ],
      tip: <>The <b>Teams</b> tab on the event page ranks every team at the event by skills.</>,
    },
    {
      id: 'scout',
      title: 'Scout an upcoming event',
      unique: true,
      body: (
        <>
          <p>
            Open an upcoming event (from a team page or <b>Matches</b>) and its <b>Teams</b> tab. You get every registered team ranked by this season&apos;s world skills, with your team
            highlighted, so you know where you stand and who the top teams are weeks before the event.
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li><b>Coverage</b> shows how many registered teams already have skills scores.</li>
            <li><b>Filter by grade</b> for blended Elementary / Middle School events.</li>
            <li><b>Export CSV</b> to share the list with your team or coach.</li>
            <li>Sort by score, autonomous, driver or world rank.</li>
            <li><b>Scout this event</b> opens your notes on its teams (next step).</li>
          </ul>
        </>
      ),
      images: [
        img('event-rankings', 1920, 1725, 'Teams tab for Ignite the Northwest: 58 teams, 93% coverage, 95014X ranked first',
          { caption: 'The team list shows when it was last updated; new registrations appear automatically.' }),
      ],
    },
    {
      id: 'notes',
      title: 'Partner notes',
      unique: true,
      body: (
        <>
          <p>
            In VEX IQ you can&apos;t choose your partners, but you can be ready for them. Open the <b>Scouting</b> tab on the event page
            (or open <b>My Teams → Scouting</b>) to keep notes on every team at the event, including those without a skills score yet:
          </p>
          <ul className="list-disc space-y-1 pl-6">
            <li><b>My rating</b> from 1 to 5 stars, <b>strength</b> and <b>weakness</b> tags such as <i>Good communication</i> or <i>Needs clear plan</i>, and free notes.</li>
            <li>Notes from <b>earlier events</b> show while you edit, so you remember a team you played with before.</li>
            <li>Before a match, find your partner, check your notes and agree on a plan that suits both robots.</li>
          </ul>
          <p>
            Notes are saved in your browser. Press <b>Share notes</b> to send them to a teammate or coach, who presses <b>Import</b>;
            when you both noted the same team, the newer note is kept.
          </p>
        </>
      ),
      images: [
        img('scouting', 1920, 1500, 'Scouting tab for a VEX IQ event: partner notes with star ratings and strength tags'),
      ],
      tip: <>Write a line right after each teamwork match while it&apos;s fresh: what went well together, and what to change next time.</>,
    },
    {
      id: 'compare',
      title: 'Compare teams',
      body: (
        <p>
          Add up to four teams with the compare icon, then open <b>My Teams → Compare</b> in the top bar to see their ranks and skills side by side.
          <b>Favorites</b>, also under My Teams, keeps a shortlist of teams you follow.
        </p>
      ),
      images: [img('compare', 1920, 1320, 'Comparison of three top VEX IQ teams')],
    },
    {
      id: 'phone',
      title: 'Use it at the venue',
      body: (
        <p>
          Every page works on a phone. Keep the event&apos;s <b>Live</b> tab open in the pits: it updates by itself and lists the next matches
          of the team you follow, so you can check your next partner before you queue.
        </p>
      ),
      images: [img('phone', 780, 1688, 'The Live tab on a phone: progress with the next match, up next, after that, just played and the followed team’s next matches', { maxWidth: 360 })],
      tip: <>Add the site to your phone&apos;s home screen (Share → Add to Home Screen) to open it like an app.</>,
    },
  ],
  faq: [
    { q: 'Where does the data come from?', a: <>Teams, events, matches and awards come from the official VEX data at events.vex.com. Skills rankings are refreshed every day; event team lists and results are kept up to date in the background.</> },
    { q: 'Does Near me track my location?', a: <>No. Your browser asks first; the position is rounded to about 1 km, sent only with the event search to find events near you, and not saved by the site. Turn <b>Near me</b> off to stop using it.</> },
    { q: 'Do I need an account?', a: <>No. Everything in this guide works without signing in. Favorites, the team you follow, your compare list and your partner notes are saved in your browser on this device.</> },
    { q: 'Who can see my notes?', a: <>Only you: they stay in your browser and are never sent to the site. Clearing your browser data removes them, so use <b>Share all notes</b> on the Scouting page now and then to keep a copy.</> },
    { q: 'Why is there no win prediction for VEX IQ?', a: <>Teamwork matches are cooperative: both teams share the score, so there is no opponent to predict against. Partner ranks and driver skills are the more useful signal.</> },
    { q: 'Why is a team missing from event rankings?', a: <>The table only lists teams with a skills score this season. The notice above it tells you how many registered teams don&apos;t have one yet.</> },
  ],
  other: { label: 'VRC guide', href: '/guide/vrc' },
};

export default function IqGuidePage() {
  return <GuideArticle guide={guide} />;
}
