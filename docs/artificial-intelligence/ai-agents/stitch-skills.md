---
sidebar_position: 5
description: How to pair Google Stitch with agent skills such as enhance-prompt, design-md, stitch-design-taste, stitch-loop and remotion to go from a rough idea to a DESIGN.md, generated screens, code and a walkthrough video.
author: ShigureDD
tags:
  - AI Agents
  - Agent Skills
  - Google Stitch
keywords:
  - Google Stitch
  - Stitch MCP
  - agent skills
  - DESIGN.md
  - enhance-prompt
  - design-md
  - stitch-design-taste
  - stitch-ui-design
  - stitch-loop
  - remotion
  - Antigravity
  - UI design workflow
last_update:
  date: 2026/12/20 GMT+8
  author: ShigureDD
---

# Using Google Stitch skills

Google Stitch turns a text prompt or an image into UI screens and front-end code. On its own, Stitch is only as good as the prompt you give it. Agent skills close that gap: they teach your coding agent how to write a strong Stitch prompt, how to keep a design system in a `DESIGN.md` file, how to build several pages in a loop, and how to turn the result into code or a video.

This page explains the six Stitch related skills installed in this workspace, when to use each one, and how they fit together. It assumes you already know what a skill is and what MCP does. If not, read [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills) and [Model Context Protocol](/docs/artificial-intelligence/ai-agents/model-context-protocol) first.

:::note
Stitch and the Stitch skills change quickly. Everything here reflects the state at the time of writing, December 2026. Check the official pages listed in the references at the end of this page before relying on a detail.
:::

## The skills at a glance

| Skill | Purpose | Input | Output | Origin |
| --- | --- | --- | --- | --- |
| `enhance-prompt` | Turn a vague UI idea into a structured, Stitch ready prompt | A rough idea, optionally a `DESIGN.md` | An enhanced prompt, optionally `next-prompt.md` | Official (`google-labs-code/stitch-skills`) |
| `stitch-design-taste` | Write an opinionated, anti-generic design system | A brand or product description | `DESIGN.md` | Community (credits `Leonxlnx/taste-skill`) |
| `design-md` | Describe the design system of existing Stitch screens | A Stitch project with at least one screen | `DESIGN.md` | Official (`google-labs-code/stitch-skills`) |
| `stitch-ui-design` | Prompting guide for generating and refining screens in Stitch | A screen idea plus `DESIGN.md` | Stitch screens, HTML and CSS export | Community (local skill, origin not published) |
| `stitch-loop` | Build a multi page site one page per iteration | `SITE.md`, `DESIGN.md` and a baton file | One new page per run plus the next baton | Official (`google-labs-code/stitch-skills`) |
| `remotion` | Make a walkthrough video of Stitch screens | A Stitch project | A Remotion project and an MP4 | Official (`google-labs-code/stitch-skills`) |

"Official" means the skill is published in the [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills) repository. That repository describes itself as not an officially supported Google product, so treat it as a Google Labs sample collection rather than a supported SDK. Some installed copies still say `source: community` in their front matter even though they now live in the official repository; the table follows the repository.

## What Stitch is

Google announced Stitch at Google I/O in May 2025 as an experiment from Google Labs. The launch post describes these features:

- Generate UI from natural language, including colour and layout hints.
- Generate UI from images, sketches, screenshots or wireframes.
- Generate several variants of a screen to compare layouts and styles.
- Paste a design into Figma, or export front-end code.

At launch Stitch used Gemini 2.5 Pro. The models, modes and usage limits have changed since then and may change again, so check the Stitch site for the current options. At the time of writing, `stitch.withgoogle.com` redirects to `stitch.google.com`.

Stitch also exposes an MCP server. That is what makes skills useful: your agent can list projects, read screens and generate new screens through MCP instead of you copying prompts into a browser.

## Setup

### 1. Create a Stitch account and API key

Sign in to Stitch with a Google account. The skills repository README says to create an API key under **Settings, API Keys** in Stitch, or to follow the Stitch MCP setup guide for OAuth or Google Cloud authentication.

Treat the key like a password. Keep it in your user level config or an environment variable, never in a repository.

