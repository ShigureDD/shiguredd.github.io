import type {ReactNode} from 'react';
import Head from '@docusaurus/Head';
import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';

const previews = [
  {to: '/lab/home-agent-trace', name: 'Agent run trace', idea: 'The hero replays an AI agent run: spec, plan, tool calls, tests, ship. Each step links to the note that explains it.'},
  {to: '/lab/home-git-graph', name: 'Git graph', idea: 'Posts and notes laid out as a commit history, with one branch lane per kind of writing.'},
  {to: '/lab/home-terminal', name: 'Terminal session', idea: 'A shell session where whoami, ls and git log print the sections and posts as links.'},
  {to: '/lab/home-blueprint', name: 'Blueprint', idea: 'An engineering drawing of the site: sections as labelled parts, a title block and a parts list.'},
  {to: '/lab/home-observability', name: 'Observability dashboard', idea: 'A monitoring dashboard built from real numbers: throughput, p95 latency, notes per section, recent events.'},
];

export default function Lab(): ReactNode {
  return (
    <Layout title="Home page previews" description="Five candidate layouts for the home page.">
      <Head>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <main className="container margin-vert--xl" style={{maxWidth: 880}}>
        <h1>Home page previews</h1>
        <p>Five candidate layouts for the home page. Each one supports light and dark mode and works on mobile.</p>
        <ol>
          {previews.map((p) => (
            <li key={p.to} className="margin-bottom--md">
              <Link to={p.to}>
                <strong>{p.name}</strong>
              </Link>
              <br />
              {p.idea}
            </li>
          ))}
        </ol>
      </main>
    </Layout>
  );
}
