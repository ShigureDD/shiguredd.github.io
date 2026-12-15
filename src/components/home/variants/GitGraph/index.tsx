import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stack, formatDate} from '../../data';
import styles from './styles.module.css';

type Lane = 'notes' | 'blog';

type Commit = {
  lane: Lane;
  title: string;
  to: string;
  hash: string;
  date?: string;
  section?: string;
};

const NOTES_SHOWN = 8;

/** FNV-1a over the title, cut to 7 hex chars. Pure, so server and client agree. */
function shortHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 7);
}

/** ".NET" -> "dotnet", "AI Agents" -> "ai-agents". */
function branchName(label: string): string {
  return label
    .replace(/^\./, 'dot')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Interleave the two lanes by relative position. Each lane keeps its own order
 * (posts by date, notes in data order); notes carry no dates, so none are shown.
 */
function buildHistory(): Commit[] {
  const shownNotes = notes.slice(0, NOTES_SHOWN);
  const blog = posts.map((p, i) => ({
    pos: (i + 0.5) / posts.length,
    commit: {lane: 'blog' as const, title: p.title, to: p.to, date: p.date, hash: shortHash(p.title)},
  }));
  const docs = shownNotes.map((n, i) => ({
    pos: (i + 0.5) / shownNotes.length,
    commit: {lane: 'notes' as const, title: n.title, to: n.to, section: n.section, hash: shortHash(n.title)},
  }));
  return [...blog, ...docs].sort((a, b) => a.pos - b.pos).map((x) => x.commit);
}

const history = buildHistory();

const step = (i: number) => ({'--i': i}) as CSSProperties;

const laneStyle: Record<Lane, {node: string; tag: string; row: string}> = {
  notes: {node: styles.nodeNotes, tag: styles.tagNotes, row: styles.rowNotes},
  blog: {node: styles.nodeBlog, tag: styles.tagBlog, row: styles.rowBlog},
};

function Lanes({main = true, side = true}: {main?: boolean; side?: boolean}): ReactNode {
  return (
    <>
      {main && <span className={`${styles.lane} ${styles.laneMain}`} />}
      {side && <span className={`${styles.lane} ${styles.laneNotes}`} />}
      {side && <span className={`${styles.lane} ${styles.laneBlog}`} />}
    </>
  );
}

function HeadRow(): ReactNode {
  return (
    <div className={`${styles.row} ${styles.headRow}`}>
      <div className={styles.graph} aria-hidden="true">
        <svg className={styles.curves} viewBox="0 0 64 48" width="64" height="48" focusable="false">
          <path className={styles.curveNotes} d="M12 24 C12 38 32 34 32 48" />
          <path className={styles.curveBlog} d="M12 24 C12 40 52 32 52 48" />
        </svg>
        <Lanes />
        <span className={`${styles.node} ${styles.nodeRef}`} />
      </div>
      <p className={styles.body}>
        <code className={styles.hash}>{shortHash(owner.handle)}</code>
        <span className={styles.refText}>
          <span className={styles.ref}>
            <span className={styles.refHead}>HEAD</span> -&gt; master
          </span>
          <span className={styles.counts}>
            {totalDocs} notes and {posts.length} posts
          </span>
        </span>
      </p>
    </div>
  );
}

function CommitRow({commit, index}: {commit: Commit; index: number}): ReactNode {
  const lane = laneStyle[commit.lane];
  return (
    <li className={`${styles.row} ${lane.row}`} style={step(index)}>
      <div className={styles.graph} aria-hidden="true">
        <Lanes />
        <span className={`${styles.node} ${lane.node}`} />
      </div>
      <div className={styles.body}>
        <code className={styles.hash}>{commit.hash}</code>
        <Link className={styles.title} to={commit.to}>
          {commit.title}
        </Link>
        <p className={styles.meta}>
          <span className={`${styles.tag} ${lane.tag}`}>{commit.lane}</span>
          {commit.date ? (
            <time dateTime={commit.date}>{formatDate(commit.date)}</time>
          ) : (
            <span>{commit.section}</span>
          )}
        </p>
      </div>
    </li>
  );
}

function ForkRow({index}: {index: number}): ReactNode {
  return (
    <li className={`${styles.row} ${styles.forkRow}`} style={step(index)}>
      <div className={styles.graph} aria-hidden="true">
        <svg className={styles.curves} viewBox="0 0 64 48" width="64" height="48" focusable="false">
          <path className={styles.curveNotes} d="M32 0 C32 14 12 10 12 24" />
          <path className={styles.curveBlog} d="M52 0 C52 16 12 8 12 24" />
        </svg>
        <Lanes side={false} />
        <span className={`${styles.node} ${styles.nodeRef}`} />
      </div>
      <div className={styles.body}>
        <code className={styles.hash}>{shortHash(owner.github)}</code>
        <p className={styles.forkText}>
          Older history is in <Link to="/docs/intro">all {totalDocs} notes</Link> and the{' '}
          <Link to="/blog">blog archive</Link>.
        </p>
      </div>
    </li>
  );
}

export default function GitGraph(): ReactNode {
  return (
    <main className={styles.root}>
      <div className={styles.layout}>
        <div className={styles.primaryCol}>
          <header className={styles.header}>
            <div className={styles.intro}>
              <h1 className={styles.name} style={step(0)}>
                {owner.name}
              </h1>
              <p className={styles.role} style={step(1)}>
                {owner.role} in {owner.location}, with {owner.years} years of experience
              </p>
              <p className={styles.summary} style={step(2)}>
                {owner.summary}
              </p>
              <div className={styles.actions} style={step(3)}>
                <Link className={styles.btnPrimary} to="/docs/intro">
                  Read the notes
                </Link>
                <Link className={styles.btnSecondary} to="/blog">
                  Read the blog
                </Link>
                <span className={styles.quiet}>
                  <Link className={styles.quietLink} to="/about">
                    About
                  </Link>
                  <Link className={styles.quietLink} href={owner.github}>
                    GitHub
                  </Link>
                </span>
              </div>
            </div>
            <HeadRow />
          </header>

          <section className={styles.history} aria-labelledby="gg-history">
            <h2 id="gg-history" className={styles.srOnly}>
              Recent posts and notes
            </h2>
            <ol className={styles.log}>
              {history.map((c, i) => (
                <CommitRow key={c.to} commit={c} index={i} />
              ))}
              <ForkRow index={history.length} />
            </ol>
          </section>
        </div>

        <aside className={styles.rail} aria-label="Docs sections and stack">
          <div className={styles.railInner}>
            <section aria-labelledby="gg-branches">
              <h2 id="gg-branches" className={styles.railHeading}>
                Branches
              </h2>
              <p className={styles.railNote}>One per docs section, {totalDocs} notes in all.</p>
              <ul className={styles.branches}>
                {sections.map((s) => (
                  <li key={s.key} className={styles.branchItem}>
                    <Link className={styles.branch} to={s.to}>
                      <span className={styles.dot} aria-hidden="true" />
                      <code className={styles.branchName}>{branchName(s.label)}</code>
                      <span className={styles.count}>
                        {s.docs} {s.docs === 1 ? 'doc' : 'docs'}
                      </span>
                      <span className={styles.blurb}>{s.blurb}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
            <section className={styles.stackBlock} aria-labelledby="gg-stack">
              <h2 id="gg-stack" className={styles.railHeading}>
                Stack
              </h2>
              <ul className={styles.stack}>
                {stack.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </section>
          </div>
        </aside>
      </div>
    </main>
  );
}