### 2. Add the Stitch MCP server to Antigravity

The Stitch MCP server URL is `https://stitch.googleapis.com/mcp`. For Antigravity, add it to the global MCP config at `~/.gemini/config/mcp_config.json`:

```json title="~/.gemini/config/mcp_config.json"
{
  "mcpServers": {
    "stitch": {
      "serverUrl": "https://stitch.googleapis.com/mcp",
      "headers": {
        "X-Goog-Api-Key": "<YOUR_STITCH_API_KEY>"
      }
    }
  }
}
```

Then confirm that the server appears under **Customizations, Installed, MCP Servers**, or run `/mcp` in the Antigravity CLI. Prefer the global file over a workspace `.agents/mcp_config.json` so the key never lands in Git. The README also has snippets for Claude Code, Codex, Cursor and VS Code.

### 3. Install the skills

Skills can live in two places:

| Scope | Location | Use it for |
| --- | --- | --- |
| Global (user) | `~/.agents/skills/` or `~/.gemini/config/skills/` | Skills you want in every project |
| Project (workspace) | `<repo>/.agents/skills/` | Skills the whole team should share through Git |

The official skills install with the `skills` CLI:

```bash
# All official Stitch skills, globally, for Antigravity
npx skills add google-labs-code/stitch-skills --skill '*' -a antigravity -g

# The same, but only in the current workspace (omit -g)
npx skills add google-labs-code/stitch-skills --skill '*' -a antigravity

# Pick skills interactively
npx skills add google-labs-code/stitch-skills
```

The repository also ships the skills as three Antigravity plugins (`stitch-design`, `stitch-build`, `stitch-utilities`) that you can install with `agy plugin install`. Community skills such as `stitch-design-taste` are installed from their own repositories or copied into a skills folder by hand.

### 4. Check that the skills load

Open a new agent session and ask a question that should trigger a skill, for example "Enhance this Stitch prompt: make a settings page". The agent should say that it is reading `enhance-prompt/SKILL.md`. If it does not, check that the folder name matches the `name` in the skill's front matter, and that the skill sits directly under one of the skills folders above. See [Agent Skills](/docs/artificial-intelligence/ai-agents/agent-skills) for how loading works.

## The workflow

The skills form a pipeline. You rarely need all of them for one task, but this is the full path from idea to video.

```mermaid
flowchart TD
  A["Rough idea"] --> B["enhance-prompt"]
  B --> C{"Existing Stitch screens?"}
  C -->|"No, start fresh"| D["stitch-design-taste"]
  C -->|"Yes"| E["design-md"]
  D --> F["DESIGN.md (source of truth)"]
  E --> F
  F --> G["stitch-ui-design: generate screens"]
  G --> H["stitch-loop: one page per iteration"]
  H --> I["Code export / frontend implementation"]
  I --> J["remotion: walkthrough video"]
  F -.->|"read by every later step"| B
```

The key idea is that `DESIGN.md` is the single source of truth for colours, type, components and layout. Every later step reads it, so screens generated on different days still look like one product. This is the same habit as keeping a spec in the repository, described in [Spec-Driven Development](/docs/artificial-intelligence/ai-agents/spec-driven-development).

## Skill by skill

### enhance-prompt

**What it does.** Rewrites a short idea into a structured Stitch prompt. It checks what is missing (platform, page type, structure, visual style, colours, components), replaces vague words with UI and UX terms, adds a mood, and lists the page sections in order. If a `DESIGN.md` exists, it copies the relevant tokens into a `DESIGN SYSTEM (REQUIRED)` block. Colours are written as a name, a hex code and a role.

**When to use it.** Before any Stitch generation, especially when your first idea is one sentence long.

**When not to use it.** When you already have a detailed prompt that follows your `DESIGN.md`, or when you want to edit one element of an existing screen. A small targeted edit works better than a rewritten prompt.

**Example prompt.**

```text
Use enhance-prompt on this idea: "a settings page for my blog admin".
Read DESIGN.md first and include its colours.
```

**Output.** A prompt with a one line summary, a design system block, and a numbered page structure. It can also write the result to `next-prompt.md` for `stitch-loop`.

### stitch-design-taste

