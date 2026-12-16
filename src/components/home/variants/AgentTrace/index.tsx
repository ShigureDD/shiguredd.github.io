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

function noteBySlug(slug: string): Note {
  return notes.find((n) => n.to.endsWith(`/${slug}`)) ?? notes[0];
}

// The detail line under a step: the About-page results that note explains, else its section.
function detailFor(note: Note): string {
  const results = stats.filter((s) => s.to === note.to);
  if (results.length === 0) {
    return `${note.section} note`;
  }
  return results.map((s) => [s.value, s.unit, s.label].filter(Boolean).join(' ')).join('; ');
}

function step(verb: string, arg: string, slug: string): Step {
  const note = noteBySlug(slug);
  return {verb, arg, note, detail: detailFor(note)};
}

// A reading path: one real note per step, in the order they build on each other.
const steps: Step[] = [
  step('read', 'spec', 'spec-driven-development'),
  step('call', 'mcp', 'model-context-protocol'),
  step('load', 'skills', 'agent-skills'),
  step('apply', 'terraform', 'terraform-agent-skills'),
  step('test', 'k6 on ecs', 'k6-load-testing-on-ecs'),
  step('migrate', 'mongodb', 'mongodb-to-documentdb-migration'),
];

const pathNotes = new Set(steps.map((s) => s.note.to));
const moreNotes = notes.filter((n) => !pathNotes.has(n.to));
const recentPosts = posts.slice(0, 4);
const tracedSections = Array.from(new Set(steps.map((s) => s.note.section)));
const maxDocs = Math.max(...sections.map((s) => s.docs));
const runId = `run ${owner.handle.toLowerCase()}/notes`;

function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function docCount(n: number): string {
  return `${n} ${n === 1 ? 'doc' : 'docs'}`;
}

function RunPanel(): ReactNode {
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
        {steps.length} notes across {listJoin(tracedSections)}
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
  return (
    <section className={styles.block} aria-labelledby="notes-by-section">
      <div className={styles.blockHead}>
        <h2 id="notes-by-section" className={styles.h2}>
          Notes by section
        </h2>
        <p className={styles.headNote}>
          {totalDocs} docs in {sections.length} sections, bar length is doc count
        </p>
      </div>
      <ul className={styles.spans}>
        {sections.map((s) => {
          const blurbId = `agent-section-${s.key}-blurb`;
          return (
            <li key={s.key} className={styles.span}>
              <h3 className={styles.sectionName}>
                <Link to={s.to} className={styles.sectionLink} aria-describedby={blurbId}>
                  <span className={styles.sectionLabel}>{s.label}</span>
                  <span className={styles.bar} aria-hidden="true">
                    <span className={styles.barFill} style={{'--w': `${(s.docs / maxDocs) * 100}%`} as CSSProperties} />
                  </span>
                  <span className={styles.count}>{docCount(s.docs)}</span>
                </Link>
              </h3>
              <p id={blurbId} className={styles.blurb}>
                {s.blurb}
              </p>
              <p className={styles.topics}>{s.topics.join(' / ')}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Recent(): ReactNode {
  return (
    <div className={styles.lower}>
      <section aria-labelledby="more-notes">
        <div className={styles.blockHead}>
          <h2 id="more-notes" className={styles.h2}>
            More recent notes
          </h2>
          <Link to="/docs/intro" className={styles.textLink}>
            All notes
          </Link>
        </div>
        <ul className={styles.list}>
          {moreNotes.map((n) => (
            <li key={n.to}>
              <Link to={n.to} className={styles.noteLink}>
                <span className={styles.noteTitle}>{n.title}</span>
                <span className={styles.noteSection}>{n.section}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="recent-posts">
        <div className={styles.blockHead}>
          <h2 id="recent-posts" className={styles.h2}>
            Recent posts
          </h2>
          <Link to="/blog" className={styles.textLink}>
            All posts
          </Link>
        </div>
        <ol className={styles.list}>
          {recentPosts.map((p) => (
            <li key={p.to}>
              <Link to={p.to} className={styles.postLink}>
                <time dateTime={p.date} className={styles.date}>
                  {formatDate(p.date)}
                </time>
                <span className={styles.postTitle}>{p.title}</span>
                <span className={styles.tags}>{p.tags.join(', ')}</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Stack(): ReactNode {
  return (
    <section className={styles.stackBlock} aria-labelledby="agent-stack">
      <h2 id="agent-stack" className={styles.h2}>
        Stack
      </h2>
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
        <Recent />
        <Stack />
      </div>
    </main>
  );
}
