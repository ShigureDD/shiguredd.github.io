// Shared content for the home page layouts.
// Keep every number here traceable to the About page or the docs; no invented stats.

export type Section = {
  key: string;
  label: string;
  to: string;
  docs: number;
  blurb: string;
  topics: string[];
};

export type Post = {
  title: string;
  to: string;
  date: string; // ISO yyyy-mm-dd
  tags: string[];
};

export type Note = {
  title: string;
  to: string;
  section: string;
};

export type Stat = {
  value: string;
  unit?: string;
  label: string;
  to: string;
};

export const owner = {
  handle: 'ShigureDD',
  name: 'Tom Lam',
  role: 'Full Stack Engineer',
  location: 'Hong Kong',
  years: '5+',
  summary:
    'Notes on building web apps, APIs and cloud infrastructure, and on shipping faster with AI coding agents, specs and tests.',
  github: 'https://github.com/ShigureDD',
};

export const sections: Section[] = [
  {
    key: 'ai',
    label: 'AI Agents',
    to: '/docs/category/artificial-intelligence',
    docs: 6,
    blurb: 'Spec-driven development, Model Context Protocol and Agent Skills.',
    topics: ['MCP', 'Agent Skills', 'Spec-driven', 'BPE'],
  },
  {
    key: 'cloud',
    label: 'Cloud',
    to: '/docs/category/cloud',
    docs: 15,
    blurb: 'AWS and Azure notes from real migrations, deploys and load tests.',
    topics: ['EKS / ECS', 'Lambda', 'DocumentDB', 'CloudFront', 'Azure SQL'],
  },
  {
    key: 'iac',
    label: 'IaC',
    to: '/docs/category/iac',
    docs: 5,
    blurb: 'Terraform project layout, state, testing and CI.',
    topics: ['Terraform', 'State', 'terraform test', 'GitHub Actions'],
  },
  {
    key: 'redis',
    label: 'Redis',
    to: '/docs/category/redis',
    docs: 5,
    blurb: 'Data structures, caching patterns, rate limiting, locks and high availability.',
    topics: ['Caching', 'Sorted sets', 'Rate limiting', 'Cluster'],
  },
  {
    key: 'react',
    label: 'React',
    to: '/docs/category/react',
    docs: 4,
    blurb: 'Hooks, error boundaries and shadcn/ui.',
    topics: ['useState', 'Error boundaries', 'shadcn/ui'],
  },
  {
    key: 'dotnet',
    label: '.NET',
    to: '/docs/category/net',
    docs: 2,
    blurb: 'CQRS and data access layer patterns.',
    topics: ['CQRS', 'DAL'],
  },
  {
    key: 'lang',
    label: 'Languages',
    to: '/docs/category/programming-langauge',
    docs: 3,
    blurb: 'C# and JavaScript, with live code examples.',
    topics: ['C#', 'JavaScript'],
  },
  {
    key: 'finance',
    label: 'Finance',
    to: '/docs/category/finance',
    docs: 1,
    blurb: 'Investing basics.',
    topics: ['Basics'],
  },
];

export const totalDocs = sections.reduce((n, s) => n + s.docs, 0);

// Newest first.
export const posts: Post[] = [
  {
    title: 'Critical Security Vulnerability in Next.js',
    to: '/blog/nextjs-rsc-cve',
    date: '2025-12-09',
    tags: ['next.js', 'rsc', 'cve'],
  },
  {
    title: 'Covid in 2025',
    to: '/blog/covid-in-2025',
    date: '2025-10-24',
    tags: ['covid'],
  },
  {
    title: 'How to fix lag on HEVC/H.265 files with PotPlayer',
    to: '/blog/potplayer-lag-on-hevc',
    date: '2025-09-09',
    tags: ['hevc', 'potplayer'],
  },
  {
    title: 'Snowflake cost optimization strategies',
    to: '/blog/snowflake-cost-optimization-strategies',
    date: '2025-08-27',
    tags: ['snowflake', 'serverless'],
  },
  {
    title: 'Fix Mermaid in Docusaurus',
    to: '/blog/fix-mermaid-in-docusaurus',
    date: '2025-08-26',
    tags: ['docusaurus', 'mermaid'],
  },
  {
    title: 'Welcome to my blog',
    to: '/blog/welcome-to-my-blog',
    date: '2025-07-18',
    tags: ['welcome'],
  },
];

// Recently added or updated notes, newest first.
export const notes: Note[] = [
  {title: 'Terraform agent skills', to: '/docs/iac/terraform/terraform-agent-skills', section: 'IaC'},
  {title: 'Terraform testing and CI', to: '/docs/iac/terraform/terraform-testing-and-ci', section: 'IaC'},
  {title: 'Terraform state and environments', to: '/docs/iac/terraform/terraform-state-and-environments', section: 'IaC'},
  {title: 'Spec-driven development', to: '/docs/artificial-intelligence/ai-agents/spec-driven-development', section: 'AI Agents'},
  {title: 'Model Context Protocol', to: '/docs/artificial-intelligence/ai-agents/model-context-protocol', section: 'AI Agents'},
  {title: 'Agent Skills', to: '/docs/artificial-intelligence/ai-agents/agent-skills', section: 'AI Agents'},
  {title: 'EKS vs ECS', to: '/docs/cloud/aws/compute/eks-vs-ecs', section: 'Cloud'},
  {title: 'MongoDB to DocumentDB migration', to: '/docs/cloud/aws/databases/mongodb-to-documentdb-migration', section: 'Cloud'},
  {title: 'k6 load testing on ECS', to: '/docs/cloud/aws/devops/k6-load-testing-on-ecs', section: 'Cloud'},
  {title: 'Lambda in Go behind API Gateway', to: '/docs/cloud/aws/serverless/lambda-go-api-gateway-terraform', section: 'Cloud'},
];

// Results from the work described on the About page. Each links to the note that explains it.
export const stats: Stat[] = [
  {value: '2,500', unit: 'visitors/s', label: 'clean throughput after load tuning (from 700)', to: '/docs/cloud/aws/devops/k6-load-testing-on-ecs'},
  {value: '165', unit: 'ms', label: 'p95 latency at that load', to: '/docs/cloud/aws/devops/k6-load-testing-on-ecs'},
  {value: '14.5M', unit: 'docs', label: 'migrated from MongoDB to DocumentDB', to: '/docs/cloud/aws/databases/mongodb-to-documentdb-migration'},
  {value: '138', unit: 'tests', label: 'behind a membership system built with AI agents in 5 days', to: '/docs/artificial-intelligence/ai-agents/spec-driven-development'},
];

export const stack: string[] = [
  'TypeScript', 'Go', 'C#', 'Python', 'React', 'Next.js', 'NestJS', '.NET',
  'AWS', 'Azure', 'Terraform', 'Docker', 'Kubernetes', 'GitHub Actions', 'MCP',
];

export function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', {day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC'});
}