**What it does.** Writes a `DESIGN.md` that pushes away from generic AI looking interfaces. It uses three dials, Design Variance, Motion Intensity and Visual Density, each from 1 to 10 (defaults 8, 6 and 4). It enforces strict rules: at most one accent colour with saturation under 80%, no purple or neon "AI" palettes, no pure black, no Inter font, no generic serif headings, no centred hero when variance is high, no row of three equal cards, and one primary call to action per view. Because Stitch produces static screens, its motion section describes intent for the code phase rather than something Stitch will render.

**When to use it.** When you start a new product or a redesign and have no design system yet, and you want an opinionated starting point.

**When not to use it.** When a brand guide already exists. Its rules are opinions, not standards, and some will clash with an established brand. In that case, use it as a checklist and adapt the rules instead of copying them.

**Example prompt.**

```text
Use stitch-design-taste to write DESIGN.md for a personal engineering blog
built with Docusaurus. Dark theme by default, one blue accent, calm and technical.
Set Variance 5, Motion 3, Density 5.
```

**Output.** `DESIGN.md` with sections for visual theme and atmosphere, colour palette and roles, typography, component styles, layout, motion and interaction, and banned anti-patterns.

The official repository has a similar skill named `taste-design`. The installed `stitch-design-taste` is a community version whose front matter credits `Leonxlnx/taste-skill`.

### design-md

**What it does.** Reads an existing Stitch project through the Stitch MCP server, downloads the screen HTML and screenshots, and describes the design system in plain, semantic language. For example, it writes "gently rounded corners" rather than a raw CSS value, and gives every colour a descriptive name, a hex code and a role.

**When to use it.** When you already designed screens in Stitch, by hand or with a prompt, and want later screens to match them.

**When not to use it.** When the project has no screens yet (it needs at least one), or when the real source of truth is your own codebase. For a live site, the CSS is the truth; generating from Stitch screens can drift from it.

**Example prompt.**

```text
Use design-md to analyse my Stitch project "Blog redesign"
and write the result to .stitch/DESIGN.md.
```

**Output.** `DESIGN.md` with visual theme, colour palette and roles, typography, component styles, and layout principles.

### stitch-ui-design

**What it does.** A prompting guide for Stitch itself. It covers being specific about the screen, naming a visual style, describing multi screen flows, stating the platform, and listing functional requirements. It also covers refinement: annotate a screen to edit one area, ask for variants, and improve the design in small steps rather than one large prompt. It ends with export options, HTML and CSS code or paste to Figma.

**When to use it.** When you or your agent write prompts for Stitch directly and want consistent structure, or when you are new to Stitch.

**When not to use it.** For building a whole multi page site (use `stitch-loop`), or for writing the design system itself (use `stitch-design-taste` or `design-md`). Some model details in the installed copy are out of date, so trust the Stitch site over the skill for model and limit information.

**Example prompt.**

```text
Use stitch-ui-design to write a Stitch prompt for a mobile reading view
of a blog post, following DESIGN.md. Then suggest two variants to compare.
```

**Output.** A Stitch prompt, generated screens in your Stitch project, and suggested next refinements.

### stitch-loop

**What it does.** Builds a website one page at a time. Each run reads a baton file, `.stitch/next-prompt.md`, whose front matter names the page to build. It also reads `.stitch/SITE.md` (the site plan and sitemap) and `.stitch/DESIGN.md`. It generates the page through the Stitch MCP server, saves the HTML and screenshot under `.stitch/designs/`, integrates the page into the site, and must finish by writing the next baton so the following run knows what to build. It can optionally use the Chrome DevTools MCP server to check the page visually.

**When to use it.** When you want several pages that share one design system, and you are happy to review each page between runs.

**When not to use it.** For a single screen, or when the site already exists in a framework such as Docusaurus. The loop writes its own static pages, which you would then need to port by hand.

**Example prompt.**

```text
Use stitch-loop. SITE.md lists five pages for a portfolio site.
Build the next page from .stitch/next-prompt.md, then write the next baton.
```

**Output.** One new page per run, updated `SITE.md` and `metadata.json`, and a new `next-prompt.md`. The official repository also has a `site-md` skill that writes the first `SITE.md` for you.

