/**
 * Deactivation Module Test Helpers for Playwright
 *
 * Utilities for testing the Deactivation module functionality.
 * Includes plugin activation/deactivation helpers and survey interactions.
 */
import { expect } from '@playwright/test';
import { createRequire } from 'module';
import { join } from 'path';
// Resolve plugin directory from PLUGIN_DIR env var (set by playwright.config.mjs) or process.cwd()
const pluginDir = process.env.PLUGIN_DIR || process.cwd();
const requireFromPlugin = createRequire(join(pluginDir, 'package.json'));
const pluginHelpers = requireFromPlugin('./tests/playwright/helpers/index.js');
// destructure pluginHelpers
let { auth, wordpress, newfold, a11y, utils } = pluginHelpers;
// destructure wpCli from wordpress
const { wpCli } = wordpress;
const { fancyLog } = utils;
const clearInstallerQueues = newfold.clearInstallerQueues;

let cachedPluginSlug = null;
let cachedPluginSlugForId = null;

/**
 * Plugins list row for the brand plugin (data-plugin is the full plugin file path).
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginSlug - Installed plugin directory name from WP-CLI
 * @returns {import('@playwright/test').Locator} Plugin table row locator
 */
const getPluginRow = (page, pluginSlug) => {
  return page.locator(`tr[data-plugin^="${pluginSlug}/"]`);
};

/**
 * Get deactivation link for plugin
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginSlug - Installed plugin directory name from WP-CLI
 * @returns {import('@playwright/test').Locator} Deactivation link locator
 */
const getDeactivationLink = (page, pluginSlug) => {
  return getPluginRow(page, pluginSlug).locator('.deactivate a');
};

/**
 * Get activation link for plugin
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginSlug - Installed plugin directory name from WP-CLI
 * @returns {import('@playwright/test').Locator} Activation link locator
 */
const getActivationLink = (page, pluginSlug) => {
  return getPluginRow(page, pluginSlug).locator('.activate a');
};

/**
 * Trigger deactivation modal
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 */
const triggerDeactivationModal = async (page, pluginId) => {
  fancyLog('Clicking Deactivate link to Open Deactivation Modal');
  const pluginSlug = await getResolvedPluginSlug(pluginId);
  const deactivateLink = getDeactivationLink(page, pluginSlug);
  await deactivateLink.click();
};

/**
 * Best-effort confirmation that the plugins screen shows the plugin as inactive.
 *
 * Deactivation itself is asserted authoritatively via WP-CLI in
 * waitForDeactivationNavigation. This DOM check is advisory only and never fails
 * the test: a companion plugin installed earlier in the run (e.g. a WPForms
 * install) can redirect away from plugins.php or re-render the plugin row just
 * after it first paints, so a hard assertion against that DOM is inherently racy —
 * the intermittent CI failure mode for this suite. Confirm the Activate link when
 * the page is stably on the plugins list; skip silently otherwise.
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 */
const verifyPluginDeactivated = async (page, pluginId) => {
  fancyLog('Confirming plugin shows as inactive (best-effort)');
  // Advisory only: this must never fail the test. The plugin row can be swapped
  // out by a companion redirect (and WP-CLI can hiccup) between landing here and
  // this check — the server-truth WP-CLI assertion in waitForDeactivationNavigation
  // has already decided the outcome. Wrap the whole body, not just the locator
  // wait, so page.url()/getResolvedPluginSlug cannot throw past it either.
  try {
    if (!page.url().includes('/plugins.php')) {
      return;
    }
    const pluginSlug = await getResolvedPluginSlug(pluginId);
    await getActivationLink(page, pluginSlug).waitFor({
      state: 'visible',
      timeout: 5000,
    });
  } catch (error) {
    // Advisory only — deactivation is already confirmed via WP-CLI above. Log
    // rather than swallow silently, so a persistently unstable plugins screen
    // leaves a trail in the CI output without failing the test.
    fancyLog(
      `Advisory plugins-screen confirmation skipped: ${error?.message || error}`
    );
  }
};

