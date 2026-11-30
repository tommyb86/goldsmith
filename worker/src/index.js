// Goldsmith tick: GitHub's own schedule barely fires on this repo, so this Worker starts the
// update workflow every 10 minutes instead. The build checks Blizzard's snapshot time and stops
// early when nothing is new, so most ticks cost a few seconds of Actions time.
//
// Secret: GITHUB_TOKEN, a fine-grained token limited to tommyb86/goldsmith with
// "Actions: read and write" and nothing else.

const REPO = 'tommyb86/goldsmith';
const WORKFLOW = 'update.yml';

async function dispatch(env) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'goldsmith-tick',
    },
    // force: 'no' lets the build skip when the snapshot hasn't changed.
    body: JSON.stringify({ ref: 'main', inputs: { force: 'no' } }),
  });
  if (res.status !== 204) throw new Error(`GitHub said ${res.status}: ${await res.text()}`);
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(dispatch(env));
  },
  // Visiting the Worker's URL only reports that it is alive; it never starts a run.
  async fetch() {
    return new Response('Goldsmith tick is running. It starts the update every 10 minutes.\n');
  },
};
