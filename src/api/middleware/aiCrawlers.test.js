import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AI_CRAWLERS, ROBOTS_TXT, aiCrawlerGuard, isAiCrawler } from './aiCrawlers.js';

const META = '(+https://developers.facebook.com/docs/sharing/webmasters/crawler)';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const BLOCKED = {
  'Meta-ExternalAgent on Windows': `${CHROME} (compatible; meta-externalagent/1.1 ${META})`,
  'Meta-ExternalAgent, short form': 'meta-externalagent/1.1',
  'Meta-WebIndexer': `${CHROME} (compatible; meta-webindexer/1.1 ${META})`,
  GPTBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  ClaudeBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  CCBot: 'CCBot/2.0 (https://commoncrawl.org/faq/)',
};

const ALLOWED = {
  'Chrome on Windows': CHROME,
  'Safari on iPhone': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1',
  WeChat: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.81(0x18005130) NetType/WIFI Language/zh_CN',
  'Facebook in-app browser': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/500.0.0.0.0;FBDV/iPhone15,2]',
  'Facebook link preview': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  Googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  Bingbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/136.0.0.0 Safari/537.36',
  Applebot: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
  'Stripe webhook': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)',
  'no user agent': undefined,
};

// Runs the guard with a minimal stand-in for Express's req and res.
function run({ path = '/api/teams/886V', method = 'GET', ua } = {}) {
  const out = { status: 200, headers: {}, body: undefined, passed: false };
  const res = {
    set(name, value) { out.headers[name.toLowerCase()] = value; return res; },
    type(value) { out.type = value; return res; },
    status(code) { out.status = code; return res; },
    json(body) { out.body = body; return res; },
    send(body) { out.body = body; return res; },
  };
  aiCrawlerGuard({ path, method, get: (name) => (name === 'user-agent' ? ua : undefined) }, res, () => { out.passed = true; });
  return out;
}

// What a robots.txt says about one crawler: its own group, else the * group.
function robotsAllows(text, name) {
  const groups = [];
  let open = null;
  for (const line of text.split('\n')) {
    const [, key, value] = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/) || [];
    if (!key) continue;
    if (key.toLowerCase() === 'user-agent') {
      if (!open || open.rules.length) groups.push(open = { agents: [], rules: [] });
      open.agents.push(value.toLowerCase());
    } else open?.rules.push([key.toLowerCase(), value]);
  }
  const group = groups.find((g) => g.agents.includes(name.toLowerCase())) || groups.find((g) => g.agents.includes('*'));
  return !group?.rules.some(([key, value]) => key === 'disallow' && value === '/');
}

for (const [name, ua] of Object.entries(BLOCKED)) {
  test(`refuses ${name}`, () => {
    assert.equal(isAiCrawler(ua), true);
    const out = run({ ua });
    assert.equal(out.status, 403);
    assert.equal(out.passed, false);
  });
}

for (const [name, ua] of Object.entries(ALLOWED)) {
  test(`lets ${name} through`, () => {
    const out = run({ ua });
    assert.equal(out.passed, true);
    assert.equal(out.status, 200);
  });
}

test('a refused crawler can still read robots.txt', () => {
  const out = run({ path: '/robots.txt', ua: BLOCKED['Meta-ExternalAgent, short form'] });
  assert.equal(out.status, 200);
  assert.equal(out.type, 'text/plain');
  assert.equal(out.body, ROBOTS_TXT);
});

const siteRobots = readFileSync(new URL('../../../frontend-nextjs/public/robots.txt', import.meta.url), 'utf8');

for (const [host, text] of [['site', siteRobots], ['API', ROBOTS_TXT]]) {
  test(`${host} robots.txt bars every AI crawler and nobody else`, () => {
    for (const name of AI_CRAWLERS) assert.equal(robotsAllows(text, name), false, name);
    for (const name of ['Googlebot', 'bingbot', 'DuckDuckBot', 'Applebot', 'facebookexternalhit', 'Twitterbot']) {
      assert.equal(robotsAllows(text, name), true, name);
    }
  });
}
