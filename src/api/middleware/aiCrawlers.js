// Keeps AI crawlers off the site. In the week of Dec 17-24, 2026 Meta's AI
// crawlers made about 95% of all API requests: they open every team and event
// page and run its scripts, so one page view is several API calls.
//
// Search engines (Googlebot, Bingbot, Applebot) and link previews
// (facebookexternalhit) are deliberately not listed.

// robots.txt names. Keep frontend-nextjs/public/robots.txt in step; the test
// next to this file compares the two.
export const AI_CRAWLERS = [
  'meta-externalagent',
  'meta-webindexer',
  'FacebookBot',
  'GPTBot',
  'ClaudeBot',
  'CCBot',
  'Amazonbot',
  'Bytespider',
  'Google-Extended',
  'Applebot-Extended',
];

// These two are robots.txt switches only: no request ever carries the name.
const ROBOTS_ONLY = new Set(['Google-Extended', 'Applebot-Extended']);

const AI_CRAWLER_UA = new RegExp(AI_CRAWLERS.filter((name) => !ROBOTS_ONLY.has(name)).join('|'), 'i');

export function isAiCrawler(userAgent) {
  return AI_CRAWLER_UA.test(userAgent || '');
}

export const ROBOTS_TXT = `${AI_CRAWLERS.map((name) => `User-agent: ${name}`).join('\n')}
Disallow: /

User-agent: *
Allow: /
`;

// Crawlers read robots.txt per host, so the API host answers with its own copy
// (it used to be a 404). Everything else is refused by the crawler's own name,
// never by IP address: people at a venue share one.
export function aiCrawlerGuard(req, res, next) {
  if (req.path === '/robots.txt' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.set('Cache-Control', 'public, max-age=3600');
    return res.type('text/plain').send(ROBOTS_TXT);
  }
  if (isAiCrawler(req.get('user-agent'))) {
    return res.status(403).json({ error: 'AI crawlers are not allowed. See /robots.txt.' });
  }
  next();
}
