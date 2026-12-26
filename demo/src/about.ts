import { attachThemeSwitch } from '@jasonsdevspace/design-kit/controls';

import { startAnalytics } from './analytics.js';

/**
 * The explainer's entry, which counts its visits the way the demo counts its own, and attaches the
 * footer's theme switch.
 */
startAnalytics();
attachThemeSwitch(document.body);
