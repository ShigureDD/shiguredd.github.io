import type {CSSProperties, ReactNode} from 'react';
import Link from '@docusaurus/Link';
import useBrokenLinks from '@docusaurus/useBrokenLinks';
import {formatDate, notes, owner, posts, sections, stats, totalDocs} from '../../data';
import styles from './styles.module.css';

type Step = CSSProperties & {'--i'?: number};

const user = owner.handle.toLowerCase();
/** 'Hong Kong' -> 'hk' */
const host = owner.location
  .split(/\s+/)
  .map((w) => w.charAt(0))
  .join('')
  .toLowerCase();

/** How many recent notes to list before handing off to the docs index. */
const VISIBLE_NOTES = 6;
const LOG_LENGTH = 4;

/** The two load-test figures belong together ("p95 latency at that load"), so they stay in the
    session; the two standalone results lead in the intro. Each stat is shown once. */
const sessionStats = stats.slice(0, 2);
const introStats = stats.slice(2);

/** Session order: sections first, then results, then blog posts. */
const allBlocks = [
  {id: 'term-ls', jump: 'sections', heading: 'Notes by section', cmd: ['ls', '-l', 'notes/']},
  {id: 'term-cat', jump: 'results', heading: 'Results', cmd: ['cat', 'results.txt']},
  {
    id: 'term-log',
    jump: 'recent posts',
    heading: 'Recent posts',
    cmd: ['git', 'log', '--oneline', `-${LOG_LENGTH}`, 'blog/'],
  },
] as const;

/** `ls` and `git log` print their own empty output ("total 0", "fatal: ..."); the results block is
    skipped entirely when there are no stats, so its jump link and anchor go with it. */
const blocks = allBlocks.filter((b) => b.id !== 'term-cat' || sessionStats.length > 0);
const [ls, cat, log] = allBlocks;
const recentPosts = posts.slice(0, LOG_LENGTH);

/** 'AI Agents' -> 'ai-agents', '.NET' -> 'net' */
function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** '2025-12-09' -> {short: '09 Dec', year: '2025'} */
function splitDate(iso: string): {short: string; year: string} {
  const [day, month, year] = formatDate(iso).split(' ');
  return {short: `${day} ${month}`, year};
}

/** Hands out sequential --i values so the load reveal runs top to bottom. */
function stagger(start = 0): () => Step {
  let n = start;
  return () => ({'--i': n++});
}

function Prompt({cmd, style}: {cmd?: readonly string[]; style: Step}): ReactNode {
  return (
    <p className={styles.prompt} style={style}>
      <span className={styles.ps1} aria-hidden="true">
        <span className={styles.userHost}>
          {user}@{host}:
        </span>
        <span>~</span>
        <span className={styles.dollar}>$</span>
      </span>
      {cmd ? (
        <code className={styles.cmd}>
          {cmd.map((token, i) => (
            <span
              key={`${token}-${i}`}
              className={i === 0 ? styles.bin : token.startsWith('-') ? styles.flag : undefined}>
              {token}
            </span>
          ))}
        </code>
      ) : (
        <span className={styles.cursor} aria-hidden="true" />
      )}
    </p>
  );
}

/** A shell comment used as the block's real h3: "# Notes by section". */
function BlockHead({children, style}: {children: ReactNode; style: Step}): ReactNode {
  return (
    <h3 className={styles.blockHead} style={style}>
      <span className={styles.hash} aria-hidden="true">
        #
      </span>
      {children}
    </h3>
  );
}

