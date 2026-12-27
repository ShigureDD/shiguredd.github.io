# Design System: ShigureDD's Blog

This file describes the visual language of this Docusaurus site in the format used by the `stitch-design-taste` skill. Use it as context when prompting Google Stitch or an AI coding agent for new pages, components, or a future redesign.

It is guidance only. The live styles in `src/css/custom.css` and the CSS modules under `src/components/` remain the source of truth. If this file and the CSS disagree, the CSS wins and this file should be updated.

Recommended dials for new work on this site:

| Dial | Value | Reason |
| --- | --- | --- |
| Density | 5 | A documentation site: readable line length first, no cramped dashboards. |
| Variance | 5 | Asymmetric home hero, conventional docs layout everywhere else. |
| Motion | 3 to 4 | Short entrance motion on the home page only, nothing on docs pages. |

Related files:

- `PRODUCT.md` covers what the site is and who it serves (產品原則).
- `SECURITY.md` covers who we defend against (我們要防誰).

## Design principles (設計原則)

The numbered sections below are the detail. These rules decide the cases they do not cover.

1. **Content first, decoration last.** Text and code must be easy to read before anything else is added. Docs pages keep the standard Docusaurus layout.
2. **One accent per theme.** Blue marks links, focus and primary actions. Status colours mean success, warning or danger and nothing else.
3. **Dark first, light second.** Dark is the default. Check every change in dark mode, then light mode.
4. **Borders, not shadows.** Surfaces are separated by 1px lines. Cards have no resting shadow in dark mode.
5. **Still by default.** Motion beyond hover and focus feedback appears only on the home page. It animates `transform` and `opacity` and respects `prefers-reduced-motion`.
6. **Both locales look native.** Font stacks keep the Traditional Chinese fallbacks so zh-Hant pages render well.
7. **Accessible without exceptions.** Focus styles stay visible and touch targets are at least 44px by 44px.
8. **The CSS wins.** If this file and the live CSS disagree, fix this file. Record known gaps under Known deviations instead of fixing them in an unrelated change.

## 1. Visual Theme & Atmosphere

A quiet engineering notebook. The default theme is dark, a cool graphite canvas with raised panels that read like terminal windows and code reviews. The light theme is "drafting paper": an off-white sheet with crisp grey hairlines, ink-dark text and a pale blue reading path rail. Both themes share one restrained blue accent, used for links, focus rings and primary buttons, and little else. Surfaces are separated by 1px borders rather than shadows. The mood is calm, technical and trustworthy: content first, decoration last.

Dark is the default (`defaultMode: 'dark'`) and the site does not follow the operating system preference, so every new design must be checked in dark mode first and light mode second.

## 2. Color Palette & Roles

### Dark theme (default, "graphite")