### remotion

**What it does.** Turns Stitch screens into a walkthrough video with [Remotion](https://www.remotion.dev/docs/), a React framework for making videos with code. It fetches the screens through the Stitch MCP server, writes a `screens.json` manifest, scaffolds a Remotion project with slide and transition components, and renders the result with `npx remotion render`.

**When to use it.** To show a design to people who will not open Stitch, for example in a pull request, a demo, or a design review.

**When not to use it.** When a few screenshots are enough, or when you need a real product recording. The video shows static screens with transitions and zooms; it does not show real interaction.

**Example prompt.**

```text
Use remotion to make a 30 second walkthrough of my Stitch project
"Blog redesign", with a fade between each screen.
```

**Output.** A Remotion project you can preview in Remotion Studio with `npm run dev`, and a rendered MP4. Remotion has its own license terms; check them before using it in a company.

## Worked example: this blog

This site went through the first half of the workflow. The `stitch-design-taste` skill was given the existing Docusaurus styles and asked to describe them as a design system, with the dials set for a documentation site (Variance 5, Motion 3 to 4, Density 5). The result is a `DESIGN.md` file at the root of this repository.

The adapted excerpt below is from this repository's `DESIGN.md`:

```markdown
# Design System: ShigureDD's Blog

## 1. Visual Theme & Atmosphere

A quiet engineering notebook. The default theme is dark, a cool graphite canvas with raised panels that read like terminal windows and code reviews. The light theme is "drafting paper": an off-white sheet with crisp grey hairlines, ink-dark text and a pale blue reading path rail. Both themes share one restrained blue accent, used for links, focus rings and primary buttons, and little else.

## 2. Color Palette & Roles (dark theme, default)

- **Graphite Canvas** (#0e1116): page background, navbar and docs sidebar.
- **Slate Surface** (#161b22): cards, panels and fenced code blocks.
- **Raised Console** (#1c2330): inline code and the sidebar hover/active background.
- **Soft Ink** (#e6edf3): body text.
- **Muted Fog** (#9aa4b2): secondary text, metadata, captions.
- **Hairline Rule** (#262d38): borders and dividers.
- **Signal Blue** (#4d9fff): the single accent. Links, focus rings, primary buttons.
```

Two details are worth noticing. First, the file says the CSS remains the source of truth and records where the live site breaks the taste rules (for example, the blue accent is more saturated than the skill allows). That keeps the design file honest instead of pretending the site is perfect. Second, the colours have names and roles, which is exactly the format `enhance-prompt` copies into a Stitch prompt.

### Prompting Stitch for a new docs landing screen

Suppose you want a new landing screen for the Learn section. Ask the agent to run `enhance-prompt` with `DESIGN.md` as context:

```text
Use enhance-prompt with DESIGN.md as context. Idea: a landing screen for the
"Learn" docs section of ShigureDD's Blog that helps readers pick a topic.
Then generate it in Stitch as a desktop screen.
```

The enhanced prompt that reaches Stitch looks roughly like this:

```text
A calm, technical landing screen for the "Learn" documentation hub of
ShigureDD's Blog, a personal engineering notebook. Desktop first, responsive.

DESIGN SYSTEM (REQUIRED):
- Platform: Web, desktop first
- Theme: dark, quiet engineering notebook, 1px borders instead of shadows
- Background: Graphite Canvas (#0e1116) for the page, navbar and docs sidebar
- Surfaces: Slate Surface (#161b22) for cards, panels and fenced code blocks
- Inline code: Raised Console (#1c2330)
- Text: Soft Ink (#e6edf3) for body, Muted Fog (#9aa4b2) for metadata
- Borders: Hairline Rule (#262d38)
- Accent: Signal Blue (#4d9fff), only for links, focus rings and the one primary button
- Type: Space Grotesk headings, IBM Plex Sans body (docs pages; the home page uses Space Grotesk for all text), JetBrains Mono for labels

Page Structure:
1. Navbar: site name on the left, Learn, Blog and a language switch on the right.
2. Header: left aligned title "Learn" with a one line summary and one primary button "Start the reading path".
3. Topic list: two column split. Left: Artificial Intelligence, Cloud, Software Design as large panels. Right: a compact list of smaller topics with article counts.
4. Recently updated: a list of five articles with date and tag metadata.
5. Footer: simple links on a darker background.
```

After Stitch returns the screen, review it against `DESIGN.md` (one accent, no centred gradient hero, no three equal cards), then use annotations or a short follow up prompt to fix what is off. If the screen is approved, the frontend work happens in the repository, by hand or with an agent, using the exported HTML as a reference rather than pasting it in.

## Tips and pitfalls

| Pitfall | What happens | What to do |
| --- | --- | --- |
| Vague prompts | Stitch fills the gaps with generic layouts and colours | Run `enhance-prompt` first and keep `DESIGN.md` in the context |
| `design-md` and `stitch-design-taste` disagree | One describes what exists, the other prescribes what it thinks is good, so rules clash (for example fonts or accent saturation) | Decide which file is the source of truth. For an existing brand, adapt the taste rules and record the deviations, as this blog does |
| Treating taste rules as law | "No Inter" or "one accent only" are opinions | Keep the rules that fit your brand, document the ones you drop |
| Shipping Stitch output as is | Generated HTML can miss contrast, focus states, labels and semantics | Treat output as a starting point. Check accessibility and rebuild components in your own codebase |
| Expecting motion | Stitch screens are static; motion in `DESIGN.md` is only intent | Implement and test motion in code, including reduced motion |
| `DESIGN.md` only on one laptop | Each new session generates screens that drift apart | Commit `DESIGN.md` to version control and review changes to it like code |
| API key in a workspace config | The key ends up in Git history | Put it in the global `~/.gemini/config/mcp_config.json` or an environment variable |
| Quotas and preview status | Generations may be limited, and features, models and URLs change | Check current limits in your Stitch account, and re-verify setup steps against the official README |

## Checklist

- [ ] Stitch account created and API key stored outside any repository.
- [ ] Stitch MCP server added to `~/.gemini/config/mcp_config.json` and visible in Antigravity.
- [ ] Skills installed in the right scope (global or project) and confirmed to load.
- [ ] `DESIGN.md` written with `stitch-design-taste` or `design-md` and committed to Git.
- [ ] Taste rules that conflict with your brand adapted and the deviations recorded.
- [ ] Every Stitch prompt passed through `enhance-prompt` with `DESIGN.md` in context.
- [ ] Generated screens reviewed for accessibility before any code is written.
- [ ] Frontend implemented in your own codebase, with motion added and tested in code.
- [ ] Optional walkthrough video rendered with `remotion` for review.

For how this design step fits into a wider agent workflow, see [AI workflow for software engineers](/docs/artificial-intelligence/ai-agents/ai-workflow-for-software-engineers).

## References

- [Stitch](https://stitch.google.com/)
- [From idea to app: Introducing Stitch, a new way to design UIs (Google Developers Blog)](https://developers.googleblog.com/en/stitch-a-new-way-to-design-uis/)
- [Stitch MCP setup](https://stitch.google.com/docs/mcp/setup/)
- [Stitch prompting guide](https://stitch.google.com/docs/learn/prompting/)
- [google-labs-code/stitch-skills](https://github.com/google-labs-code/stitch-skills)
- [design-md skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/design-md)
- [enhance-prompt skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/enhance-prompt)
- [stitch-loop skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/stitch-loop)
- [taste-design skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-utilities/skills/taste-design)
- [remotion skill](https://github.com/google-labs-code/stitch-skills/tree/main/plugins/stitch-build/skills/remotion)
- [Antigravity: Skills](https://antigravity.google/docs/skills/)
- [Antigravity: MCP](https://antigravity.google/docs/mcp/)
- [Agent Skills specification](https://agentskills.io/specification)
- [Remotion documentation](https://www.remotion.dev/docs/)
- [Remotion: Agent skills](https://www.remotion.dev/docs/agents/skills)
- [Remotion: License](https://www.remotion.dev/docs/license)
- [vercel-labs/skills (skills CLI)](https://github.com/vercel-labs/skills)
- [Leonxlnx/taste-skill (community)](https://github.com/Leonxlnx/taste-skill)
