import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import useBrokenLinks from '@docusaurus/useBrokenLinks';
import {notes, owner, posts, sections, stats, totalDocs} from '../../data';
import styles from './styles.module.css';

type Step = CSSProperties & {'--i'?: number};

const host = `${owner.handle.toLowerCase()}@hk`;

const blocks = [
  {id: 'term-whoami', chip: 'whoami', cmd: 'whoami'},
  {id: 'term-ls', chip: 'ls notes/', cmd: 'ls notes/'},
  {id: 'term-log', chip: 'git log', cmd: 'git log --oneline -5 blog'},
  {id: 'term-cat', chip: 'cat results.txt', cmd: 'cat results.txt'},
] as const;

/** 'AI Agents' -> 'ai-agents', '.NET' -> 'net' */
function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Hands out sequential --i values so the load reveal runs top to bottom. */
function stagger(start = 0): () => Step {
  let n = start;
  return () => ({'--i': n++});
}

function Prompt({cmd, style}: {cmd?: string; style: Step}): ReactNode {
  return (
    <p className={styles.prompt} style={style}>
      <span className={styles.cwd} aria-hidden="true">
        ~
      </span>
      <span className={styles.dollar} aria-hidden="true">
        $
      </span>
      {cmd ? (
        <span className={styles.cmd}>{cmd}</span>
      ) : (
        <span className={styles.cursor} aria-hidden="true" />
      )}
    </p>
  );
}

export default function Terminal(): ReactNode {
  const brokenLinks = useBrokenLinks();
  blocks.forEach((b) => brokenLinks.collectAnchor(b.id));

  const step = stagger();
  const [whoami, ls, log, cat] = blocks;

  return (
    <main className={styles.root}>
      <div className={styles.grid}>
        <header className={styles.intro}>
          <h1 className={styles.name} style={step()}>
            {owner.name}
          </h1>
          <p className={styles.role} style={step()}>
            {owner.role} in {owner.location}
          </p>
          <p className={styles.summary} style={step()}>
            {owner.summary}
          </p>
          <div className={styles.ctas} style={step()}>
            <Link className={styles.primary} to="/docs/intro">
              Read the notes
            </Link>
            <Link className={styles.secondary} to="/blog">
              Read the blog
            </Link>
          </div>
          <p className={styles.more} style={step()}>
            <Link to="/about">About me</Link>
            <Link to={owner.github}>GitHub</Link>
          </p>
        </header>

        <section className={styles.window} aria-label="Terminal session" style={step()}>
          <div className={styles.titlebar}>
            <span>{host}: ~</span>
            <span className={styles.status}>
              <span className={styles.statusMark} aria-hidden="true" />
              {totalDocs} docs
            </span>
          </div>

          <div className={styles.body}>
            <div id={whoami.id} className={styles.block}>
              <Prompt cmd={whoami.cmd} style={step()} />
              <dl className={styles.whoami} style={step()}>
                <dt>name</dt>
                <dd>{owner.name}</dd>
                <dt>role</dt>
                <dd>{owner.role}</dd>
                <dt>location</dt>
                <dd>{owner.location}</dd>
                <dt>experience</dt>
                <dd>{owner.years} years</dd>
              </dl>
            </div>

            <div id={ls.id} className={styles.block}>
              <Prompt cmd={ls.cmd} style={step()} />
              <ul className={styles.ls} style={step()}>
                {sections.map((s) => (
                  <li key={s.key}>
                    <Link
                      to={s.to}
                      className={styles.dir}
                      aria-label={`${s.label}, ${s.docs} ${s.docs === 1 ? 'doc' : 'docs'}`}>
                      <span>{slugify(s.label)}/</span>
                      <span className={styles.count}>{s.docs}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div id={log.id} className={styles.block}>
              <Prompt cmd={log.cmd} style={step()} />
              <ol className={styles.log}>
                {posts.slice(0, 5).map((p) => (
                  <li key={p.to} style={step()}>
                    <Link to={p.to} className={styles.logLine}>
                      <time className={styles.hash} dateTime={p.date}>
                        {p.date}
                      </time>
                      <span>{p.title}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            </div>

            <div id={cat.id} className={styles.block}>
              <Prompt cmd={cat.cmd} style={step()} />
              <ul className={styles.results}>
                {stats.map((s) => (
                  <li key={s.label} style={step()}>
                    <Link to={s.to} className={styles.result}>
                      <span className={styles.value}>
                        {s.value}
                        {s.unit && <span className={styles.unit}> {s.unit}</span>}
                      </span>
                      <span>{s.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <Prompt style={step()} />
          </div>
        </section>

        <nav className={styles.chips} aria-label="Jump to terminal output">
          <span className={styles.chipsLabel}>Jump to output</span>
          <ul>
            {blocks.map((b) => (
              <li key={b.id}>
                <Link to={`#${b.id}`} className={styles.chip}>
                  <span className={styles.chipDollar} aria-hidden="true">
                    $
                  </span>
                  {b.chip}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <section className={styles.notes} aria-labelledby="terminal-notes-heading">
          <div className={styles.notesHead}>
            <h2 id="terminal-notes-heading">Recently updated notes</h2>
            <p>
              {notes.length} of {totalDocs} docs, newest first.
            </p>
          </div>
          <ul className={styles.noteList}>
            {notes.map((n) => (
              <li key={n.to}>
                <Link to={n.to} className={styles.note}>
                  <span className={styles.noteTitle}>{n.title}</span>
                  <span className={styles.noteSection}>{n.section}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