- **Graphite Canvas** (#0e1116): page background, navbar and docs sidebar.
- **Slate Surface** (#161b22): cards, panels and fenced code blocks.
- **Raised Console** (#1c2330): inline code.
- **Night Footer** (#0b0e13): footer background.
- **Soft Ink** (#e6edf3): body text.
- **Bright Heading** (#f0f6fc): headings.
- **Muted Fog** (#9aa4b2): secondary text, metadata, captions.
- **Hairline Rule** (#262d38): borders and dividers.
- **Hover Rule** (#333c4a): border colour on hover.
- **Signal Blue** (#4d9fff): the single accent. Links, focus rings, primary buttons. The dark reading path rail uses Hairline Rule with Muted Fog marker rings, not the accent.
- **Signal Blue Hover** (#79b8ff): link hover.
- **Accent Ink** (#0e1116): text placed on a Signal Blue fill.
- Status only: success #3fb950, warning #d29922, danger #f85149.

### Light theme ("drafting paper")

- **Drafting Paper** (#f6f7f9): page background and docs sidebar.
- **Clean Sheet** (#ffffff): navbar, cards, panels and fenced code blocks.
- **Pale Panel** (#eef1f4): inline code, the footer and dropdown hover.
- **Carbon Ink** (#1f2328): body text.
- **Deep Heading** (#0e1116): headings.
- **Pencil Grey** (#57606a): secondary text.
- **Grid Line** (#d8dee4): borders and dividers.
- **Hover Line** (#8c959f): border colour on hover.
- **Drafting Blue** (#0969da): the single accent.
- **Drafting Blue Hover** (#0550ae): link hover.
- **Drafting Blue Pressed** (#0860c4): primary button hover (Infima `--ifm-color-primary-dark`).
- **Rail Tint** (#afccf0): the reading path rail (light theme only), with white markers ringed in Drafting Blue.
- Status only: success #1a7f37, warning #9a6700, danger #cf222e.

Rules:

- One accent per theme. Do not add a second brand colour.
- Status colours appear only in admonitions, badges and diagrams that mean success, warning or danger.
- Never use pure black (#000000). The darkest solid surface is Night Footer (#0b0e13); overlays such as the search modal scrim may be darker but stay translucent.
- No purple, no neon gradients, no glow backgrounds.

## 3. Typography Rules

- **Headings:** Space Grotesk, weights 500 to 700, letter-spacing -0.01em. The home page name uses -0.03em, line-height 1.02 and `clamp(2.5rem, 1.6rem + 3vw, 4rem)`.
- **Body:** IBM Plex Sans, weights 400 to 700, line-height 1.7 on docs and blog pages. The home page uses Space Grotesk for all text, at line-height 1.6.
- **Mono:** JetBrains Mono for code, file paths, commands and small technical labels.
- **Traditional Chinese fallbacks:** PingFang TC, Microsoft JhengHei, Noto Sans TC. The docs and blog stacks include these so zh-Hant pages render with a native font; new stacks should keep them (the home page stack currently does not, see Known deviations).
- **Scale:** 0.875rem, 1rem, 1.125rem, 1.375rem, 1.75rem. New headings should use `clamp()` rather than fixed sizes.
- **Line length:** summaries are capped at 44ch; article text stays within the Docusaurus content column.
- Banned: Inter, generic system serif headings, all-caps paragraphs.

## 4. Component Stylings

- **Buttons (home page):** minimum height 44px, 1px Signal Blue border, radius 4px. Primary is filled with the accent and uses Accent Ink text. Secondary is an outline in the muted colour with a light accent tint on hover. No bounce.
- **Buttons (Infima, docs and blog):** radius 6px. The primary button lifts by 2px on hover (disabled when the user prefers reduced motion).
- **Text links:** accent colour with a 2px accent underline, offset 5px.
- **Focus:** 2px accent outline with a 2px to 3px offset on every interactive element. Never remove focus styles.
- **Cards:** radius 8px, 1px Hairline Rule (dark) or Grid Line (light) border, no shadow in dark mode. Light panels may use the very soft shadow `0 1px 3px rgba(31, 35, 40, 0.06)`. Hover lifts `.card` by 4px and `.feature-card` by 5px and darkens the border to the hover rule.
- **Code blocks:** fenced blocks use Slate Surface (dark) or Clean Sheet (light) as set in the Prism theme; inline code uses Raised Console (dark) or Pale Panel (light). JetBrains Mono, radius 8px for blocks and 4px for inline code, 1px border, no shadow.
- **Docs sidebar:** the active item uses a translucent accent tint, rgba(77, 159, 255, 0.10) in dark and rgba(9, 105, 218, 0.08) in light; hover uses a translucent ink tint.
- **Reading path panel (home):** a vertical rail with numbered steps, styled like an agent run log. Dark: Hairline Rule rail with Muted Fog marker rings. Light: Rail Tint rail with white markers ringed in Drafting Blue.
- **Radii:** 6px for panels, 4px for buttons, chips and inline code, 2px for thin bars and small marks.
- **Loading:** use skeleton blocks that match the final layout, never a generic spinner.
- **Icons and emoji:** no emoji in UI or content. Use simple line icons only when they add meaning.

## 5. Layout Principles

- Max container width 1440px; the home page wrapper is 1200px.
- Horizontal gutter `clamp(1.5rem, 4vw, 2.5rem)`.
- Home hero: a 12 column grid split 6 and 6, introduction on the left and the "agent run" reading path panel on the right. Keep it asymmetric; do not centre the hero.
- Breakpoints follow Docusaurus: 996px (sidebar collapses, hero stacks) and 767px (single column, tighter spacing).
- Full height sections use `min-height: 100dvh`, not `100vh`.
- Avoid rows of three identical cards. Prefer a 2 column split, a list with metadata, or cards of different widths.
- Touch targets are at least 44px by 44px.
- Docs pages keep the standard Docusaurus three column layout (sidebar, content, table of contents). Do not restyle it into a marketing layout.

## 6. Motion & Interaction

- Easing `cubic-bezier(0.16, 1, 0.3, 1)`. Durations 0.15s for hover and 0.3s for entrances. Stagger 0.09s between items.
- Existing keyframes: `rise`, `land`, `pop`, `draw` and `grow`. All animate `transform` and `opacity` only.
- All entrance motion is wrapped in `@media (prefers-reduced-motion: no-preference)`. Users who prefer reduced motion see the final state immediately.
- Motion is limited to the home page. Docs and blog pages stay still apart from hover and focus feedback.
- No scroll jacking, no parallax, no auto playing carousels.

## 7. Anti-Patterns (Banned)

- Purple or neon accents, gradient text, glowing blobs.
- Pure black backgrounds or pure white text on dark mode.
- Inter or a generic serif for headings.
- Emoji in headings, buttons or navigation.
- A centred hero with a large gradient headline.
- Three equal feature cards in a row.
- Generic AI copy such as "Unleash", "Elevate", "Seamless" or "Next generation".
- Spinners instead of skeleton loaders.
- Animating `width`, `height`, `top` or `left`.
- Fixed pixel heading sizes that ignore `clamp()`.

## Known deviations from the taste rules

The current site does not meet every rule above. These are recorded here so a future redesign can decide whether to fix them; they are not bugs to fix in an unrelated change.

- **Accent saturation:** the skill asks for an accent below 80% saturation. Drafting Blue (#0969da) is about 92% and Signal Blue (#4d9fff) is 100% in HSL. A calmer option would lower saturation while keeping contrast above WCAG AA.
- **Primary button glow:** `.button--primary` adds an accent coloured `box-shadow` on hover. The taste rules prefer a border or fill change without glow.
- **Card hover shadow:** `.card:hover` and `.feature-card:hover` add `box-shadow: 0 8px 25px rgba(0, 0, 0, 0.1)` in both themes, so dark mode cards gain a shadow on hover. Borders alone would match the no shadow rule.
- **Broad transitions:** `.button` and `.card` in `custom.css` use `transition: all 0.2s ease-in-out` instead of the site easing. Listing the exact properties (for example `color`, `border-color`, `transform`) is cheaper and avoids accidental animation.
- **Unused motion:** `custom.css` still defines `fadeIn` and `.animate-fade-in`, which do not respect `prefers-reduced-motion`.
- **Unused hero dot grid:** the light `.hero--primary` rule draws a 20px dot grid, but the home page does not use that Infima hero, so the grid never shows.
- **Home font stack:** the home page `--sans` stack is Space Grotesk with system fallbacks only. It has no PingFang TC, Microsoft JhengHei or Noto Sans TC, so zh-Hant home text falls back to whatever the system picks.
- **Two calls to action:** the home hero has a primary and a secondary button. This is kept on purpose, but the taste rules prefer a single primary action.
