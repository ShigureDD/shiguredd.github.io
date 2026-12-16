import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stats, stack, formatDate} from '../../data';
import styles from './styles.module.css';

/** Lets us pass CSS custom properties through `style`. */
const vars = (v: Record<string, string | number>) => v as CSSProperties;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Parts are numbered by size: item 1 is the largest section and forms the base of the tower.
const parts = [...sections].sort((a, b) => b.docs - a.docs).map((s, i) => ({...s, no: i + 1}));
const maxDocs = parts.reduce((m, p) => Math.max(m, p.docs), 0);
// Drawn top-down: the smallest part sits on top, item 1 rests on the ground line.
const tower =
  maxDocs > 0
    ? [...parts].reverse().map((p, j) => ({
        ...p,
        ratio: (p.docs / maxDocs).toFixed(4), // block width is proportional to the note count
        rise: parts.length - 1 - j, // the base block is drawn first
      }))
    : [];

const recentNotes = notes.slice(0, 5);
const recentPosts = posts.slice(0, 4);
const latest = posts.length > 0 ? posts[0] : undefined;
const latestDate = latest ? formatDate(latest.date) : undefined;

function Arrow({className}: {className?: string}): ReactNode {
  return (
    <svg className={className} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="square" />
    </svg>
  );
}

/** Sheet frame: outer and inner line with centring marks (tablet and up). */
function Frame(): ReactNode {
  return (
    <div className={styles.frame} aria-hidden="true">
      {(['mTop', 'mBottom', 'mLeft', 'mRight'] as const).map((k) => (
        <span key={k} className={`${styles.mark} ${styles[k]}`} />
      ))}
    </div>
  );
}

function Head(): ReactNode {
  return (
    <header className={styles.head}>
      <p className={styles.eyebrow} style={vars({'--i': 0})}>
        {owner.handle}
      </p>
      <h1 className={styles.name} style={vars({'--i': 0})}>
        {owner.name}
      </h1>
      <p className={styles.role} style={vars({'--i': 1})}>
        {owner.role} in {owner.location}, {owner.years} years of experience
      </p>
      <p className={styles.summary} style={vars({'--i': 2})}>
        {owner.summary}
      </p>
      <div className={styles.ctaGroup} style={vars({'--i': 3})}>
        <div className={styles.ctas}>
          <Link to="/docs/intro" className={styles.primary}>
            <span className={styles.ctaText}>
              <span className={styles.ctaMain}>Read the notes</span>
              <span className={styles.ctaSub}>Start with the introduction</span>
            </span>
            <Arrow className={styles.arrow} />
          </Link>
          <Link to="/blog" className={styles.secondary}>
            <span className={styles.ctaText}>
              <span className={styles.ctaMain}>Read the blog</span>
              {latestDate ? <span className={styles.ctaSub}>Latest post {latestDate}</span> : null}
            </span>
          </Link>
        </div>
        <p className={styles.links}>
          <Link to="/about" className={styles.textLink}>
            About me
            <Arrow className={styles.linkArrow} />
          </Link>
          <Link href={owner.github} className={styles.textLink}>
            GitHub ({owner.handle})
            <Arrow className={styles.linkArrow} />
          </Link>
        </p>
      </div>
    </header>
  );
}

/**
 * Elevation: one block per section, its width is the note count. Each row is the single link
 * to its section; the parts list further down adds what each section covers.
 * Hidden entirely when there are no sections (nothing to draw).
 */
