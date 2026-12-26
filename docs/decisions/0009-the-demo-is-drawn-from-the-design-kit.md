# 9. The demo is drawn from the design kit, in its own palette

**Status:** accepted

**Note, 2026-12-20.** The demo page has changed since, in ways the words below do not show. The
answers in the live store and under "Try to break it" are now said on the page's status line,
design-kit's `StatusProvider`, and the callouts that show them are not live, so the browser tests
hold what the status line says and that a card has no live region of its own. The race's verdict is
still a live callout. The race's choices are choice fields, as the store's and the item's are, and
no toggle is left on the page. One button, "How it works", follows the page's lead in place of the
pills.

## Context

The demo kept its own copies of what the portfolio's design kit, `@jasonsdevspace/design-kit`, now
shares: the pre-paint theme script and the plugin that put it in each page, a palette of custom
properties, the base styles, the strip, the footer and the skip link, and the buttons, fields and
notices. ShelfLens and Game Table Tally draw the same pieces from the kit. Each copy drifted from
the kit as either changed, and a fix to one, such as a control's edge at 3 to 1 or a target's size,
landed in one place and not the other. The demo also had no spacing scale, and its disclosure
summaries and some links that stand alone were about 17 pixels tall.

## Options

**Where the kit comes from.** A workspace link to the kit's checkout, a `next` release, or a stable
release from npm at a pinned version.

**Whose colors.** The kit's palette as it is, or the demo's palette set on the kit's color roles.

**How much moves.** Only the chrome, or every piece the kit has, with the demo keeping only what
the kit does not draw.

## Decision

**A stable release from npm, pinned exactly in `demo/package.json`.** A release of the kit never
changes the demo without a pull request here, and Dependabot raises the pin as it does any other.

**The kit's theme script, named in the policy by the kit's hash.** The kit's Vite plugin puts its
script in both pages, and `demo/src/page-policy.ts` names it in each page's Content Security
Policy by `themeScriptHash`, read from the installed version. The demo's `theme.js` and its own
plugin are gone, so the page and the portfolio can never disagree about the theme.

**The demo's palette on the kit's roles.** The demo sets `--dk-bg`, `--dk-fg`, `--dk-control`,
`--dk-accent` and the other color roles from its own colors, in both themes, so every kit piece
draws in the demo's look. The reserved, held and free colors and the chart's series stay the
demo's own.

**Every piece the kit has.** What moved to the kit:

- The tokens and the base styles: type, spacing, the focus ring and reduced motion.
- The strip, the footer and the skip link on both pages, from the kit's React components on the
  demo page and as the kit's markup on the explainer.
- The page's layout, its lead and the links under it, as the kit's content page and pills.
- Buttons, toggles and off buttons, with an unavailable button marked `aria-disabled` so the
  keyboard still reaches it.
- The quantity field, and the merchant and the product as the kit's choice fields, drawn as its
  cards, each product with the stock left as its figure.
- The notices, the race's verdict and the answers under "Try to break it", as the kit's callouts,
  live where the answer arrives after the page.
- The open orders and holds as the kit's rows, the panels, the stacks and the group of attempts.
- The ledger's table and the benchmark's numbers as the kit's table in a frame that scrolls, and
  what the store returned as the kit's code block.
- The explainer's layout, its header, its numbered sections and its steps.
- The build's browser target, which is the kit's floor, so the minifier leaves each
  `light-dark()` as it is.

What stayed the demo's: the palette, the race's lanes and its step, the stock breakdown's bar and
figures, the ledger's colors for a unit taken and given back, and the charts.

**Amended, 2026-12-26, with design-kit 0.9.22.** Every page's footer ends on design-kit's theme
switch. A theme chosen on the portfolio is saved for the whole address, so these pages drew it with
nothing on them to change it. It sits in the footer rather than the strip at the top, since a
visitor sets a theme once or twice and the top of the page is for what the demo shows. The demo's
page gives the switch to `DemoFooter`. The explainer and the not-found page each hold a comment last
in the footer, which `demo/src/theme-switch.ts` fills with the same component as the page is built.
The other way was the switch's markup written into both and held to the component by a test, which
leaves two copies to edit at each release. The build fails on a footer without the comment, with
two, or with it anywhere but last. The not-found page has the switch too, and so runs a script where
it ran none, which [record 8](0008-visits-are-counted-by-path.md) covers. The switch adds about 2.5
KB of script to the demo's page and about 4 KB to the explainer, inside the Lighthouse budgets.

## Consequences

- The demo no longer keeps a stylesheet for anything the kit draws. Its own sheet holds its palette
  and the pieces above, every size in it one of the kit's.
- The kit's React modules open with a `"use client"` directive for apps built with React server
  components, which the bundler warns it may not keep. A Vite build has no server components, so
  dropping it changes nothing, and the build's check on warnings lets that one through for that
  directive in the kit's own files alone.
- The strip's first link now reads "Jason Poteet" and leads to the portfolio, as on every demo
  drawn from the kit.
- The footer is the kit's line of links, then what the site counts of a visit and a link to the
  portfolio's privacy notice, which covers the demo, then the theme switch. It leaves whose work
  this is to the strip.
- The page's column is the kit's, wider than the demo's was, and its prose holds to the kit's
  measure.
- What the store returned sits inside its callout in the demo's reports, since the kit holds a
  disclosure's summary to its target there too. Under "Try to break it" the callout is live, so it
  sits in the callout's detail, inside its box but outside the message a screen reader reads, where
  opening it reads nothing again.
- Adding the kit's components added about 3 KB of gzipped script and 11 KB of gzipped style, inside
  the Lighthouse budgets.

## How it is tested

- A unit test renders the kit's strip, footer and skip link for the explainer and holds the
  explainer's hand-written markup to the same words, lines, classes on each line and links, and
  holds both pages to asking for the kit's theme script in their head.
- A browser test walks every page the demo serves, found in the build, and holds each footer to its
  line of links, then the notice and its link to the portfolio's privacy notice, then the theme
  switch.
- A unit test fills the switch's place in both hand-written pages and refuses a place that is
  missing, doubled, not last or outside the footer. A browser test finds a saved theme shown on each
  page and a choice made there saved, and each hand-written footer as tall before the switch is
  attached as after.
- A unit test lets the kit's `"use client"` warning through and fails the build on the same
  directive from another package or the demo's own code, and on another directive from the kit.
- The browser tests hold every button's, field's and accent link's edge to 3 to 1 in both themes,
  an off button to its own colors, the focus ring to the accent, every summary and standalone link
  to a target at least 24 pixels tall, and both pages to the policy that names the kit's script.
- A browser test holds the live region of the rules panel's answer to its message alone, with what
  the store returned in the same callout's detail.
- axe and Lighthouse audit both pages as before.
