import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, formatDate} from '../../data';
import styles from './styles.module.css';

/** Lets us pass CSS custom properties through `style`. */
const vars = (v: Record<string, string | number>) => v as CSSProperties;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Item numbers follow the order in data.ts, so the drawing's balloons match the parts list.
const parts = sections.map((s, i) => ({...s, no: i + 1}));

// The elevation stacks the smallest section on top and the largest at the base.
const BLOCKS_WIDTH = 46; // % of the stage taken by the tower
const ELBOW = 84; // x where each leader line turns horizontal
function buildTower() {
  const sorted = [...parts].sort((a, b) => a.docs - b.docs);
  const n = sorted.length;
  let top = 0;
  return sorted.map((p, rank) => {
    const width = 40 + (60 * rank) / Math.max(n - 1, 1); // % of the tower column
    const mid = ((top + p.docs / 2) / totalDocs) * 1000;
    const callout = ((rank + 0.5) / n) * 1000;
    const edge = (BLOCKS_WIDTH * width) / 100;
    top += p.docs;
    return {
      ...p,
      width,
      rise: n - 1 - rank, // the base block rises first
      d: `M${edge.toFixed(2)} ${mid.toFixed(1)} L${ELBOW} ${callout.toFixed(1)} L100 ${callout.toFixed(1)}`,
    };
  });
}
const tower = buildTower();

const ZONE_NUMBERS = ['1', '2', '3', '4'];
const ZONE_LETTERS = ['A', 'B', 'C', 'D'];

