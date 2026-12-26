// Builds www/releases.json: one static snapshot of the latest release / tag / commit for every
// tracker entry, so the browser makes one same-origin request instead of N GitHub API calls.
// Run by .github/workflows/update-releases.yml (or locally: npm run releases).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'script.src.js'), 'utf8');
const match = source.match(/const repositories = \[([\s\S]*?)\];/);
if (!match) {
  console.error('repositories array not found in script.src.js');
  process.exit(1);
}
const repositories = Array.from(
  match[1].matchAll(/\{ repo: '([^']+)',\s+displayName: '([^']+)'([^}]*)\}/g),
  ([, repo, displayName, config]) => ({
    repo,
    displayName,
    type: /type:\s*'([^']+)'/.exec(config)?.[1] || 'release',
  })
);

const headers = { 'User-Agent': 'KoalaStartpage-releases', Accept: 'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function getJson(url) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

async function latestCommits(repo) {
  const commits = await getJson(`https://api.github.com/repos/${repo}/commits?per_page=1`);
  if (!Array.isArray(commits) || !commits[0]?.commit?.author) return null;
  return { sha: commits[0].sha, date: commits[0].commit.author.date };
}

async function resolve(item) {
  const fallbackRelease = `https://github.com/${item.repo}/releases`;
  const fallbackCommits = `https://github.com/${item.repo}/commits`;
  try {
    if (item.type === 'commit') {
      const c = await latestCommits(item.repo);
      if (!c) return { displayName: item.displayName, tag: null, url: fallbackCommits, date: null, status: 'none' };
      return { displayName: item.displayName, tag: 'Latest Commit', url: fallbackCommits, date: c.date, status: 'ok' };
    }
    if (item.type === 'tags') {
      const tags = await getJson(`https://api.github.com/repos/${item.repo}/tags?per_page=1`);
      if (!Array.isArray(tags) || tags.length === 0) {
        return { displayName: item.displayName, tag: null, url: fallbackRelease, date: null, status: 'none' };
      }
      const c = await latestCommits(item.repo);
      return { displayName: item.displayName, tag: tags[0].name, url: fallbackRelease, date: c ? c.date : null, status: 'ok' };
    }
    try {
      const rel = await getJson(`https://api.github.com/repos/${item.repo}/releases/latest`);
      return { displayName: item.displayName, tag: rel.tag_name, url: rel.html_url, date: rel.published_at, status: 'ok' };
    } catch (err) {
      if (!/HTTP 404/.test(err.message)) throw err;
      const c = await latestCommits(item.repo);
      if (!c) return { displayName: item.displayName, tag: null, url: fallbackRelease, date: null, status: 'none' };
      return { displayName: item.displayName, tag: 'Latest Commit', url: fallbackCommits, date: c.date, status: 'ok' };
    }
  } catch (err) {
    console.error(`# ${item.displayName}: ${err.message}`);
    return { displayName: item.displayName, tag: null, url: fallbackCommits, date: null, status: 'error' };
  }
}

(async () => {
  const out = [];
  // small concurrency window to stay polite with unauthenticated rate limits
  for (let i = 0; i < repositories.length; i += 5) {
    const batch = repositories.slice(i, i + 5);
    out.push(...(await Promise.all(batch.map(resolve))));
  }
  out.sort((a, b) => {
    if (a.date && b.date) return new Date(b.date) - new Date(a.date);
    if (a.date) return -1;
    if (b.date) return 1;
    return 0;
  });
  const target = path.join(root, 'www', 'releases.json');
  fs.writeFileSync(target, JSON.stringify(out, null, 1) + '\n');
  const ok = out.filter((r) => r.status === 'ok').length;
  console.log(`wrote ${out.length} tracker entries (${ok} ok) -> ${target}`);
  if (ok === 0) process.exit(1);
})();
