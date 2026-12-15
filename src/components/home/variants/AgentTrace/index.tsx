import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import {owner, sections, totalDocs, posts, notes, stats, stack, formatDate} from '../../data';
import styles from './styles.module.css';

type Step = {
  cmd: string;
  arg: string;
  title: string;
  to: string;
  sub?: string;
};

function noteBySlug(slug: string) {
  return notes.find((n) => n.to.endsWith(`/${slug}`)) ?? notes[0];
}

const spec = noteBySlug('spec-driven-development');
const mcp = noteBySlug('model-context-protocol');
const skills = noteBySlug('agent-skills');
const iac = sections.find((s) => s.key === 'iac') ?? sections[0];
const tests = stats.find((s) => s.unit === 'tests') ?? stats[0];
const latest = posts[0];

// Each step of the "run" is a real link: the note that explains that part of the workflow.
const steps: Step[] = [
  {cmd: 'read', arg: 'spec', title: spec.title, to: spec.to, sub: `${spec.section} note`},
  {cmd: 'plan', arg: 'from intro', title: 'Docs introduction', to: '/docs/intro', sub: 'Where the notes start'},
  {cmd: 'call', arg: 'tool via mcp', title: mcp.title, to: mcp.to, sub: `${mcp.section} note`},
  {cmd: 'load', arg: 'skill', title: skills.title, to: skills.to, sub: `${skills.section} note`},
  {cmd: 'apply', arg: 'terraform', title: `${iac.label} notes, ${iac.docs} docs`, to: iac.to, sub: iac.blurb},
  {cmd: 'run', arg: 'tests', title: [tests.value, tests.unit, 'passed'].filter(Boolean).join(' '), to: tests.to, sub: tests.label},
  {cmd: 'ship', arg: 'to blog', title: 'The blog', to: '/blog', sub: `${posts.length} posts, latest on ${formatDate(latest.date)}`},
];

const runId = `run ${owner.handle.toLowerCase()}/notes`;

function docCount(n: number): string {
  return `${n} ${n === 1 ? 'doc' : 'docs'}`;
}

function Check(): ReactNode {
  return (
    <svg className={styles.mark} viewBox="0 0 22 22" width="22" height="22" aria-hidden="true" focusable="false">
      <circle cx="11" cy="11" r="9.5" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 11.4l2.7 2.7L15.2 8.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function RunPanel(): ReactNode {
  return (
    <section className={styles.run} aria-labelledby="agent-run-id" style={{'--n': steps.length} as CSSProperties}>
      <header className={styles.runHead}>
        <h2 id="agent-run-id" className={styles.runId}>
          {runId}
        </h2>
        <span className={styles.runMeta}>{totalDocs} docs indexed</span>
      </header>
      <ol className={styles.steps}>
        {steps.map((step, i) => (
          <li key={step.cmd} className={styles.step} style={{'--i': i} as CSSProperties}>
            <Check />
            <Link to={step.to} className={styles.stepLink}>
              <span className={styles.cmd}>
                <span className={styles.verb}>{step.cmd}</span> {step.arg}
              </span>
              <span className={styles.stepTitle}>{step.title}</span>
              {step.sub && <span className={styles.stepSub}>{step.sub}</span>}
            </Link>
          </li>
        ))}
      </ol>
      <p className={styles.runEnd}>
        <span className={styles.dot} aria-hidden="true" />
        exit 0, {steps.length} of {steps.length} steps done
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
      <p className={styles.facts}>
        {totalDocs} notes across {sections.length} sections, plus {posts.length} blog posts.
      </p>
      <div className={styles.ctas}>
        <Link to="/docs/intro" className={styles.primary}>
          Read the notes
        </Link>
        <Link to="/blog" className={styles.secondary}>
          Read the blog
        </Link>
      </div>
      <p className={styles.links}>
        <Link to="/about" className={styles.textLink}>
          About me
        </Link>
        <Link href={owner.github} className={styles.textLink}>
          GitHub ({owner.handle})
        </Link>
      </p>
      <p className={styles.stack}>Stack: {stack.join(', ')}.</p>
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
          {totalDocs} docs in {sections.length} sections
        </p>
      </div>
      <ul className={styles.sectionList}>
        {sections.map((s) => (
          <li key={s.key}>
            <Link to={s.to} className={styles.sectionLink}>
              <h3 className={styles.sectionName}>{s.label}</h3>
              <span className={styles.count}>{docCount(s.docs)}</span>
              <p className={styles.blurb}>{s.blurb}</p>
              <p className={styles.topics}>{s.topics.join(', ')}</p>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Recent(): ReactNode {
  return (
    <div className={styles.lower}>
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
          {posts.map((p) => (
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
      <section aria-labelledby="recent-notes">
        <div className={styles.blockHead}>
          <h2 id="recent-notes" className={styles.h2}>
            Recently updated notes
          </h2>
        </div>
        <ul className={styles.list}>
          {notes.slice(0, 7).map((n) => (
            <li key={n.to}>
              <Link to={n.to} className={styles.noteLink}>
                <span className={styles.noteTitle}>{n.title}</span>
                <span className={styles.noteSection}>{n.section}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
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
      </div>
    </main>
  );
}
