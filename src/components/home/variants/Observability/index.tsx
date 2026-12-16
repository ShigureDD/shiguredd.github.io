import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import {owner, sections, totalDocs, posts, notes, stats, stack, formatDate} from '../../data';
import styles from './styles.module.css';

/** Inline custom properties (stagger index, bar width, tick count). */
const vars = (o: Record<string, number | string>): CSSProperties => o as CSSProperties;

/* Section bars: largest first, axis rounded up to the next 5. Guarded for an empty list. */
const bySize = [...sections].sort((a, b) => b.docs - a.docs);
const maxDocs = sections.length > 0 ? Math.max(...sections.map((s) => s.docs)) : 0;
const axisMax = Math.max(5, Math.ceil(maxDocs / 5) * 5);
const ticks = Array.from({length: axisMax / 5 + 1}, (_, i) => i * 5);

const toNumber = (v: string): number => Number(v.replace(/,/g, ''));

/** Before/after pair when a stat label states its baseline ("... (from 700)"). Only uses data.ts text. */
function baseline(value: string, label: string): {from: string; ratio: number} | null {
  const m = label.match(/\(from ([\d,.]+)\)/);
  if (!m) return null;
  const before = toNumber(m[1]);
  const after = toNumber(value);
  if (!Number.isFinite(before) || !Number.isFinite(after) || after <= 0 || before >= after) return null;
  return {from: m[1], ratio: before / after};
}

/** Last path segment of the note a stat links to, shown as its source. */
const sourceOf = (to: string): string => to.split('/').filter(Boolean).pop() ?? to;

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

const recentPosts = posts.slice(0, 4);
const recentNotes = notes.slice(0, 6);

