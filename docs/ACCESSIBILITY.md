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
  order is placed and the store switched, "Write your own query" with rows, an error, a running query
  and a stopped one on show, and the page on how it works, each in Chromium at a desktop size and a
  phone size.
- **The not-found page.** axe audits it in the light theme and the dark one, at 1280 pixels wide,
  and at 320 at one and two times the text size, where it does not scroll sideways. Its skip link is
  held there too, the two links in its content are at least 24 pixels tall, and it is opened with
  script turned off.
- **Edges of controls.** Every button and text field that is not unavailable on both pages, and the
  link drawn as a button that opens the demo, holds its edge at 3 to 1 against what it sits on and
  against its own fill, in the light theme and the dark one. "Write your own query" is open there,
  first with rows on show and then with a query running. Where its fill is its edge, as on the
  accent button, the fill holds 3 to 1 against what it sits on. The skip link, shown only while it
  has focus, holds its focus ring at 3 to 1.
- **Unavailable buttons.** The "Next step" button in "Two shoppers, one item", when unavailable, is
  drawn at full strength rather than faded, with its label at 4.5 to 1 against what it sits on, in
  both themes.
- **Keyboard.** On both pages the first stop is a link that skips to the content and moves focus
  there. On the demo page, the first stops the keyboard reaches, from the skip link through the
  strip and the page's own links to the buttons of "Two shoppers, one item", each show a solid focus
  ring in the accent color.
- **A query of the visitor's own.** Each way a query can end is announced once, without the rows it
  found: rows, no rows, a change, an error, a stop by time or by press, and a copy that failed or
  could not be used. Where the store has changed since the copy was made, that announcement says so
  too, and the button that resets the copy is described by it. A run leaves focus where it was, and
  when the button that stops a query goes away under focus, focus moves to "Run it".
- **Target size.** Every disclosure summary on the demo page, with an order placed and with rows and
  then an error in "Write your own query", the link drawn as a button on each page and the link in
  the header of the page on how it works are measured at 24 pixels tall or more. Lighthouse checks
  the size and spacing of every other target that shows on both pages.
- **Reflow.** The page on how it works does not scroll sideways at a desktop size or a phone size.
  At 320 and 390 pixels wide, at one and two times the text size, nothing on either page reaches
  past the screen, on the demo page before and after it has been used, a query of the visitor's own
  included. A wide table or block of code scrolls sideways in a box of its own. A chart's words
  there are at least 10 pixels tall, and at least 14 at twice the text size.
- **A point's numbers.** Pointing at or tapping a chart shows that point's numbers on a line between
  the legend and the plot. At 320, 390 and 1280 pixels wide, at one and two times the text size,
  they cover no part of the chart and move nothing on the page. The tests point, and never tap.
- **Text spacing.** Where charts sit side by side, each legend stays right under its title's words
  with the text spacing WCAG asks a page to bear. No other test sets that spacing.
- **Lighthouse.** Both pages score a hundred for accessibility.

## Where it works

The pages are built for design-kit's browser floor, the build target in `demo/vite.config.ts`, and
the demo needs WebAssembly, since Postgres runs in the page as WebAssembly. Every page follows the
system's light or dark setting unless the visitor has chosen a theme, in the footer here or
elsewhere on jasonsdevspace.com.

## Known limitations

- The browser tests and Lighthouse run only in Chromium, so other browsers are covered by the build
  target alone, not by a test here.
- On the demo page and the page on how it works, axe and the focus ring check run in the light theme
  alone. In the dark theme, tests hold the edges of controls on both pages and the unavailable "Next
  step" button's label, and no test holds the contrast of the rest of the text. The not-found page
  is audited in both themes.
- Postgres starts on the page's main thread once its files arrive, so the page can be slow to answer
  a key press or a tap while it does, and the live part of the demo appears only once it has
  started.
- Nothing announces that the database has started. A visitor whose focus was on the loading card is
  moved to the store that replaces it, and anyone else comes to the store by reading on.
- A cart in the live store lasts one minute, and nothing on the page extends it. A screen reader is
  not told when it runs out, which shows only in the cart's own row.
- No test runs a screen reader. The browser tests check what one works from instead: the names,
  roles and states of the controls, and the words that reach the page's live regions.
- The criteria a tool cannot judge, such as whether a heading describes its section or a link's
  words say where it leads, are held by no test here.
- A chart's points answer to a pointer and not to the keyboard. The chart's own label gives a screen
  reader every number on it and the shoppers each belongs to, so the line that shows one point's
  numbers is left out for one, and "Show the numbers" opens the same figures as a table for
  everyone.
- On a phone at twice the text size, a chart's words are larger than at the usual size but smaller
  than the words around them. "Show the numbers", right under the charts, opens a table of the same
  figures at the visitor's size.
- No test here runs the pages in forced colors, where the system draws its own colors.

## Reporting a barrier

If something on the demo page or the page on how it works is hard or impossible to use, open an
issue with the
[bug template](https://github.com/jasonsdevspace/inventory-reservations/issues/new?template=3-bug.md).
Say what you were trying to do and on which page, and under "Where" the browser and any assistive
technology you use. The acceptance criteria and the size are for whoever fixes it, and can be left
empty. A maintainer adds the accessibility label, and it is handled as a bug. A barrier that is
also a security issue goes to the [security policy](../.github/SECURITY.md) instead.