export default function Blueprint(): ReactNode {
  const latest = posts[0];
  const latestDate = formatDate(latest.date);

  return (
    <main className={styles.root}>
      <div className={styles.page}>
        {/* Sheet frame: outer line, zone strip with coordinates, inner line and grid. */}
        <div className={styles.frame} aria-hidden="true">
          {(['top', 'bottom'] as const).map((edge) => (
            <span key={edge} className={`${styles.zones} ${styles[edge]}`}>
              {ZONE_NUMBERS.map((z) => (
                <span key={z}>{z}</span>
              ))}
            </span>
          ))}
          {(['left', 'right'] as const).map((edge) => (
            <span key={edge} className={`${styles.zones} ${styles[edge]}`}>
              {ZONE_LETTERS.map((z) => (
                <span key={z}>{z}</span>
              ))}
            </span>
          ))}
        </div>

        <header className={styles.head}>
          <h1 className={styles.name} style={vars({'--i': 0})}>
            {owner.name}
          </h1>
          <p className={styles.role} style={vars({'--i': 1})}>
            {owner.role}
          </p>
          <p className={styles.summary} style={vars({'--i': 2})}>
            {owner.summary}
          </p>
          <dl className={styles.spec} style={vars({'--i': 3})}>
            <div>
              <dt>Based in</dt>
              <dd>{owner.location}</dd>
            </div>
            <div>
              <dt>Experience</dt>
              <dd>{owner.years} years</dd>
            </div>
            <div>
              <dt>Writes as</dt>
              <dd>{owner.handle}</dd>
            </div>
          </dl>
          <div className={styles.stamps}>
            <Link to="/docs/intro" className={`${styles.stamp} ${styles.stampPrimary}`}>
              <span className={styles.stampMain}>Read the notes</span>
              <span className={styles.stampSub}>Start with the intro</span>
            </Link>
            <Link to="/blog" className={styles.stamp}>
              <span className={styles.stampMain}>Read the blog</span>
              <span className={styles.stampSub}>Latest post {latestDate}</span>
            </Link>
          </div>
        </header>

        <figure className={styles.drawing} style={vars({'--n': tower.length})}>
          <div className={styles.dim}>
            <svg viewBox="0 0 100 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              <path d="M50 0 V380 M50 620 V1000 M18 0 H100 M18 1000 H100 M40 14 L60 -14 M40 1014 L60 986" />
            </svg>
            <span className={styles.dimLabel}>{plural(totalDocs, 'note')}</span>
          </div>

          <div className={styles.stage} aria-hidden="true">
            <div className={styles.blocks}>
              {tower.map((t) => (
                <span
                  key={t.key}
                  className={styles.block}
                  style={vars({'--grow': t.docs, '--w': `${t.width}%`, '--i': t.rise})}
                />
              ))}
            </div>
            <svg className={styles.leaders} viewBox="0 0 100 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              {tower.map((t) => (
                <path key={t.key} className={styles.leader} d={t.d} style={vars({'--i': t.rise})} />
              ))}
            </svg>
          </div>

          <ul className={styles.callouts}>
            {tower.map((t) => (
              <li key={t.key} className={styles.callout} style={vars({'--i': t.rise})}>
                <span className={styles.balloon} aria-hidden="true">
                  {t.no}
                </span>
                <span className={styles.calloutText}>
                  <Link to={t.to} className={styles.calloutLink}>
                    {t.label}
                  </Link>
                  <span className={styles.count}>{plural(t.docs, 'note')}</span>
                </span>
              </li>
            ))}
          </ul>

          <span className={styles.ground} aria-hidden="true" />
          <figcaption className={styles.caption}>
            <span className={styles.viewTitle}>Elevation</span>
            Each block is one section of the notes. Its height is the number of notes in it, {totalDocs} in
            total.
          </figcaption>
        </figure>

        <section className={styles.notes} aria-labelledby="bp-notes">
          <h2 id="bp-notes" className={styles.h2}>
            Recently updated notes
          </h2>
          <ul className={styles.noteList}>
            {notes.slice(0, 5).map((note) => (
              <li key={note.to}>
                <Link to={note.to}>{note.title}</Link>
                <span className={styles.noteSection}>{note.section}</span>
              </li>
            ))}
          </ul>
        </section>

        <div className={styles.lists}>
          <section aria-labelledby="bp-parts">
            <h2 id="bp-parts" className={styles.h2}>
              Parts list
            </h2>
            <p className={styles.lede}>Every section of the notes and how many notes it holds.</p>
            <div className={styles.scroll} role="region" aria-labelledby="bp-parts" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Part</th>
                    <th scope="col" className={styles.num}>
                      Qty
                    </th>
                    <th scope="col">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {parts.map((p) => (
                    <tr key={p.key}>
                      <td>
                        <span className={styles.balloon}>{p.no}</span>
                      </td>
                      <th scope="row">
                        <Link to={p.to}>{p.label}</Link>
                      </th>
                      <td className={styles.num}>{p.docs}</td>
                      <td className={styles.blurb}>{p.blurb}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>
                      Total
                    </th>
                    <td className={styles.num}>{totalDocs}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          <section aria-labelledby="bp-revs">
            <h2 id="bp-revs" className={styles.h2}>
              Revision history
            </h2>
            <p className={styles.lede}>Blog posts, newest first.</p>
            <div className={styles.scroll} role="region" aria-labelledby="bp-revs" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {posts.map((post) => (
                    <tr key={post.to}>
                      <td className={styles.date}>
                        <time dateTime={post.date}>{formatDate(post.date)}</time>
                      </td>
                      <td>
                        <Link to={post.to}>{post.title}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside className={styles.titleBlock} aria-label="Title block">
          <dl className={styles.tbGrid}>
            <div className={`${styles.cell} ${styles.cellWide}`}>
              <dt>Project</dt>
              <dd className={styles.project}>{`${owner.handle}'s Blog`}</dd>
            </div>
            <div className={styles.cell}>
              <dt>Drawn by</dt>
              <dd>{owner.handle}</dd>
            </div>
            <div className={styles.cell}>
              <dt>Sheet</dt>
              <dd>1 of 1</dd>
            </div>
            <div className={styles.cell}>
              <dt>Rev</dt>
              <dd>
                <Link to={latest.to} aria-label={`${latestDate}, latest post: ${latest.title}`}>
                  <time dateTime={latest.date}>{latestDate}</time>
                </Link>
              </dd>
            </div>
            <div className={styles.cell}>
              <dt>Scale</dt>
              <dd>1:1</dd>
            </div>
            <div className={styles.cell}>
              <dt>About</dt>
              <dd>
                <Link to="/about">About {owner.name}</Link>
              </dd>
            </div>
            <div className={styles.cell}>
              <dt>Code</dt>
              <dd>
                <Link href={owner.github}>GitHub</Link>
              </dd>
            </div>
          </dl>
        </aside>
      </div>
    </main>
  );
}