export default function Observability(): ReactNode {
  const {siteConfig} = useDocusaurusContext();
  const host = siteConfig.url.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();

  return (
    <main className={styles.root}>
      <div className={styles.wrap}>
        <header className={`${styles.header} ${styles.enter}`} style={vars({'--i': 0})}>
          <div className={styles.identity}>
            <p className={styles.host}>
              <span className={styles.dot} aria-hidden="true" />
              {host}
            </p>
            <h1 className={styles.name}>{owner.name}</h1>
            <p className={styles.role}>
              {owner.role}, {owner.location}
            </p>
            <p className={styles.summary}>{owner.summary}</p>
          </div>
          <div className={styles.ctas}>
            <div className={styles.ctaMain}>
              <Link className={styles.primary} to="/docs/intro">
                Read the notes
              </Link>
              <Link className={styles.secondary} to="/blog">
                Read the blog
              </Link>
            </div>
            <ul className={styles.ctaLinks}>
              <li>
                <Link className={styles.textLink} to="/about">
                  About me
                </Link>
              </li>
              <li>
                <Link className={styles.textLink} to={owner.github}>
                  GitHub ({owner.handle})
                </Link>
              </li>
            </ul>
          </div>
        </header>

        <div className={styles.board}>
          <div className={`${styles.row} ${styles.hero}`}>
            <section className={`${styles.panel} ${styles.heroPanel}`} aria-labelledby="obs-sections">
              <div className={styles.enter} style={vars({'--i': 1})}>
                <div className={styles.panelHead}>
                  <div>
                    <h2 id="obs-sections" className={styles.panelTitle}>
                      Notes by section
                    </h2>
                    <p className={styles.query} aria-hidden="true">
                      docs | count by section | sort desc
                    </p>
                  </div>
                  {sections.length > 0 && (
                    <span className={styles.panelMeta}>
                      <span className={styles.mono}>{totalDocs}</span> {plural(totalDocs, 'note', 'notes')} in{' '}
                      <span className={styles.mono}>{sections.length}</span>{' '}
                      {plural(sections.length, 'section', 'sections')}
                    </span>
                  )}
                </div>
                {sections.length > 0 ? (
                  <>
                    <ol className={styles.chart} style={vars({'--ticks': ticks.length - 1})}>
                      {bySize.map((s, i) => (
                        <li
                          key={s.key}
                          className={styles.chartRow}
                          style={vars({'--i': i, '--w': s.docs / axisMax})}>
                          <Link to={s.to} className={styles.barLink} aria-describedby={`obs-blurb-${s.key}`}>
                            <span className={styles.barLabel}>{s.label}</span>
                            <span className={styles.track} aria-hidden="true">
                              <span className={styles.bar} />
                            </span>
                            <span className={styles.count}>
                              {s.docs}
                              <span className={styles.srOnly}> {plural(s.docs, 'note', 'notes')}</span>
                            </span>
                          </Link>
                          <div className={styles.detail}>
                            <p id={`obs-blurb-${s.key}`} className={styles.blurb}>
                              {s.blurb}
                            </p>
                            {s.topics.length > 0 && (
                              <p className={styles.topics}>
                                <span className={styles.srOnly}>Topics: </span>
                                {s.topics.join(' · ')}
                              </p>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                    <div className={styles.axis} aria-hidden="true">
                      <span />
                      <span className={styles.ticks}>
                        {ticks.map((t) => (
                          <span key={t}>{t}</span>
                        ))}
                      </span>
                      <span />
                    </div>
                  </>
                ) : (
                  <p className={styles.empty}>No notes yet.</p>
                )}
              </div>
            </section>

            <section className={styles.panel} aria-labelledby="obs-notes">
              <div className={styles.enter} style={vars({'--i': 2})}>
                <div className={styles.panelHead}>
                  <div>
                    <h2 id="obs-notes" className={styles.panelTitle}>
                      Recently updated notes
                    </h2>
                    {recentNotes.length > 0 && (
                      <p className={styles.query} aria-hidden="true">
                        notes | sort updated desc | head {recentNotes.length}
                      </p>
                    )}
                  </div>
                  {recentNotes.length > 0 && (
                    <Link to="/docs/intro" className={styles.headLink}>
                      All notes
                    </Link>
                  )}
                </div>
                {recentNotes.length > 0 ? (
                  <>
                    <ul className={styles.events}>
                      {recentNotes.map((n) => (
                        <li key={n.to} className={styles.event}>
                          <span className={styles.eventMeta}>{n.section}</span>
                          <Link to={n.to} className={styles.eventLink}>
                            {n.title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                    <p className={styles.footnote}>Listed newest first; notes carry no published dates.</p>
                  </>
                ) : (
                  <p className={styles.empty}>No recently updated notes.</p>
                )}
              </div>
            </section>
          </div>

          {stats.length > 0 && (
            <section className={styles.panel} aria-labelledby="obs-results">
              <div className={styles.enter} style={vars({'--i': 3})}>
                <div className={styles.panelHead}>
                  <div>
                    <h2 id="obs-results" className={styles.panelTitle}>
                      Results from the notes
                    </h2>
                    <p className={styles.query} aria-hidden="true">
                      results | source=notes
                    </p>
                  </div>
                </div>
                <div className={styles.stats}>
                  {stats.map((s, i) => {
                    const base = i === 0 ? baseline(s.value, s.label) : null;
                    return (
                      <Link
                        key={s.label}
                        to={s.to}
                        className={`${styles.stat} ${i === 0 ? styles.statWide : ''}`}>
                        <span className={styles.value}>
                          <span className={styles.num}>{s.value}</span>
                          {s.unit && <span className={styles.unit}>{s.unit}</span>}
                        </span>
                        <span className={styles.statLabel}>{s.label}</span>
                        <span className={styles.statFoot}>
                          {base && (
                            <span className={styles.compare} aria-hidden="true">
                              <span className={styles.cmpRow}>
                                <span className={styles.cmpKey}>before</span>
                                <span className={styles.cmpTrack}>
                                  <span
                                    className={`${styles.cmpBar} ${styles.cmpBefore}`}
                                    style={vars({'--w': base.ratio})}
                                  />
                                </span>
                                <span className={styles.cmpVal}>{base.from}</span>
                              </span>
                              <span className={styles.cmpRow}>
                                <span className={styles.cmpKey}>after</span>
                                <span className={styles.cmpTrack}>
                                  <span className={styles.cmpBar} style={vars({'--w': 1})} />
                                </span>
                                <span className={styles.cmpVal}>{s.value}</span>
                              </span>
                            </span>
                          )}
                          <span className={styles.source}>source: {sourceOf(s.to)}</span>
                        </span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          <div className={`${styles.row} ${stack.length > 0 ? styles.lower : ''}`}>
            <section className={styles.panel} aria-labelledby="obs-posts">
              <div className={styles.enter} style={vars({'--i': 4})}>
                <div className={styles.panelHead}>
                  <div>
                    <h2 id="obs-posts" className={styles.panelTitle}>
                      Recent posts
                    </h2>
                    {recentPosts.length > 0 && (
                      <p className={styles.query} aria-hidden="true">
                        posts | sort date desc | head {recentPosts.length}
                      </p>
                    )}
                  </div>
                  {posts.length > 0 && (
                    <Link to="/blog" className={styles.headLink}>
                      All {posts.length} {plural(posts.length, 'post', 'posts')}
                    </Link>
                  )}
                </div>
                {recentPosts.length > 0 ? (
                  <ol className={styles.events}>
                    {recentPosts.map((p) => (
                      <li key={p.to} className={`${styles.event} ${styles.eventDated}`}>
                        <time className={styles.eventMeta} dateTime={p.date}>
                          {formatDate(p.date)}
                        </time>
                        <Link to={p.to} className={styles.eventLink}>
                          {p.title}
                        </Link>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className={styles.empty}>No posts yet.</p>
                )}
              </div>
            </section>

            {stack.length > 0 && (
              <section className={styles.panel} aria-labelledby="obs-stack">
                <div className={styles.enter} style={vars({'--i': 5})}>
                  <div className={styles.panelHead}>
                    <div>
                      <h2 id="obs-stack" className={styles.panelTitle}>
                        Stack
                      </h2>
                      <p className={styles.query} aria-hidden="true">
                        stack | count = {stack.length}
                      </p>
                    </div>
                  </div>
                  <ul className={styles.stackList}>
                    {stack.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
