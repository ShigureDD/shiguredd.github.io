import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stats, stack, formatDate} from '../../data';
import styles from './styles.module.css';

/** Inline custom properties (stagger index, bar width, tick count). */
const vars = (o: Record<string, number | string>): CSSProperties => o as CSSProperties;

/* Decorative sparkline shapes, one per stat. Values 0..1, fixed so SSR and client match. */
const SERIES: number[][] = [
  [0.2, 0.22, 0.21, 0.26, 0.3, 0.28, 0.36, 0.42, 0.48, 0.46, 0.58, 0.66, 0.72, 0.8, 0.86, 0.9],
  [0.82, 0.74, 0.79, 0.62, 0.55, 0.58, 0.46, 0.4, 0.43, 0.36, 0.34, 0.38, 0.33, 0.32, 0.35, 0.33],
  [0.04, 0.1, 0.17, 0.25, 0.31, 0.4, 0.47, 0.55, 0.62, 0.68, 0.75, 0.81, 0.86, 0.91, 0.95, 0.97],
  [0.08, 0.08, 0.2, 0.2, 0.32, 0.32, 0.45, 0.5, 0.5, 0.62, 0.7, 0.7, 0.8, 0.88, 0.94, 0.96],
];

function Sparkline({values}: {values: number[]}): ReactNode {
  const w = 120;
  const h = 32;
  const step = w / (values.length - 1);
  const pts = values.map((y, i) => `${(i * step).toFixed(1)},${(h - 2 - y * (h - 4)).toFixed(1)}`);
  const line = `M${pts.join(' L')}`;
  return (
    <span className={styles.spark} aria-hidden="true">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" focusable="false">
        <path className={styles.sparkArea} d={`${line} L${w},${h} L0,${h} Z`} />
        <path className={styles.sparkLine} d={line} vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}

type LogEvent =
  | {kind: 'post'; title: string; to: string; date: string}
  | {kind: 'note'; title: string; to: string; section: string};

// Posts and notes interleaved, newest first in each stream.
const events: LogEvent[] = posts.slice(0, 4).flatMap((p, i): LogEvent[] => {
  const n = notes[i];
  const post: LogEvent = {kind: 'post', title: p.title, to: p.to, date: p.date};
  return n ? [post, {kind: 'note', title: n.title, to: n.to, section: n.section}] : [post];
});

const bySize = [...sections].sort((a, b) => b.docs - a.docs);
const axisMax = Math.max(5, Math.ceil(Math.max(...sections.map((s) => s.docs)) / 5) * 5);
const ticks = Array.from({length: axisMax / 5 + 1}, (_, i) => i * 5);

const routes = [
  {label: 'Read the notes', to: '/docs/intro', path: '/docs/intro'},
  {label: 'Read the blog', to: '/blog', path: '/blog'},
  {label: 'About', to: '/about', path: '/about'},
  {label: 'GitHub profile', to: owner.github, path: owner.github.replace(/^https?:\/\//, '')},
];

export default function Observability(): ReactNode {
  const latest = posts[0];
  return (
    <main className={styles.root}>
      <div className={styles.service}>
        <div className={`${styles.wrap} ${styles.serviceInner} ${styles.enter}`} style={vars({'--i': 0})}>
          <p className={styles.serviceName}>
            <span className={styles.host}>shiguredd.github.io</span>
          </p>
          <dl className={styles.counters}>
            <div>
              <dt>Notes</dt>
              <dd>{totalDocs}</dd>
            </div>
            <div>
              <dt>Posts</dt>
              <dd>{posts.length}</dd>
            </div>
            {latest && (
              <div>
                <dt>Last post</dt>
                <dd>
                  <time dateTime={latest.date}>{formatDate(latest.date)}</time>
                </dd>
              </div>
            )}
          </dl>
        </div>
      </div>

      <div className={styles.wrap}>
        <header className={`${styles.header} ${styles.enter}`} style={vars({'--i': 1})}>
          <div>
            <h1 className={styles.name}>{owner.name}</h1>
            <p className={styles.role}>
              {owner.role}, {owner.location}
            </p>
            <p className={styles.summary}>{owner.summary}</p>
          </div>
          <div className={styles.ctas}>
            <Link className={styles.primary} to="/docs/intro">
              Read the notes
            </Link>
            <Link className={styles.secondary} to="/blog">
              Read the blog
            </Link>
          </div>
        </header>

        <div className={styles.board}>
          <section className={`${styles.row} ${styles.stats}`} aria-labelledby="obs-results">
            <h2 id="obs-results" className={styles.srOnly}>
              Results written up in the notes
            </h2>
            {stats.map((s, i) => (
              <Link
                key={s.label}
                to={s.to}
                className={`${styles.panel} ${styles.stat} ${i === 0 ? styles.statWide : ''}`}>
                <span className={`${styles.statInner} ${styles.enter}`} style={vars({'--i': 2 + i})}>
                  <span className={styles.value}>
                    <span className={styles.num}>{s.value}</span>
                    {s.unit && <span className={styles.unit}>{s.unit}</span>}
                  </span>
                  <span className={styles.statLabel}>{s.label}</span>
                  <Sparkline values={SERIES[i % SERIES.length]} />
                </span>
              </Link>
            ))}
          </section>

          <div className={`${styles.row} ${styles.split}`}>
            <section className={styles.panel} aria-labelledby="obs-sections">
              <div className={styles.enter} style={vars({'--i': 6})}>
                <div className={styles.panelHead}>
                  <h2 id="obs-sections" className={styles.panelTitle}>
                    Notes per section
                  </h2>
                  <span className={styles.panelMeta}>
                    <span className={styles.mono}>{totalDocs}</span> notes in{' '}
                    <span className={styles.mono}>{sections.length}</span> sections
                  </span>
                </div>
                <ol className={styles.chart} style={vars({'--ticks': ticks.length - 1})}>
                  {bySize.map((s, i) => (
                    <li key={s.key} style={vars({'--i': i, '--w': s.docs / axisMax})}>
                      <Link to={s.to} className={styles.barLink} aria-label={`${s.label}: ${s.docs} notes`}>
                        <span className={styles.barLabel}>{s.label}</span>
                        <span className={styles.track} aria-hidden="true">
                          <span className={styles.bar} />
                        </span>
                        <span className={styles.count}>{s.docs}</span>
                        <span className={styles.blurb}>{s.blurb}</span>
                      </Link>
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
              </div>
            </section>

            <section className={styles.panel} aria-labelledby="obs-events">
              <div className={styles.enter} style={vars({'--i': 7})}>
                <div className={styles.panelHead}>
                  <h2 id="obs-events" className={styles.panelTitle}>
                    Recent events
                  </h2>
                  <Link to="/blog" className={styles.headLink}>
                    All posts
                  </Link>
                </div>
                <ol className={styles.events}>
                  {events.map((e) => (
                    <li key={e.to} className={styles.event}>
                      <span className={`${styles.level} ${e.kind === 'post' ? styles.levelPost : ''}`}>
                        {e.kind}
                      </span>
                      <span className={styles.eventMeta}>
                        {e.kind === 'post' ? <time dateTime={e.date}>{formatDate(e.date)}</time> : e.section}
                      </span>
                      <Link to={e.to} className={styles.eventLink}>
                        {e.title}
                      </Link>
                    </li>
                  ))}
                </ol>
              </div>
            </section>
          </div>

          <div className={`${styles.row} ${styles.bottom}`}>
            <section className={styles.panel} aria-labelledby="obs-stack">
              <div className={styles.enter} style={vars({'--i': 8})}>
                <div className={styles.panelHead}>
                  <h2 id="obs-stack" className={styles.panelTitle}>
                    Stack
                  </h2>
                  <span className={styles.panelMeta}>
                    <span className={styles.mono}>{stack.length}</span> tools in use
                  </span>
                </div>
                <ul className={styles.stackList}>
                  {stack.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </div>
            </section>

            <nav className={styles.panel} aria-labelledby="obs-start">
              <div className={styles.enter} style={vars({'--i': 9})}>
                <div className={styles.panelHead}>
                  <h2 id="obs-start" className={styles.panelTitle}>
                    Start here
                  </h2>
                </div>
                <ul className={styles.routes}>
                  {routes.map((r) => (
                    <li key={r.path}>
                      <Link to={r.to} className={styles.routeLink}>
                        <span className={styles.routeLabel}>{r.label}</span>
                        <span className={styles.routePath}>{r.path}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            </nav>
          </div>
        </div>
      </div>
    </main>
  );
}