function Elevation(): ReactNode {
  if (tower.length === 0) return null;
  return (
    <section className={styles.drawing} aria-labelledby="bp-sections">
      <div className={styles.sectionHead}>
        <h2 id="bp-sections" className={styles.h2}>
          Notes by section <span className={styles.sub}>(elevation)</span>
        </h2>
      </div>
      <ol className={styles.tower}>
        {tower.map((t) => (
          <li key={t.key} style={vars({'--r': t.ratio, '--i': t.rise})}>
            <Link to={t.to} className={styles.row}>
              <span className={styles.callText}>
                <span className={styles.callLabel}>{t.label}</span>
                <span className={styles.callCount}>{plural(t.docs, 'note')}</span>
              </span>
              <span className={styles.block} aria-hidden="true" />
              <span className={styles.leader} aria-hidden="true" />
              <span className={styles.balloon} aria-hidden="true">
                {t.no}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <div className={styles.base} aria-hidden="true">
        <span className={styles.ground} />
        <span className={styles.scale}>{plural(maxDocs, 'note')}</span>
      </div>
      <p className={styles.caption}>
        Block width is the number of notes in each section, {totalDocs} in total. Item numbers match the parts list.
      </p>
    </section>
  );
}

function RecentNotes(): ReactNode {
  return (
    <section className={styles.notes} aria-labelledby="bp-notes">
      <div className={styles.sectionHead}>
        <h2 id="bp-notes" className={styles.h2}>
          Recent notes <span className={styles.sub}>(latest changes)</span>
        </h2>
        <Link to="/docs/intro" className={styles.more}>
          All notes
        </Link>
      </div>
      {recentNotes.length > 0 ? (
        <ul className={styles.rowList}>
          {recentNotes.map((note) => (
            <li key={note.to}>
              <Link to={note.to} className={styles.noteLink}>
                <span className={styles.noteTitle}>{note.title}</span>
                <span className={styles.noteSection}>{note.section}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.empty}>No notes yet.</p>
      )}
    </section>
  );
}

/* Explicit table roles keep the semantics when the rows are restyled as grids on phones. */
function PartsList(): ReactNode {
  if (parts.length === 0) return null;
  return (
    <section className={styles.panel} aria-labelledby="bp-parts">
      <div className={styles.sectionHead}>
        <h2 id="bp-parts" className={styles.h2}>
          What each section covers <span className={styles.sub}>(parts list)</span>
        </h2>
      </div>
      <table role="table" className={`${styles.table} ${styles.parts}`} aria-labelledby="bp-parts">
        <thead role="rowgroup" className={styles.thead}>
          <tr role="row">
            <th role="columnheader" scope="col">
              Item
            </th>
            <th role="columnheader" scope="col">
              Section
            </th>
            <th role="columnheader" scope="col">
              Covers
            </th>
            <th role="columnheader" scope="col">
              Topics
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {parts.map((p) => (
            <tr role="row" key={p.key}>
              <td role="cell" className={styles.item}>
                <span className={styles.balloon}>{p.no}</span>
              </td>
              <th role="rowheader" scope="row" className={styles.part}>
                {p.label}
              </th>
              <td role="cell" className={styles.blurb}>
                {p.blurb}
              </td>
              <td role="cell" className={styles.topics}>
                {p.topics.join(', ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Revision history as a list of post links: title first, then date and tags. */
function RecentPosts(): ReactNode {
  return (
    <section className={styles.panel} aria-labelledby="bp-revs">
      <div className={styles.sectionHead}>
        <h2 id="bp-revs" className={styles.h2}>
          Recent posts <span className={styles.sub}>(revision history)</span>
        </h2>
        {recentPosts.length > 0 ? (
          <Link to="/blog" className={styles.more}>
            All posts
          </Link>
        ) : null}
      </div>
      {recentPosts.length > 0 ? (
        <ol className={styles.rowList}>
          {recentPosts.map((post) => (
            <li key={post.to}>
              <Link to={post.to} className={styles.revLink}>
                <span className={styles.revTitle}>{post.title}</span>
                <span className={styles.revMeta}>
                  <time dateTime={post.date}>{formatDate(post.date)}</time>
                  {post.tags.length > 0 ? <span className={styles.tags}>{post.tags.join(', ')}</span> : null}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.empty}>No posts yet.</p>
      )}
    </section>
  );
}

/** Title block: results from the About page (each links to the note that explains it), the stack
 * and the latest post date. Each part is omitted when its data is empty; the block is omitted
 * when all of them are. */
function TitleBlock(): ReactNode {
  if (stats.length === 0 && stack.length === 0 && !latest) return null;
  return (
    <aside className={styles.titleBlock} aria-labelledby="bp-results">
      <div className={styles.tbHead}>
        <h2 id="bp-results" className={styles.h2}>
          {stats.length > 0 ? 'Results' : 'Title block'}
        </h2>
      </div>
      {stats.length > 0 ? (
        <ul className={styles.specs}>
          {stats.map((s) => (
            <li key={s.label} className={styles.spec}>
              <span className={styles.specValue}>
                {s.value}
                {s.unit ? <span className={styles.specUnit}> {s.unit}</span> : null}
              </span>
              <Link to={s.to} className={styles.specLink}>
                {s.label}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {stack.length > 0 ? (
        <div className={styles.tbStack}>
          <h3 className={styles.h3}>
            Stack <span className={styles.sub}>(parts in use)</span>
          </h3>
          <ul className={styles.stackList}>
            {stack.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {latest && latestDate ? (
        <p className={styles.tbFoot}>
          <span className={styles.tbKey}>Latest post</span>
          <time dateTime={latest.date}>{latestDate}</time>
        </p>
      ) : null}
    </aside>
  );
}

export default function Blueprint(): ReactNode {
  return (
    <main className={styles.root}>
      <div className={styles.page}>
        <Frame />
        <Head />
        <Elevation />
        <RecentNotes />
        <div className={styles.lists}>
          <PartsList />
          <RecentPosts />
        </div>
        <TitleBlock />
      </div>
    </main>
  );
}
