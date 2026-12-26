import { attachThemeSwitch } from '@jasonsdevspace/design-kit/controls';

/**
 * The not-found page's entry. It attaches the footer's theme switch and nothing else, and never
 * starts the visit counter, which would send the address the visitor typed.
 */
attachThemeSwitch(document.body);
