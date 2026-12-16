import React from 'react';
import type { JSX } from 'react';
import Translate, { translate } from '@docusaurus/Translate';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import styles from './about.module.css';

type SkillCategory = {
  title: string;
  items: string[];
};

type Experience = {
  role: string;
  company: string;
  period: string;
  summary: string;
  highlights?: string[];
};

const skillCategories: SkillCategory[] = [
  {
    title: 'AI Tools & Agents',
    items: [
      'Gemini, Codex, Google Antigravity',
      'Model Context Protocol (MCP)',
      'Agent Skills & subagents',
      'Spec-driven prompt engineering',
    ],
  },
  {
    title: 'Languages',
    items: ['TypeScript & JavaScript', 'Python & Go', 'C# & VB.NET', 'SQL'],
  },
  {
    title: 'Frontend',
    items: [
      'React & Next.js',
      'Redux & Context API',
      'HTML, CSS, SASS',
      'Code splitting & performance tuning',
    ],
  },
  {
    title: 'Backend',
    items: [
      'NestJS, Node.js & Express',
      '.NET / ASP.NET',
      'Python & Django',
      'RESTful & GraphQL APIs',
      'OAuth 2.0 / OIDC',
    ],
  },
  {
    title: 'Cloud',
    items: [
      'AWS: EKS, ECS, EC2, Lambda',
      'AWS: API Gateway, S3, CloudFront, WAF',
      'AWS: RDS, DocumentDB',
      'Azure: Azure SQL, APIM, Application Insights',
    ],
  },
  {
    title: 'DevOps & IaC',
    items: ['Docker & Kubernetes', 'Terraform', 'GitHub Actions', 'Azure DevOps'],
  },
  {
    title: 'Databases',
    items: ['MSSQL / Azure SQL', 'MySQL', 'MongoDB & DocumentDB', 'Redis'],
  },
  {
    title: 'Testing & Tools',
    items: ['Automated testing', 'k6 load testing', 'Selenium & Postman', 'ILSpy, Power Platform'],
  },
];

const experiences: Experience[] = [
  {
    role: 'Senior Analyst Programmer',
    company: 'HKJEBN Limited (樓上)',
    period: '2026 Jan - Present',
    summary:
      'Full-stack delivery across the membership platform, corporate website, CMS and promotion systems, using AI coding agents with spec-driven workflows every day.',
    highlights: [
      'Built a membership system in 5 working days with AI agents and spec-driven prompts, backed by 138 automated tests.',
      'Top contributor (400+ commits) to the Next.js / NestJS corporate website and CMS on AWS EKS, with zero-downtime rolling deploys.',
      'Load tested with k6 and raised clean throughput from 700 to 2,500 visitors/s (p95 165 ms).',
      'Migrated 14.5M documents from MongoDB to Amazon DocumentDB at 99.99% parity, and re-platformed services from EKS to ECS.',
      'Rewrote a legacy C# SMS service in Go on AWS Lambda + API Gateway, provisioned with Terraform.',
      'Reverse-engineered legacy .NET jobs with ILSpy and AI agents, then redeployed them to EC2 via Terraform and GitHub Actions.',
    ],
  },
  {
    role: 'Analyst Programmer',
    company: 'Artmax Management Ltd',
    period: '2023 Jan - 2025 Aug',
    summary:
      'Designed and maintained internal finance and operations systems on Azure.',
    highlights: [
      'Built a treasury management system covering 100+ bank accounts, integrated with Dynamics 365, Power Automate (via APIM) and Microsoft Graph.',
      'Led the move to Azure with Azure DevOps CI/CD and made key SQL workloads 50% faster.',
      'Upgraded .NET Core 2.2 to .NET 8 and moved OAuth from the implicit flow to the authorization code flow.',
    ],
  },
  {
    role: 'Programmer',
    company: 'Artmax Management Ltd',
    period: '2021 Jul - 2022 Dec',
    summary: 'Developed web applications and data pipelines for internal business teams.',
    highlights: [
      'Built a React e-Sign single-page app with PDF generation.',
      'Cut warehouse system load time by 60% with code splitting.',
      'Built market data pipelines for investment reporting.',
    ],
  },
  {
    role: 'Software Engineer Intern',
    company: 'PortfoPlus',
    period: '2020 Jul - 2020 Aug',
    summary: 'Built features on a MERN (MongoDB, Express, React, Node.js) stack.',
  },
];

