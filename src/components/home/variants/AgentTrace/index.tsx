import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stats, stack, formatDate} from '../../data';
import type {Note} from '../../data';
import styles from './styles.module.css';

type Step = {
  verb: string;
  arg: string;
  note: Note;
  detail: string;
};

function noteBySlug(slug: string): Note | undefined {
  return notes.find((n) => n.to.endsWith(`/${slug}`));
}

// The detail line under a step: the About-page results that note explains, else its section.
function detailFor(note: Note): string {
  const results = stats.filter((s) => s.to === note.to);
  if (results.length === 0) {
    return `${note.section} note`;
  }
  return results.map((s) => [s.value, s.unit, s.label].filter(Boolean).join(' ')).join('; ');
}

// A reading path: one real note per step, in the order they build on each other.
// Steps whose note is missing from data.ts are dropped rather than guessed.
const plan: Array<[verb: string, arg: string, slug: string]> = [
  ['read', 'spec', 'spec-driven-development'],
  ['call', 'mcp', 'model-context-protocol'],
  ['load', 'skills', 'agent-skills'],
  ['apply', 'terraform', 'terraform-agent-skills'],
  ['test', 'k6 on ecs', 'k6-load-testing-on-ecs'],
  ['migrate', 'mongodb', 'mongodb-to-documentdb-migration'],
];

const steps: Step[] = plan.flatMap(([verb, arg, slug]) => {
  const note = noteBySlug(slug);
  return note ? [{verb, arg, note, detail: detailFor(note)}] : [];
});

const pathNotes = new Set(steps.map((s) => s.note.to));
// Recently updated notes not already on the path, grouped under their section below.
const moreNotes = notes.filter((n) => !pathNotes.has(n.to));
const recentPosts = posts.slice(0, 4);
const tracedSections = Array.from(new Set(steps.map((s) => s.note.section)));
const maxDocs = sections.length > 0 ? Math.max(...sections.map((s) => s.docs)) : 0;
const runId = `run ${owner.handle.toLowerCase()}/notes`;

function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function barWidth(docs: number): string {
  return maxDocs > 0 ? `${(docs / maxDocs) * 100}%` : '0%';
}