/**
 * Verify plugin is active via wp-admin interface
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 */
const verifyPluginActive = async (page, pluginId) => {
  fancyLog('Verifying Plugin is Active');
  const pluginSlug = await getResolvedPluginSlug(pluginId);
  const deactivateLink = getDeactivationLink(page, pluginSlug);
  await expect(deactivateLink).toBeVisible({ timeout: 30000 });

  const activateLink = getActivationLink(page, pluginSlug);
  await expect(activateLink).not.toBeVisible();
};

/**
 * Activate plugin via wp-admin interface
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 */
const activatePlugin = async (page, pluginId) => {
  fancyLog('Clicking Activate Link to Activate Plugin');
  const pluginSlug = await getResolvedPluginSlug(pluginId);
  const activateLink = getActivationLink(page, pluginSlug);
  // Do not waitForURL(/plugins\.php/) here — the page is already on plugins.php,
  // so that waiter resolves immediately and races the activate redirect.
  await activateLink.click();
  await verifyPluginActive(page, pluginId);
};

/**
 * Resolve the installed plugin slug for a brand pluginId.
 *
 * Local wp-env mounts the checkout as `bluehost-wordpress-plugin`. CI rsyncs
 * into `$DIST/wp-plugin-bluehost` (github.repository basename), so a hardcoded
 * path silently fails `wp plugin activate` there. Once a prior test leaves the
 * plugin inactive, the next beforeEach cannot recover — which is how Skip
 * flakes cascade into Submit.
 *
 * @param {string} pluginId - Plugin ID (e.g. 'bluehost')
 * @returns {Promise<string>} WP-CLI plugin slug (directory name)
 */
const resolvePluginSlug = async (pluginId) => {
  const raw = await wpCli('plugin list --format=json --skip-plugins --skip-themes', {
    failOnNonZeroExit: true,
  });
  const plugins = JSON.parse(typeof raw === 'string' ? raw : '[]');
  const preferred = [
    `wp-plugin-${pluginId}`,
    `${pluginId}-wordpress-plugin`,
  ];
  const match =
    preferred
      .map((name) => plugins.find((plugin) => plugin.name === name))
      .find(Boolean) ||
    plugins.find(
      (plugin) =>
        plugin.name.includes(pluginId) ||
        plugin.name.includes(`wp-plugin-${pluginId}`)
    );

  if (!match) {
    throw new Error(
      `Could not resolve plugin slug for "${pluginId}". Installed: ${plugins
        .map((plugin) => plugin.name)
        .join(', ')}`
    );
  }

  return match.name;
};

/**
 * Cached WP-CLI slug for the current brand PLUGIN_ID (link ids use slug, not id).
 *
 * @param {string} pluginId - Plugin ID (e.g. 'bluehost', 'bigrock_in')
 * @returns {Promise<string>} WP-CLI plugin slug (directory name)
 */
const getResolvedPluginSlug = async (pluginId) => {
  if (cachedPluginSlugForId === pluginId && cachedPluginSlug) {
    return cachedPluginSlug;
  }
  cachedPluginSlug = await resolvePluginSlug(pluginId);
  cachedPluginSlugForId = pluginId;
  return cachedPluginSlug;
};

/**
 * Activate plugin via CLI
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 */
const activatePluginViaCLI = async (page, pluginId) => {
  fancyLog('Activating Plugin via CLI');
  const pluginSlug = await resolvePluginSlug(pluginId);
  // --skip-plugins: change active_plugins without bootstrapping a stack that may
  // currently be fataling (e.g. after a partial installer run).
  await wpCli(`plugin activate ${pluginSlug} --skip-plugins --skip-themes`, {
    failOnNonZeroExit: true,
  });
};

/**
 * Turn off first-run welcome screens of companion plugins.
 *
 * The brand plugin's installer can add WPForms during the run. WPForms then shows its
 * welcome/setup screen on the next wp-admin page load, which can be the plugins.php page
 * these tests assert on. Uses WPForms' own opt-out option; a no-op if WPForms is absent.
 */
const disableCompanionWelcomeScreens = async () => {
  await wpCli(
    `eval 'update_option( "wpforms_activation_redirect", true ); delete_transient( "wpforms_activation_redirect" );' --skip-plugins --skip-themes`,
    { failOnNonZeroExit: false }
  );
};