const About = (): JSX.Element => {
  return (
    <Layout
      title={translate({
        id: 'about.meta.title',
        message: 'About',
        description: 'About page title',
      })}
      description={translate({
        id: 'about.meta.description',
        message:
          'About Tom Lam (ShigureDD): Full Stack Engineer working with React, NestJS, .NET, AWS, Azure and AI coding agents.',
        description: 'About page meta description',
      })}
    >
      <main className={styles.about}>
        <div className="container">
          <div className="row">
            <div className="col col--8 col--offset-2">
              <header className={styles.hero}>
                <h1>
                  <Translate id="about.hero.greeting" description="About page main heading">
                    Hello, I'm Tom Lam 👋
                  </Translate>
                </h1>
                <p className={styles.subtitle}>
                  <Translate id="about.hero.subtitle" description="About page subtitle">
                    Full Stack Engineer | AWS & Azure | AI-Augmented Development
                  </Translate>
                </p>
              </header>

              <section className={styles.section}>
                <h2>
                  <Translate id="about.section.aboutMe" description="About Me section heading">
                    About Me
                  </Translate>
                </h2>
                <p>
                  <Translate id="about.bio.p1" description="About Me paragraph 1">
                    I'm a Full Stack Engineer in Hong Kong with 5+ years of
                    experience building web applications, APIs and cloud infrastructure with
                    TypeScript, Go, C# and Python.
                  </Translate>
                </p>
                <p>
                  <Translate id="about.bio.p2" description="About Me paragraph 2">
                    I work with AI coding agents every day. I write specs first, connect agents to
                    real tools through MCP and Agent Skills, and let automated tests decide when the
                    work is done. This lets me ship faster without dropping quality.
                  </Translate>
                </p>
                <p>
                  <Translate id="about.bio.p3" description="About Me paragraph 3">
                    I also enjoy cloud migrations, performance tuning and modernizing legacy systems.
                    This blog is where I write down what I learn along the way.
                  </Translate>
                </p>
              </section>

              <section className={styles.section}>
                <h2>
                  <Translate id="about.section.expertise" description="Technical Expertise heading">
                    Technical Expertise
                  </Translate>
                </h2>
                <div className={styles.skillsGrid}>
                  {skillCategories.map((category) => (
                    <div key={category.title} className={styles.skillCategory}>
                      <h3>{category.title}</h3>
                      <ul>
                        {category.items.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>

              <section className={styles.section}>
                <h2>
                  <Translate id="about.section.experience" description="Experience heading">
                    Experience
                  </Translate>
                </h2>
                <div className={styles.timeline}>
                  {experiences.map((exp) => (
                    <div key={`${exp.company}-${exp.role}`} className={styles.timelineItem}>
                      <div className={styles.timelineContent}>
                        <h3>{exp.role}</h3>
                        <i className={styles.meta}>
                          {exp.company} • {exp.period}
                        </i>
                        <p>{exp.summary}</p>
                        {exp.highlights && (
                          <ul className={styles.highlights}>
                            {exp.highlights.map((highlight) => (
                              <li key={highlight}>{highlight}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section className={styles.section}>
                <h2>
                  <Translate id="about.section.education" description="Education heading">
                    Education
                  </Translate>
                </h2>
                <div className={styles.education}>
                  <h3>
                    <Translate id="about.education.degree" description="University degree">
                      Bachelor of Engineering (Computer Science)
                    </Translate>
                  </h3>
                  <i className={styles.meta}>
                    <Translate id="about.education.school" description="University and years">
                      The University of Hong Kong • 2017 - 2021
                    </Translate>
                  </i>
                </div>
                <p className={styles.languages}>
                  <strong>
                    <Translate id="about.languages.label" description="Languages label">
                      Languages:
                    </Translate>
                  </strong>{' '}
                  <Translate id="about.languages.list" description="Spoken languages">
                    Cantonese, English, Mandarin
                  </Translate>
                </p>
              </section>

              <section className={styles.section}>
                <h2>
                  <Translate id="about.section.getInTouch" description="Get In Touch heading">
                    Get In Touch
                  </Translate>
                </h2>
                <p>
                  <Translate id="about.getInTouch.body" description="Get In Touch paragraph">
                    I'm always open to discussing new projects, creative ideas, or opportunities to be
                    part of your vision.
                  </Translate>
                </p>
                <div className={styles.ctaButtons}>
                  <Link className="button button--primary button--lg" to="/docs/intro">
                    <Translate id="about.cta.notes" description="Browse My Notes button">
                      Browse My Notes
                    </Translate>
                  </Link>
                  <Link className="button button--outline button--lg" to="/blog">
                    <Translate id="about.cta.blog" description="Read My Blog button">
                      Read My Blog
                    </Translate>
                  </Link>
                  <Link
                    className="button button--outline button--lg"
                    href="https://github.com/ShigureDD"
                  >
                    GitHub
                  </Link>
                </div>
              </section>
            </div>
          </div>
        </div>
      </main>
    </Layout>
  );
};

export default About;