function RunPanel(): ReactNode {
  if (steps.length === 0) return null;
  return (
    <section className={styles.run} aria-labelledby="agent-run-title" style={{'--n': steps.length} as CSSProperties}>
      <header className={styles.runHead}>
        <p className={styles.runId} aria-hidden="true">
          {runId}
        </p>
        <h2 id="agent-run-title" className={styles.runTitle}>
          A path through the notes
        </h2>
      </header>
      <ol className={styles.steps}>
        {steps.map((s, i) => {
          const detailId = `agent-step-${i}-detail`;
          return (
            <li key={s.note.to} className={styles.step} style={{'--i': i} as CSSProperties}>
              <span className={styles.mark} aria-hidden="true">
                {i + 1}
              </span>
              <span className={styles.cmd}>
                <span className={styles.verb}>{s.verb}</span> <span className={styles.arg}>{s.arg}</span>
              </span>
              <div className={styles.stepBody}>
                <Link to={s.note.to} className={styles.stepLink} aria-describedby={detailId}>
                  {s.note.title}
                </Link>
                <p id={detailId} className={styles.stepSub}>
                  {s.detail}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      <p className={styles.runEnd}>
        <span className={styles.dot} aria-hidden="true" />
        {plural(steps.length, 'note', 'notes')} across {listJoin(tracedSections)}
      </p>
    </section>
  );
}

function Intro(): ReactNode {
  return (
    <div className={styles.intro}>
      <h1 className={styles.name}>{owner.name}</h1>
      <p className={styles.role}>
        {owner.role} in {owner.location} with {owner.years} years of experience
      </p>
      <p className={styles.summary}>{owner.summary}</p>
      <div className={styles.ctas}>
        <div className={styles.buttons}>
          <Link to="/docs/intro" className={styles.primary}>
            Read the notes
          </Link>
          <Link to="/blog" className={styles.secondary}>
            Read the blog
          </Link>
        </div>
        <div className={styles.links}>
          <Link to="/about" className={styles.textLink}>
            About me
          </Link>
          <Link href={owner.github} className={styles.textLink}>
            GitHub ({owner.handle})
          </Link>
        </div>
      </div>
    </div>
  );
}

function SectionList(): ReactNode {
  if (sections.length === 0) return null;
  return (
    <section className={styles.block} aria-labelledby="notes-by-section">
      <div className={styles.blockHead}>
        <h2 id="notes-by-section" className={styles.h2}>
          Notes by section
        </h2>
        <Link to="/docs/intro" className={styles.textLink}>
          All notes
        </Link>
      </div>
      <p className={styles.headNote}>
        {plural(totalDocs, 'doc', 'docs')} in {plural(sections.length, 'section', 'sections')}, bar length is doc count
      </p>
      <ul className={styles.spans}>
        {sections.map((s) => {
          const blurbId = `agent-section-${s.key}-blurb`;
          const newId = `agent-section-${s.key}-new`;
          const recent = moreNotes.filter((n) => n.section === s.label);
          return (
            <li key={s.key} className={styles.span}>
              <h3 className={styles.sectionName}>
                <Link to={s.to} className={styles.sectionLink} aria-describedby={blurbId}>
                  <span className={styles.sectionLabel}>{s.label}</span>
                  <span className={styles.bar} aria-hidden="true">
                    <span className={styles.barFill} style={{'--w': barWidth(s.docs)} as CSSProperties} />
                  </span>
                  <span className={styles.count}>{plural(s.docs, 'doc', 'docs')}</span>
                </Link>
              </h3>
              <p id={blurbId} className={styles.blurb}>
                {s.blurb}
              </p>
              {s.topics.length > 0 && <p className={styles.topics}>{s.topics.join(' / ')}</p>}
              {recent.length > 0 && (
                <div className={styles.sectionNotes}>
                  <span id={newId} className={styles.sectionNotesLabel}>
                    recently updated
                  </span>
                  <ul className={styles.noteList} aria-labelledby={newId}>
                    {recent.map((n) => (
                      <li key={n.to}>
                        <Link to={n.to} className={styles.noteLink}>
                          {n.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RecentPosts(): ReactNode {
  return (
    <section className={styles.panel} aria-labelledby="recent-posts">
      <div className={styles.blockHead}>
        <h2 id="recent-posts" className={styles.h2}>
          Recent posts
        </h2>
        {recentPosts.length > 0 && (
          <Link to="/blog" className={styles.textLink}>
            All posts
          </Link>
        )}
      </div>
      {recentPosts.length > 0 ? (
        <ol className={styles.list}>
          {recentPosts.map((p) => (
            <li key={p.to}>
              <Link to={p.to} className={styles.postLink}>
                <time dateTime={p.date} className={styles.date}>
                  {formatDate(p.date)}
                </time>
                <span className={styles.postTitle}>{p.title}</span>
                {p.tags.length > 0 && <span className={styles.tags}>{p.tags.join(', ')}</span>}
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

function Stack(): ReactNode {
  if (stack.length === 0) return null;
  return (
    <section className={`${styles.panel} ${styles.stackBlock}`} aria-labelledby="agent-stack">
      <div className={styles.blockHead}>
        <h2 id="agent-stack" className={styles.h2}>
          Stack
        </h2>
      </div>
      <ul className={styles.chips}>
        {stack.map((t) => (
          <li key={t} className={styles.chip}>
            {t}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function AgentTrace(): ReactNode {
  return (
    <main className={styles.root}>
      <div className={styles.wrap}>
        <div className={styles.hero}>
          <Intro />
          <RunPanel />
        </div>
        <SectionList />
        <div className={styles.lower}>
          <RecentPosts />
          <Stack />
        </div>
      </div>
    </main>
  );
}