/**
 * Whether the plugin is active, read via WP-CLI (independent of what wp-admin renders).
 *
 * @param {string} pluginId - Plugin ID
 * @returns {Promise<boolean>} True when the brand plugin is active
 */
const isPluginActiveViaCLI = async (pluginId) => {
  const pluginSlug = await getResolvedPluginSlug(pluginId);
  const raw = await wpCli(
    'plugin list --status=active --field=name --skip-plugins --skip-themes',
    { failOnNonZeroExit: true }
  );
  const active = typeof raw === 'string' ? raw.split(/\s+/) : [];
  return active.includes(pluginSlug);
};

/**
 * Run a Skip/Submit action and wait until deactivation has finished.
 *
 * Skip/Submit set window.location.href to the deactivate URL, and WordPress redirects to
 * plugins.php?deactivate=true once the plugin is deactivated. A companion plugin added
 * earlier in the run (e.g. a WPForms install) can instead redirect to its own onboarding
 * screen, so the landing page is not guaranteed to be the plugins list.
 *
 * Deactivation is a server fact, so it is verified via WP-CLI rather than the plugins
 * screen: any assertion bound to the plugins.php DOM is inherently racy, because a companion
 * plugin can redirect away or re-render the plugin row after it first paints. That DOM
 * instability was the intermittent CI failure mode for this suite. The plugins screen is
 * then confirmed only on a best-effort basis.
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 * @param {() => Promise<void>} action - Click that starts deactivation
 */
const waitForDeactivationNavigation = async (page, pluginId, action) => {
  await action();

  // Let the deactivation navigation settle, but don't depend on where it lands —
  // plugins.php?deactivate=true normally, or a companion plugin's screen. A timeout
  // here is not fatal; the authoritative WP-CLI check below decides the outcome.
  // Kept well under the WP-CLI poll budget (and the 60s test timeout) so that, if
  // the navigation never fires, the poll's failure message still surfaces in time.
  await page
    .waitForURL(
      (url) =>
        url.searchParams.get('deactivate') === 'true' ||
        !url.pathname.endsWith('/plugins.php'),
      { timeout: 15000 }
    )
    .catch((error) => {
      fancyLog(
        `Deactivation navigation did not settle within 15s (${
          error?.message || error
        }); relying on the WP-CLI check`
      );
    });

  // Authoritative check: poll WP-CLI until WordPress reports the plugin inactive.
  // Independent of what wp-admin renders, so a mid-navigation page or a companion
  // redirect cannot make it flake. Widened poll intervals keep this from booting a
  // WP-CLI process every ~100ms while the deactivation round-trip completes.
  await expect
    .poll(
      async () => {
        try {
          return await isPluginActiveViaCLI(pluginId);
        } catch (error) {
          // A transient WP-CLI error (busy container, brief WP error) must not
          // fail the assertion outright. Treat it as "still active" so the poll
          // keeps retrying until WP reports inactive or the timeout message fires.
          fancyLog(
            `WP-CLI deactivation check errored, will retry: ${
              error?.message || error
            }`
          );
          return true;
        }
      },
      {
        timeout: 30000,
        intervals: [500, 1000, 2000],
        message: `Plugin "${pluginId}" still active after Skip/Submit deactivation`,
      }
    )
    .toBe(false);
  fancyLog('Deactivation confirmed via WP-CLI');

  // Advisory DOM confirmation when we are stably on the plugins list.
  await verifyPluginDeactivated(page, pluginId);
};

export {
  // Plugin helpers (re-exported for convenience)
  auth,
  wordpress,
  newfold,
  a11y,
  utils,
  // module specific helpers
  getPluginRow,
  getDeactivationLink,
  getActivationLink,
  getResolvedPluginSlug,
  triggerDeactivationModal,
  verifyPluginDeactivated,
  verifyPluginActive,
  activatePlugin,
  activatePluginViaCLI,
  resolvePluginSlug,
  isPluginActiveViaCLI,
  disableCompanionWelcomeScreens,
  waitForDeactivationNavigation,
  clearInstallerQueues,
};
