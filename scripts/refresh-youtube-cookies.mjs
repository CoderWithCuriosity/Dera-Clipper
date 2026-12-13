// Refresh YouTube cookies from a Chromium profile, for yt-dlp.
// Node must run this from a directory that contains node_modules/puppeteer.
// On the server it is copied into /opt/puppeteer-tools/ during deploy.
//   node refresh-youtube-cookies.mjs --profile <dir> --out <cookies.txt>
import puppeteer from 'puppeteer';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const profileDir = resolve(arg('profile', ''));
const outFile = resolve(arg('out', ''));
if (!profileDir || !outFile) {
  console.error('usage: node refresh-youtube-cookies.mjs --profile <dir> --out <cookies.txt>');
  process.exit(2);
}

const WANTED = ['.youtube.com', '.google.com', '.googlevideo.com', '.ytimg.com'];
const wanted = (domain) =>
  WANTED.some((d) => domain === d.replace(/^\./, '') || domain.endsWith(d));

const browser = await puppeteer.launch({
  headless: 'shell',
  userDataDir: profileDir,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled',
  ],
});

try {
  const page = await browser.newPage();
  await page.goto('https://www.youtube.com/', {
    waitUntil: 'networkidle2',
    timeout: 45_000,
  });

  const cookies = await page.cookies();
  const picked = cookies.filter((c) => wanted(c.domain));
  if (picked.length === 0) {
    console.error('No YouTube cookies found in the profile (not logged in?)');
    process.exit(3);
  }

  const lines = ['# Netscape HTTP Cookie File', `# exported ${new Date().toISOString()}`];
  for (const c of picked) {
    const domain = c.domain;
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expires = c.expires && c.expires > 0 ? Math.floor(c.expires) : 0;
    lines.push(
      [domain, includeSub, c.path || '/', secure, String(expires), c.name, c.value].join('\t')
    );
  }
  writeFileSync(outFile, lines.join('\n') + '\n', { encoding: 'utf-8' });
  console.log(`wrote ${picked.length} cookies to ${outFile}`);
} catch (err) {
  console.error(String(err && err.stack ? err.stack : err));
  process.exitCode = 1;
} finally {
  await browser.close();
}