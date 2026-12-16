import type {CSSProperties, ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stats, formatDate} from '../../data';
import styles from './styles.module.css';

// "Classic Docusaurus home", made real: a primary-tinted hero banner, then a features band.
// The features band is the signature: the docs tree drawn as a build pipeline, one stage per
// section, largest first. Every word and number below comes from ../../data.

const ranked = [...sections].sort((a, b) => b.docs - a.docs);
const maxDocs = Math.max(1, ranked[0]?.docs ?? 1);
const recentNotes = notes.slice(0, 6);
const recentPosts = posts.slice(0, 4);

function docCount(n: number): string {
  return `${n} ${n === 1 ? 'doc' : 'docs'}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function vars(docs: number, i: number): CSSProperties {
  return {'--share': Math.min(1, docs / maxDocs).toFixed(3), '--i': i} as CSSProperties;
}

const blurbId = (key: string) => `current-stage-${key}-blurb`;

function Hero(): ReactNode {
  return (
    <header className={styles.hero}>
      <div className={clsx('container', styles.wrap, styles.heroGrid)}>
        <div className={styles.intro}>
          <p className={styles.eyebrow}>
            <span className={styles.handle}>{owner.handle}</span>
            <span aria-hidden="true">/</span>
            <span>notes and blog</span>
          </p>
          <h1 className={styles.name}>{owner.name}</h1>
          <p className={styles.role}>
            {owner.role}
            <span className={styles.dot} aria-hidden="true" />
            {owner.location}
            <span className={styles.dot} aria-hidden="true" />
            {owner.years} years
          </p>
          <p className={styles.summary}>{owner.summary}</p>
          <div className={styles.ctas}>
            <Link to="/docs/intro" className={clsx('button button--primary button--lg', styles.btn, styles.btnPrimary)}>
              Read the notes
            </Link>
            <Link to="/blog" className={clsx('button button--secondary button--lg', styles.btn, styles.btnSecondary)}>
              Read the blog
            </Link>
            <span className={styles.ctaLinks}>
              <Link to="/about" className={styles.textLink}>
                About me
              </Link>
              <Link href={owner.github} className={styles.textLink}>
                GitHub ({owner.handle})
              </Link>
            </span>
          </div>
        </div>

        {stats.length > 0 && (
          <aside className={styles.results} aria-labelledby="current-results">
            <h2 id="current-results" className={styles.resultsTitle}>
              Results from the notes
            </h2>
            <ul className={styles.statList}>
              {stats.map((s) => (
                <li key={s.label}>
                  <Link to={s.to} className={styles.statLink}>
                    <span className={styles.statValue}>
                      {s.value}
                      {s.unit && <span className={styles.statUnit}> {s.unit}</span>}
                    </span>{' '}
                    <span className={styles.statLabel}>{s.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </header>
  );
}

// Each stage is one link (label + doc count). The blurb and topics sit outside the link,
// so they stay selectable; the blurb is attached with aria-describedby.
function Pipeline(): ReactNode {
  return (
    <section className={styles.band} aria-labelledby="current-sections">
      <div className={clsx('container', styles.wrap)}>
        <div className={styles.bandHead}>
          <h2 id="current-sections" className={styles.h2}>
            Notes by section
          </h2>
          {ranked.length > 0 && totalDocs > 0 && (
            <p className={styles.headNote}>
              {docCount(totalDocs)} in {ranked.length} {ranked.length === 1 ? 'section' : 'sections'}, largest first
            </p>
          )}
        </div>

        <div className={styles.panel}>
          {ranked.length > 0 ? (
            <ol className={styles.stages}>
              {ranked.map((s, i) => (
                <li key={s.key} className={clsx(styles.stage, i === 0 && styles.stageLead)} style={vars(s.docs, i)}>
                  <span className={styles.node} aria-hidden="true">
                    {pad(i + 1)}
                  </span>
                  <h3 className={styles.stageHead}>
                    <Link to={s.to} className={styles.stageLink} aria-describedby={blurbId(s.key)}>
                      <span className={styles.stageLabel}>{s.label}</span>{' '}
                      <span className={styles.stageCount}>{docCount(s.docs)}</span>
                      <span className={styles.seg} aria-hidden="true" />
                    </Link>
                  </h3>
                  <p id={blurbId(s.key)} className={styles.stageBlurb}>
                    {s.blurb}
                  </p>
                  {s.topics.length > 0 && (
                    <p className={styles.topics}>
                      <span className={styles.topicsLabel}>Topics:</span> {s.topics.join(', ')}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className={styles.empty}>No notes yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function Recent(): ReactNode {
  return (
    <div className={clsx('container', styles.wrap, styles.lower)}>
      <section className={styles.panel} aria-labelledby="current-notes">
        <div className={styles.bandHead}>
          <h2 id="current-notes" className={styles.h2}>
            Recently updated notes
          </h2>
          <Link to="/docs/intro" className={styles.textLink}>
            All notes
          </Link>
        </div>
        {recentNotes.length > 0 ? (
          <ul className={styles.list}>
            {recentNotes.map((n) => (
              <li key={n.to} className={styles.noteRow}>
                <Link to={n.to} className={styles.rowLink}>
                  {n.title}
                </Link>
                <span className={styles.meta}>{n.section}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>No notes yet.</p>
        )}
      </section>

      {/* Posts are dated, so they get a timeline whose rail and markers echo the pipeline. */}
      <section className={styles.panel} aria-labelledby="current-posts">
        <div className={styles.bandHead}>
          <h2 id="current-posts" className={styles.h2}>
            Recent posts
          </h2>
          <Link to="/blog" className={styles.textLink}>
            All posts
          </Link>
        </div>
        {recentPosts.length > 0 ? (
          <ol className={styles.timeline}>
            {recentPosts.map((p) => (
              <li key={p.to} className={styles.event}>
                <span className={styles.tick} aria-hidden="true" />
                <time dateTime={p.date} className={styles.date}>
                  {formatDate(p.date)}
                </time>
                <Link to={p.to} className={styles.rowLink}>
                  {p.title}
                </Link>
                {p.tags.length > 0 && <span className={styles.meta}>{p.tags.join(', ')}</span>}
              </li>
            ))}
          </ol>
        ) : (
          <p className={styles.empty}>No posts yet.</p>
        )}
      </section>
    </div>
  );
}

export default function Current(): ReactNode {
  return (
    <main className={styles.root}>
      <Hero />
      <Pipeline />
      <Recent />
    </main>
  );
}
