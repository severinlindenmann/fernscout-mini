---
version: alpha
name: severin.io
description: Personal brand of Severin Lindenmann, Data & AI engineer in Zürich. Calm, plain, technical; one brick-red accent; system fonts; automatic dark mode.
guide: https://severin.io/branding/
brandVersion: 1.1.0
updated: 2026-11-28
files:
  css: https://severin.io/branding/brand.css
  tokens: https://severin.io/branding/tokens.json
  icons: https://severin.io/branding/icons.svg
  logos: https://severin.io/branding/logo/
  templates: [https://severin.io/branding/templates/visual.html, https://severin.io/branding/templates/slide.html, https://severin.io/branding/templates/page.html]
colors:
  primary: "#d13b2e"
  on-primary: "#ffffff"
  light:
    paper: "#ffffff"
    surface: "#fafbfc"
    surface-2: "#f1f3f5"
    line: "#e6e8ec"
    line-strong: "#cfd3d9"
    ink: "#16181d"
    stone: "#626772"
    stone-faint: "#7a808b"
    brick: "#d13b2e"
    brick-strong: "#b32e22"
    on-brick: "#ffffff"
    brick-soft: "rgba(209, 59, 46, 0.09)"
    signal-blue: "#256abf"
    ok: "#1f8a5b"
    warn: "#b5541a"
  dark:
    paper: "#0f1115"
    surface: "#161920"
    surface-2: "#1d2128"
    line: "#23262d"
    line-strong: "#353a43"
    ink: "#e9ecf1"
    stone: "#969ca8"
    stone-faint: "#7f8591"
    brick: "#ff6b5a"
    brick-strong: "#ff8576"
    on-brick: "#16181d"
    brick-soft: "rgba(255, 107, 90, 0.12)"
    signal-blue: "#6d9fd8"
    ok: "#4cc38a"
    warn: "#f07a2e"
typography:
  display: { fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, Segoe UI, Roboto, Helvetica, Arial, sans-serif", fontSize: 36px, fontWeight: 700, lineHeight: 1.15, letterSpacing: -0.02em }
  visual-title: { fontFamily: "{typography.display.fontFamily}", fontSize: 46px, fontWeight: 700, lineHeight: 1.12, letterSpacing: -0.02em }
  h2: { fontFamily: "{typography.display.fontFamily}", fontSize: 21px, fontWeight: 700, lineHeight: 1.3, letterSpacing: -0.01em }
  h3: { fontFamily: "{typography.display.fontFamily}", fontSize: 17px, fontWeight: 700, lineHeight: 1.35 }
  lead: { fontFamily: "{typography.display.fontFamily}", fontSize: 18px, fontWeight: 400, lineHeight: 1.55 }
  body: { fontFamily: "{typography.display.fontFamily}", fontSize: 16px, fontWeight: 400, lineHeight: 1.6 }
  small: { fontFamily: "{typography.display.fontFamily}", fontSize: 13px, fontWeight: 400, lineHeight: 1.5 }
  label: { fontFamily: "{typography.display.fontFamily}", fontSize: 13px, fontWeight: 600, letterSpacing: 0.09em }
  eyebrow: { fontFamily: "{typography.display.fontFamily}", fontSize: 12px, fontWeight: 600, letterSpacing: 0.1em }
  tag: { fontFamily: "{typography.display.fontFamily}", fontSize: 11px, fontWeight: 700, letterSpacing: 0.06em }
  mono: { fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace", fontSize: 14px }
rounded: { xs: 4px, sm: 6px, md: 8px, lg: 10px, pill: 999px }
spacing: { 1: 4px, 2: 8px, 3: 12px, 4: 16px, 5: 20px, 6: 24px, 8: 32px, 11: 44px, 14: 56px, column: 780px }
motion:
  rise: { duration: 600ms, timingFunction: "cubic-bezier(0.16, 1, 0.3, 1)" }
components:
  button-primary: { backgroundColor: "{colors.light.brick}", textColor: "{colors.light.on-brick}", rounded: "{rounded.md}", padding: 7px 14px }
  button-primary-hover: { backgroundColor: "{colors.light.brick-strong}" }
  button-ghost: { backgroundColor: transparent, textColor: "{colors.light.ink}", rounded: "{rounded.md}", padding: 7px 14px }
  button-ghost-hover: { textColor: "{colors.light.brick}" }
  tag-accent: { backgroundColor: "{colors.light.brick}", textColor: "{colors.light.on-brick}", typography: "{typography.tag}", rounded: "{rounded.pill}" }
  tag-ink: { backgroundColor: "{colors.light.ink}", textColor: "{colors.light.paper}", typography: "{typography.tag}", rounded: "{rounded.pill}" }
  card: { backgroundColor: "{colors.light.surface}", rounded: "{rounded.lg}", padding: 16px 18px }
  callout: { backgroundColor: "{colors.light.brick-soft}", rounded: "{rounded.md}", padding: 18px 20px }
  visual-frame: { backgroundColor: "{colors.light.paper}", textColor: "{colors.light.ink}", padding: 56px 64px 40px }
---

# severin.io brand

## Overview

**Who:** Severin Lindenmann, Data & AI engineer in Zürich, Databricks Champion.
**Positioning:** I build data platforms and take AI into production, with people in control of the agents.
**Audience:** engineering and data leads, teams that are starting with coding agents, clients and employers in Switzerland and the DACH region, and peers.
**Message pillars:** (1) Data platforms that last (Databricks, Azure). (2) AI in production, not in demos. (3) Humans in control of agents (orch, the AI factory).

**The look:** calm, plain and technical. One column, system fonts, Ink on Paper, one Brick-red accent used sparingly, automatic dark mode. It stands apart from the gradient-and-glow AI look on purpose.

**Personality: is / is not**
| Is | Is not | Sounds like | Never like |
|---|---|---|---|
| Clear | Simplistic | "An AI factory is a way of working in which agents do the work between a request and a verified result." | "AI factories: the future is here." |
| Grounded | Hyped | "Most teams are at level 2." | "Revolutionise your workflow!" |
| Precise | Pedantic | "90% (Shapiro, 2026)" | A wall of jargon or footnotes |
| Direct | Cold | "Answer usually within one or two days." | "Your request has been received." |

### For agents: make a visual or draft in this brand
When the owner says "make me a visual / slide / post image / draft with my branding guide":
1. Read this file to the end. Use the values above, never your own colours, fonts or radii.
2. Start from a template: `templates/visual.html` (social image or diagram), `templates/slide.html` (talks), `templates/page.html` (document, one-pager, landing draft). Link `https://severin.io/branding/brand.css` and put `class="sv"` on `<body>`.
3. Build with the `sv-*` components (Components section). Extra CSS is for layout only; colours come only from `var(--sv-…)`.
4. Write the words with the Voice rules. If the language is unclear, ask (German = Swiss spelling, "ss", never "ß").
5. Check against the checklist at the end.
6. Present it as a draft: a PNG at the target size, the HTML file, and two or three lines on your choices. If you cannot render, say so. Never publish, post or merge without the owner's OK.

Offline or not served from severin.io: inline the whole `brand.css` in a `<style>` tag, and copy each icon's `<symbol>` paths from `icons.svg` into an inline `<svg viewBox="0 0 24 24" class="sv-icon">`. A `<use>` that points to another domain or a `file://` sprite does not load.

## Colors

Light is the default; dark follows the system. `data-theme="dark"` or `"light"` on `<html>` or on any element forces one. In CSS, use the variable, not the hex value.

| Name | CSS variable | Light | Dark | Use |
|---|---|---|---|---|
| **Brick** | `--sv-accent` | #d13b2e | #ff6b5a | The brand colour: the one thing that matters, CTA, eyebrow, marker, sign-off |
| Brick strong | `--sv-accent-strong` | #b32e22 | #ff8576 | Hover/pressed |
| Brick soft | `--sv-accent-soft` | 9% Brick | 12% Brick | Callout and highlight fill |
| **Ink** | `--sv-text`, `--sv-ink` | #16181d | #e9ecf1 | Text; a solid Ink fill is the second emphasis ("today") |
| **Paper** | `--sv-bg` | #ffffff | #0f1115 | Background |
| Surface 1/2 | `--sv-surface`, `--sv-surface-2` | #fafbfc / #f1f3f5 | #161920 / #1d2128 | Cards, rows / quiet fills, bar tracks |
| Line / strong | `--sv-line`, `--sv-line-strong` | #e6e8ec / #cfd3d9 | #23262d / #353a43 | Hairlines / number rings, neutral bars |
| **Stone** | `--sv-muted` | #626772 | #969ca8 | Secondary text, labels, sources |
| Stone faint | `--sv-faint` | #7a808b | #7f8591 | Least important text, large sizes only |
| Signal Blue | `--sv-blue` | #256abf | #6d9fd8 | Data only: a real second category |
| OK / Warn | `--sv-ok`, `--sv-warn` | #1f8a5b / #b5541a | #4cc38a / #f07a2e | Status only |

Rules:
- **Emphasis order:** Brick (should happen / the key point) → Ink fill (is now) → Stone/grey (the rest) → dashed Brick outline (possible, not yet).
- Brick covers about 10% of a visual at most, with one Brick element per group. A visual with nothing to single out uses Brick only for the eyebrow and the sign-off.
- Example, a scale where most people are at one point and should move to another: the current point gets an Ink number and Ink tag ("Today · most teams"), the target gets the one Brick number and tag ("Next"), the possible-but-rare point gets the dashed ghost tag, everything else stays neutral.
- Equal items (three tips, four features) all stay neutral. Never colour them ink/ink/accent just for variety.
- Text on Brick uses `--sv-on-accent`. Brick is not an error colour; problems use Warn.
- No other hues. ALTYCA green and pink belong to the ALTYCA skin and never appear on severin.io.

## Typography

System fonts only, no web fonts. Sentence case for titles. UPPERCASE only for labels, eyebrows and tags. Tables and stats use tabular figures.

| Role | Size | Weight | Notes |
|---|---|---|---|
| Display / h1 | clamp(28px, 5vw, 36px) | 700 | lh 1.15, −0.02em, balanced |
| Visual title | 46px in fixed sizes (slide 68px, square/portrait 58px); responsive clamp(22px, 3.6vw, 36px) | 700 | −0.02em |
| h2 / h3 | 21px / 17px | 700 | |
| Lead / body | 18px / 16px | 400 | lh 1.55 / 1.6 |
| Small, source | 13px | 400 | Stone |
| Section label | 13px | 600 | caps, 0.09em, Stone, hairline below |
| Eyebrow | 12px | 600 | caps, 0.1em, Brick, parts joined with ` · ` |
| Tag | 11px | 700 | caps, 0.06em, pill |

Inside a fixed-size visual (`data-size`), brand.css raises the type for feeds. Nothing goes under 15px; do not shrink it back.

## Layout

- One column, max 780px, 20px side padding. Phones (≤620px) get a single column.
- Space scale: 4, 8, 12, 16, 20, 24, 32, 44, 56 px. Sections sit 44px apart. Cards have 16–18px padding. Grid gaps are 12–14px.
- Visuals always use the frame: head (eyebrow, title, one sub line), body, foot (source or context on the left, `severin.io` on the right). A fixed-size visual holds one title, its sub line, and at most 3–6 items. The body starts right under the head; leftover space goes to the bottom, never as a gap in the middle. In portrait and square, make the items fill the width and use a short description line per item.
- Sizes: `landscape` 1200×630 (link preview, LinkedIn), `square` 1080×1080, `portrait` 1080×1350 (feeds), `slide` 1920×1080.

## Elevation & Depth

Flat. No shadows, gradients, blur, glass or 3D. Depth comes only from Surface fills and 1px hairlines.

## Shapes

Radius: 4px for code, 6px small, 8px buttons, 10px cards, visuals and tables, pill for tags and chips, 22% for the SL mark. The only thick line is the 3px Brick edge.

**Signature devices.** These make the brand recognisable without its name:
1. **The red marker:** a small Brick dot (`.sv-marker`) marks "here, now, the one that matters". It appears on the timeline, the current step and the key row.
2. **The red edge:** a 3px Brick left border for the one key statement (`.sv-callout`, `.sv-quote`).
3. **The middle-dot line:** eyebrows and meta lines read `Topic · Subtopic`.
4. **The sign-off:** `severin.io` in Brick, bold, at the bottom right of every visual.

## Motion & Micro-interaction

Everything is complete at rest. Motion only replays a 600ms rise on top of the visible final state (stagger with `--d`), and stops for `prefers-reduced-motion`. Nothing loops and nothing waits to appear. Hover: links and ghost buttons turn Brick.

## Voice & Content Strategy

- First person, short sentences, the answer first. One idea per paragraph.
- Concrete: numbers, names, dates. Every number has a source in the foot or a Sources list. A visual without data has no source line; the foot shows only short context (e.g. "From my work with coding agents").
- A title states the claim or asks the reader's question: "How autonomous is your engineering?"
- Two languages: German (de-CH, "ss") at `/`, English at `/en/`. Product names stay in English. Dates: "28 Nov 2026" / "28. Nov. 2026". Quotes: German «…», English “…”. Numbers: "90 %" (de) / "90%" (en).
- **Never use:** revolutionary, game-changing, cutting-edge, next-level, unlock, unleash, supercharge, seamless, leverage, synergy, empower, journey, delve, "in today's fast-paced world". No exclamation marks, no emoji in visuals.

| We say | We never say |
|---|---|
| I build data platforms on Databricks and Azure. | We leverage cutting-edge cloud synergies. |
| Most teams are at level 2. Level 4 is possible. | Supercharge your team with AI! |
| The agent plans, a person signs. | Fully autonomous, zero human effort. |

## Components

All in `brand.css`. Put `class="sv"` on the body. Live examples with HTML are at https://severin.io/branding/#components.

| Component | Markup | Use |
|---|---|---|
| Section label | `<p class="sv-label">` | Small heading with hairline |
| Eyebrow | `<p class="sv-eyebrow">Topic · Sub</p>` | Kicker above a title |
| Button | `<a class="sv-btn">`, `.sv-btn.is-ghost`, group in `.sv-btns` | One primary per view |
| Chip | `<span class="sv-chip"><svg class="sv-icon">…</svg>Python</span>` in `.sv-chips` | Facts, technologies |
| Tag | `.sv-tag` + `is-accent` / `is-ink` / `is-ghost` / `is-outline` | Status: next / today / possible / meta |
| Marker | `<span class="sv-marker"></span>` | The red dot for "here, now" |
| Card | `<div class="sv-card"><h3>…</h3><p>…</p></div>` in `.sv-grid` | Grouped content |
| Callout | `.sv-callout` (`is-quiet` for grey) | The answer first, key takeaway |
| Highlight | `.sv-highlight` > mark/img + `<div><strong>…</strong><span>…</span></div>` | One standout fact |
| Quote | `<blockquote class="sv-quote">… <cite>…</cite></blockquote>` | Pull quote |
| Stat | `.sv-stat` (`is-accent` on one only) `<b>90%</b><span>label</span>` in `.sv-stats` | Key numbers |
| Bar | `<div class="sv-bar is-accent" style="--v:72%"><span>Label</span><i></i><span>72%</span></div>` | Horizontal bar chart |
| Step row | `.sv-step` > `.sv-num` + `<strong>` + `<p>` (+ tag) in `.sv-steps` | Levels, processes |
| Number | `.sv-num` + `is-ink` / `is-accent` / `is-ghost` | Step markers |
| Timeline | `<ol class="sv-timeline"><li class="is-now"><small>2026</small><strong>…</strong><p>…</p></li></ol>` | Career, roadmap |
| Table | `<div class="sv-table"><table>…</table></div>` | Comparisons |
| Visual frame | `.sv-visual[data-size]` > `.sv-visual-head` (`.sv-eyebrow`, `.sv-visual-title`, `.sv-visual-sub`), `.sv-visual-body`, `.sv-visual-foot` (text + `.sv-brand`) | Every graphic |
| Icon | `<svg class="sv-icon"><use href="https://severin.io/branding/icons.svg#arrow-right"/></svg>` | 16/20/24px |

**Icons:** line icons on a 24px grid with a 1.75 stroke, round caps, no fill, `currentColor`. They appear in Ink or Stone, and in Brick only when the icon is the highlighted thing. Names: `pen list-check arrow-right arrow-left arrow-up-right chevron-right check x plus info alert mail link globe map-pin calendar clock user users agent spark ticket shield lock fingerprint database layers flow code terminal chart target file search eye bolt flag mountain sun moon github linkedin`. Other products' logos keep their own form, stay small, sit inside a chip, and are never recoloured.

**Logo:** the files are in `logo/`, outlined, so they look the same everywhere.
- `mark.svg`: the SL mark, Brick tile, white letters, the same on light and dark.
- `mark-mono.svg`: one colour.
- `wordmark.svg` / `wordmark-dark.svg`: mark plus name.
- `domain.svg`: the sign-off.

Clear space is half the mark's width. Minimum size is 16px. Never recolour, outline, rotate, stretch or decorate it, and never place it on a busy background. In HTML it can be built as `<span class="sv-mark">SL</span>`.

## Do's and Don'ts

Do:
- One Brick element per group; everything else Ink and Stone.
- Hairlines and Surface fills to separate, white space to group.
- A claim as the title, a source or context in the foot, the `severin.io` sign-off.
- Test light, dark and 390px width.

Don't:
- Add colours, gradients, shadows, glows, glass or 3D.
- Use web fonts, script fonts or Title Case.
- Fill large areas with Brick or use it as an error colour.
- Use stock photos, AI-generated people, clip art, emoji, or text on photos.
- Recolour, stretch or decorate the SL mark.

## Imagery

- **Portrait:** `https://severin.io/portrait.jpg`, always a round crop (`.sv-avatar`), never filtered, stretched or cut out.
- **Screenshots and diagrams:** real product screens only, inside a 10px-radius frame with a hairline. Provide a light and dark pair when the page has both. Crop to the point and don't add device mockups.
- **No stock or AI pictures.** When an idea needs a picture, draw it with the components (steps, bars, cards) and simple line pictograms in the icon style.

## Data visualisation

- One message per chart, stated in the title.
- Highlight one series in Brick and keep the rest in Line-strong/Surface-2. Add Signal Blue only for a real second category.
- Label directly at the bars or lines instead of a legend. Sort bars by value. Use hairline gridlines or none.
- Tabular figures, units in the label, source in the foot.

## Accessibility

- Contrast: Ink on Paper 17:1, Stone on Paper 5.7:1, Brick on Paper 4.8:1 and white on Brick 4.8:1 (AA). Dark: Stone 6.9:1, Brick 6.8:1. Stone faint (4:1) is for large or unimportant text only.
- Visible focus: a 2px Brick outline. Never use colour alone to carry meaning; pair it with a tag or word.
- Images have alt text. Visuals keep real HTML text where possible. Motion respects reduced-motion.

## Reusable content

Use these exactly; don't invent other names or numbers.
- **The six levels of AI-assisted engineering** (Dan Shapiro, "The Five Levels", Jan 2026; with L0 there are six; the names stay English in German too). Shapiro estimates 90% of AI-native developers work at L2.
  - L0 Spicy autocomplete: AI as a better search. I write the code myself.
  - L1 Coding intern: AI writes boilerplate. I review every line right away.
  - L2 Junior developer: pair programming; we trade control, I read along live. Tag: "Today · most teams are here" / «Heute · die meisten Teams».
  - L3 Developer: AI writes most of it. I review everything and I am the bottleneck.
  - L4 Engineering team: AI runs on its own for hours. I check results, not every step. Tag: "Next · where you should be" / «Als Nächstes · hier solltest du hin».
  - L5 Dark software factory: I steer goals and the system. The AI builds, tests and ships. Tag: "Possible · already running" / «Möglich · läuft schon».
  - German descriptions: translate these lines plainly; the full German text is at https://severin.io/posts/ai-factory/
- **orch core:** every task is a ticket; agents work between three gates; a person signs each gate in a physical way (fingerprint or phone).
- Contact: hello@severin.io · linkedin.com/in/severin-lindenmann · github.com/severinlindenmann

## Applications

- **LinkedIn post / link preview:** `templates/visual.html`, `landscape`. Examples: https://severin.io/branding/examples/linkedin-post.png, https://severin.io/branding/examples/portrait-de.png (both made by agents from this file)
- **Feed image:** the same template with `portrait` or `square`.
- **Talk slide:** `templates/slide.html` (1920×1080). Title slide with the wordmark, then one claim per slide.
- **One-pager, document, landing draft:** `templates/page.html`.
- **Next to ALTYCA:** on severin.io, use the severin look only. ALTYCA work uses the ALTYCA design system; don't mix the two in one visual.

## Checklist before presenting a draft

- [ ] Only `--sv-*` colours; Brick once per group, about 10% of the area at most.
- [ ] System fonts; sizes from the type table; nothing under 15px in fixed sizes.
- [ ] The title states one claim; eyebrow joined with ` · `; source or context in the foot; `severin.io` at the bottom right.
- [ ] Right in light and dark, and at 390px or its fixed size.
- [ ] Contrast of at least 4.5:1 for text.
- [ ] No banned words, no emoji, correct language and spelling.
- [ ] Delivered as a draft: PNG + HTML + two or three lines on the choices.

## Changelog

- **1.1.0 (28 Nov 2026):** brand core (positioning, audience, pillars, is/is-not traits), named colours, signature devices and `.sv-marker`, outlined logo files, voice lists, Imagery, Data visualisation, Accessibility, Applications, slide template, DESIGN.md format and DTCG tokens.
- **1.0.0 (28 Nov 2026):** first guide, written from the live site.
