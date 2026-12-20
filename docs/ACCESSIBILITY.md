# Accessibility

The service in this repository is an API with nothing to use in a browser, so this statement
covers its demo page at
[jasonsdevspace.com/inventory-reservations](https://jasonsdevspace.com/inventory-reservations/) and
the page beside it on how it works. Both are built to meet the Web Content Accessibility
Guidelines, WCAG 2.2, at level AA, and so is the not-found page, shown at an address that
doesn't exist.

## How it is checked

Each of these runs in CI on every pull request, against the demo built as it is published, and a
finding fails the pull request.

- **Automated audits.** axe audits the demo page once Postgres has started in it, again after an
  order is placed and the merchant switched, and the page on how it works, each in Chromium at a
  desktop size and a phone size.
- **The not-found page.** axe audits it in the light theme and the dark one, at 1280 pixels wide, and
  at 320 at one and two times the text size, where it does not scroll sideways. Its skip link, its
  links and their size are held there too, and it is opened with script turned off.
- **Edges of controls.** Every button and text field that is not unavailable on both pages, and the
  link drawn as a button that opens the demo, holds its edge at 3 to 1 against what it sits on and
  against its own fill, in the light theme and the dark one. Where its fill is its edge, as on the
  accent button, the fill holds 3 to 1 against what it sits on. The skip link, shown only while it
  has focus, holds its focus ring at 3 to 1.
- **Unavailable buttons.** The "Next step" button in "Two buyers, one unit", when unavailable, is
  drawn at full strength rather than faded, with its label at 4.5 to 1 against what it sits on, in
  both themes.
- **Keyboard.** On both pages the first stop is a link that skips to the content and moves focus
  there. On the demo page, the first stops the keyboard reaches, from the skip link through the
  strip and the page's own links to the buttons of "Two buyers, one unit", each show a solid focus
  ring in the accent color.
- **Target size.** Every disclosure summary on the demo page and every link that stands alone on
  both pages is at least 24 pixels tall.
- **Reflow.** The page on how it works does not scroll sideways at a desktop size or a phone size.
  At 320 and 390 pixels wide, at one and two times the text size, nothing on either page reaches
  past the screen, on the demo page before and after it has been used. A chart's words there are
  at least 10 pixels tall, and at least 14 at twice the text size.
- **A point's numbers.** Pointing at or tapping a chart shows that point's numbers on a line between
  the legend and the plot. At 320, 390 and 1280 pixels wide, at one and two times the text size,
  they cover no part of the chart and move nothing on the page.
  Where charts sit side by side, each legend stays right under its title's words, with the text
  spacing WCAG asks for too.
- **Lighthouse.** Both pages score a hundred for accessibility.

## Where it works

The pages are built for design-kit's browser floor, the build target in `demo/vite.config.ts`, and
the demo needs WebAssembly, since Postgres runs in the page as WebAssembly. Every page follows the
system's light or dark setting unless the visitor has chosen a theme on jasonsdevspace.com.

## Known limitations

- The browser tests and Lighthouse run only in Chromium, so other browsers are covered by the build
  target alone, not by a test here.
- The full audits and the focus ring check run in the light theme. The dark theme is held by the
  checks on the edges of controls and on unavailable buttons.
- Postgres starts on the page's main thread once the page has painted, so for a few seconds the
  page can be slow to answer a key press or a tap, and the live part of the demo appears only once
  it has started.
- No test runs a screen reader. What one would announce is checked through the names, roles and
  states the browser tests find each control by.
- The criteria a tool cannot judge, such as whether a heading describes its section or a link's
  words say where it leads, are held by no test here.
- A chart's points answer to a pointer and not to the keyboard. The chart's own label gives a screen
  reader every number on it and the buyers each belongs to, so the line that shows one point's
  numbers is left out for one, and "Show the numbers" opens the same figures as a table for
  everyone.
- On a phone at twice the text size, a chart's words are larger than at the usual size but smaller
  than the words around them. "Show the numbers", right under the charts, opens a table of the same
  figures at the visitor's size.
- No test here runs the pages in forced colors, where the system draws its own colors.
- In "Two buyers, one unit", the result at the last step is not announced to a screen reader, and
  focus can be lost on that step
  ([#49](https://github.com/jasonsdevspace/inventory-reservations/issues/49)).
- Under "Try to break it", each answer's live region is on the page before the first try, but
  pressing again produces the same words, so a repeat is not announced
  ([#51](https://github.com/jasonsdevspace/inventory-reservations/issues/51)).

## Reporting a barrier

If something on the demo page or the page on how it works is hard or impossible to use, open an
issue with the
[bug template](https://github.com/jasonsdevspace/inventory-reservations/issues/new?template=3-bug.md).
Say what you were trying to do and on which page, and under "Where" the browser and any assistive
technology you use. The acceptance criteria and the size are for whoever fixes it, and can be left
empty. A maintainer adds the accessibility label, and it is handled as a bug. A barrier that is
also a security issue goes to the [security policy](../.github/SECURITY.md) instead.