export default function Terminal(): ReactNode {
  const brokenLinks = useBrokenLinks();
  blocks.forEach((b) => brokenLinks.collectAnchor(b.id));

  const step = stagger();
  const recentNotes = notes.slice(0, VISIBLE_NOTES);

  return (
    <main className={styles.root}>
      <div className={styles.grid}>
        <header className={styles.intro}>
          <p className={styles.eyebrow} style={step()}>
            <span className={styles.eyebrowMark} aria-hidden="true">
              ~/
            </span>
            {user}
          </p>
          <h1 className={styles.name} style={step()}>
            {owner.name}
          </h1>
          <p className={styles.role} style={step()}>
            {owner.role}
            <span className={styles.roleSep} aria-hidden="true">
              {' / '}
            </span>
            <span className={styles.roleWhere}>{owner.location}</span>
          </p>
          <p className={styles.summary} style={step()}>
            {owner.summary}
          </p>

          <div className={styles.ctas} style={step()}>
            <div className={styles.ctaButtons}>
              <Link className={styles.primary} to="/docs/intro">
                Read the notes
                {totalDocs > 0 && (
                  <>
                    <span className={styles.srOnly}>, </span>
                    <span className={styles.primaryCount}>{totalDocs}</span>
                    <span className={styles.srOnly}> docs</span>
                  </>
                )}
              </Link>
              <Link className={styles.secondary} to="/blog">
                Read the blog
              </Link>
            </div>
            <ul className={styles.ctaLinks}>
              <li>
                <Link to="/about">About me</Link>
              </li>
              <li>
                <Link to={owner.github}>GitHub ({owner.handle})</Link>
              </li>
            </ul>
          </div>

          {introStats.length > 0 && (
            <ul className={styles.proof} style={step()}>
              {introStats.map((s) => (
                <li key={s.label}>
                  <Link to={s.to} className={styles.stat}>
                    <span className={styles.statValue}>{s.value}</span>
                    <span className={styles.statUnit}>{s.unit}</span>
                    <span className={styles.statLabel}>{s.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </header>

        <section className={styles.window} aria-labelledby="term-session-heading" style={step()}>
          <h2 id="term-session-heading" className={styles.srOnly}>
            Terminal session
          </h2>
          <div className={styles.titlebar}>
            <span className={styles.controls} aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className={styles.title}>
              {user}@{host}: ~
            </span>
          </div>

          <nav className={styles.jump} aria-label="Jump to terminal output">
            <span className={styles.jumpLabel}>Jump to</span>
            <ul>
              {blocks.map((b) => (
                <li key={b.id}>
                  <Link to={`#${b.id}`} className={styles.jumpLink}>
                    {b.jump}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <div className={styles.body}>
            <div id={ls.id} className={styles.block}>
              <BlockHead style={step()}>{ls.heading}</BlockHead>
              <Prompt cmd={ls.cmd} style={step()} />
              <div className={styles.out} style={step()}>
                {sections.length === 0 ? (
                  <p className={styles.total}>total 0</p>
                ) : (
                  <p className={styles.total}>total {totalDocs} docs</p>
                )}
                {sections.length > 0 && (
                <ul className={styles.ls}>
                  {sections.map((s) => (
                    <li key={s.key} className={styles.lsRow}>
                      <span className={styles.perm} aria-hidden="true">
                        drwxr-xr-x
                      </span>
                      <span className={styles.count} aria-hidden="true">
                        {s.docs}
                      </span>
                      <Link to={s.to} className={styles.dir}>
                        {slugify(s.label)}/
                        <span className={styles.srOnly}>
                          , {s.docs} {s.docs === 1 ? 'doc' : 'docs'}
                        </span>
                      </Link>
                      <span className={styles.blurb}>{s.blurb}</span>
                      <span className={styles.topics}>{s.topics.join(', ')}</span>
                    </li>
                  ))}
                </ul>
                )}
              </div>
            </div>

            {sessionStats.length > 0 && (
            <div id={cat.id} className={styles.block}>
              <BlockHead style={step()}>{cat.heading}</BlockHead>
              <Prompt cmd={cat.cmd} style={step()} />
              <ul className={`${styles.out} ${styles.results}`} style={step()}>
                {sessionStats.map((s) => (
                  <li key={s.label}>
                    <Link to={s.to} className={styles.result}>
                      <span className={styles.value}>{s.value}</span>
                      <span className={styles.unit}>{s.unit}</span>
                      <span className={styles.label}>{s.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
            )}

            <div id={log.id} className={styles.block}>
              <BlockHead style={step()}>{log.heading}</BlockHead>
              <Prompt cmd={log.cmd} style={step()} />
              {recentPosts.length === 0 ? (
                <p className={`${styles.out} ${styles.total}`} style={step()}>
                  fatal: no commits yet
                </p>
              ) : (
              <ol className={`${styles.out} ${styles.log}`} style={step()}>
                {recentPosts.map((p) => {
                  const d = splitDate(p.date);
                  return (
                    <li key={p.to}>
                      <Link to={p.to} className={styles.logLine}>
                        <span className={styles.logTitle}>{p.title}</span>
                        <time className={styles.date} dateTime={p.date}>
                          {d.short}
                          <span className={styles.srOnly}> {d.year}</span>
                        </time>
                      </Link>
                    </li>
                  );
                })}
              </ol>
              )}
            </div>

            <Prompt style={step()} />
          </div>
        </section>

        {recentNotes.length > 0 && (
        <section className={styles.notes} aria-labelledby="terminal-notes-heading">
          <div className={styles.notesHead}>
            <h2 id="terminal-notes-heading">Recently updated notes</h2>
            <p>
              {recentNotes.length === 1
                ? 'The most recently updated note.'
                : `The ${recentNotes.length} most recently updated, newest first.`}
            </p>
            <Link className={styles.allNotes} to="/docs/intro">
              All notes
            </Link>
          </div>
          <ul className={styles.noteList}>
            {recentNotes.map((n) => (
              <li key={n.to}>
                <Link to={n.to} className={styles.note}>
                  <span className={styles.noteTitle}>{n.title}</span>
                  <span className={styles.noteSection}>{n.section}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
        )}
      </div>
    </main>
  );
}
