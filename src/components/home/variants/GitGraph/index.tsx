import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stats, stack, formatDate} from '../../data';
import styles from './styles.module.css';

const POSTS_SHOWN = 4;

/** Dated posts, newest first by publish date (ISO strings sort correctly), capped. */
const timeline = [...posts].sort((a, b) => b.date.localeCompare(a.date)).slice(0, POSTS_SHOWN);

/** One branch per docs section, carrying that section's recently updated notes (no dates claimed). */
const branches = sections.map((s) => ({section: s, items: notes.filter((n) => n.section === s.label)}));

const step = (i: number) => ({'--i': i}) as CSSProperties;
const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type BranchSeg = 'none' | 'fromNode' | 'full' | 'toNode';

/** Graph cell for the sections graph: a neutral trunk, with a blue branch lane per section. */
function TrunkGraph({
  kind,
  branch = 'none',
  trunkEnd = false,
}: {
  kind: 'fork' | 'note' | 'end';
  branch?: BranchSeg;
  trunkEnd?: boolean;
}): ReactNode {
  const node = kind === 'fork' ? styles.nodeFork : kind === 'note' ? styles.nodeNote : styles.nodeEnd;
  return (
    <span className={styles.graph} aria-hidden="true">
      <span className={cx(styles.lane, styles.trunk, trunkEnd && styles.segToNode)} />
      {kind === 'fork' && (
        <svg className={styles.curve} viewBox="0 0 48 22" width="48" height="22" focusable="false">
          <path d="M12 0 C12 15 32 7 32 22" />
        </svg>
      )}
      {branch !== 'none' && (
        <span
          className={cx(
            styles.lane,
            styles.branchLane,
            branch === 'fromNode' && styles.segFromNode,
            branch === 'toNode' && styles.segToNode,
          )}
        />
      )}
      <span className={cx(styles.node, node)} />
    </span>
  );
}

function Branches(): ReactNode {
  if (branches.length === 0) return null;
  return (
    <section className={styles.branchesPanel} aria-labelledby="gg-branches">
      <h2 id="gg-branches" className={styles.sectionHeading}>
        Notes by section
      </h2>
      <p className={styles.lede}>
        {totalDocs} notes across {sections.length} sections, each branch listing its recently updated notes.
      </p>
      <ol className={styles.log}>
        {branches.map(({section: s, items}, si) => (
          <li key={s.key} className={styles.branch} style={step(si)}>
            <div className={styles.row}>
              <TrunkGraph kind="fork" branch={items.length > 0 ? 'fromNode' : 'none'} />
              <div className={styles.branchBody}>
                <h3 className={styles.branchHeading}>
                  <Link className={styles.branchLink} to={s.to}>
                    <span className={styles.branchLabel}>{s.label}</span>
                    <span className={styles.count}>{plural(s.docs, 'doc', 'docs')}</span>
                  </Link>
                </h3>
                <p className={styles.blurb}>{s.blurb}</p>
              </div>
            </div>
            {items.length > 0 && (
              <ul className={styles.log}>
                {items.map((n, ni) => (
                  <li key={n.to} className={styles.row}>
                    <TrunkGraph kind="note" branch={ni === items.length - 1 ? 'toNode' : 'full'} />
                    <Link className={styles.commit} to={n.to}>
                      <span className={styles.title}>{n.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      <div className={cx(styles.row, styles.endRow)}>
        <TrunkGraph kind="end" trunkEnd />
        <Link className={cx(styles.commit, styles.endLink)} to="/docs/intro">
          <span className={styles.title}>All notes, from the intro</span>
        </Link>
      </div>
    </section>
  );
}

function History(): ReactNode {
  if (timeline.length === 0) return null;
  return (
    <section className={`${styles.card} ${styles.history}`} aria-labelledby="gg-history">
      <h2 id="gg-history" className={styles.railHeading}>
        Recent posts
      </h2>
      <p className={styles.railNote}>The latest writing from the blog, newest first.</p>
      <ol className={styles.log}>
        {timeline.map((p, i) => (
          <li key={p.to} className={styles.row} style={step(i)}>
            <span className={styles.graph} aria-hidden="true">
              <span className={cx(styles.lane, styles.trunk, i === 0 && styles.segFromNode)} />
              <span className={cx(styles.node, styles.nodePost)} />
            </span>
            <Link className={styles.commit} to={p.to}>
              <span className={styles.title}>{p.title}</span>
              <span className={styles.meta}>
                <time className={styles.date} dateTime={p.date}>
                  {formatDate(p.date)}
                </time>
                <span className={styles.tags}>{p.tags.join(' ')}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <div className={cx(styles.row, styles.endRow)}>
        <span className={styles.graph} aria-hidden="true">
          <span className={cx(styles.lane, styles.trunk, styles.segToNode)} />
          <span className={cx(styles.node, styles.nodeEnd)} />
        </span>
        <Link className={cx(styles.commit, styles.endLink)} to="/blog">
          <span className={styles.title}>All {posts.length} posts</span>
        </Link>
      </div>
    </section>
  );
}

export default function GitGraph(): ReactNode {
  return (
    <main className={styles.root}>
      <div className={styles.layout}>
        <header className={styles.intro}>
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
          </div>
          <div className={styles.quiet} style={step(4)}>
            <Link className={styles.quietLink} to="/about">
              About me
            </Link>
            <Link className={styles.quietLink} href={owner.github}>
              GitHub ({owner.handle})
            </Link>
          </div>
        </header>

        <Branches />

        {(stats.length > 0 || stack.length > 0) && (
          <aside className={styles.rail} aria-label="Results and stack">
            {stats.length > 0 && (
              <section className={styles.card} aria-labelledby="gg-results">
                <h2 id="gg-results" className={styles.railHeading}>
                  Results
                </h2>
                <p className={styles.railNote}>From the About page; each links to the note behind it.</p>
                <ul className={styles.results}>
                  {stats.map((s) => (
                    <li key={s.label}>
                      <Link className={styles.result} to={s.to}>
                        <span className={styles.resultValue}>
                          {s.value}
                          {s.unit && <span className={styles.unit}> {s.unit}</span>}
                        </span>
                        <span className={styles.resultLabel}>{s.label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {stack.length > 0 && (
              <section className={styles.card} aria-labelledby="gg-stack">
                <h2 id="gg-stack" className={styles.railHeading}>
                  Stack
                </h2>
                <ul className={styles.stack}>
                  {stack.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        )}

        <History />
      </div>
    </main>
  );
}
