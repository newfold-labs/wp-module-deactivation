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
 * Verify plugin is deactivated via wp-admin interface
 *
 * Assert the Activate link is present first. Checking only that Deactivate is
 * missing also matches a blank/loading plugins page mid-navigation after Skip
 * or Submit redirects via window.location.href — the intermittent CI failure
 * mode for this suite.
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 */
const verifyPluginDeactivated = async (page, pluginId) => {
  fancyLog('Verifying Plugin is Not Active');
  const pluginSlug = await getResolvedPluginSlug(pluginId);
  const activateLink = getActivationLink(page, pluginSlug);
  // Deactivation is a full plugins.php round-trip (including flush_rewrite_rules
  // in on_deactivate). Allow the same budget as a test-level action, not the
  // default 5s expect timeout.
  await expect(activateLink).toBeVisible({ timeout: 30000 });

  const deactivateLink = getDeactivationLink(page, pluginSlug);
  await expect(deactivateLink).not.toBeVisible();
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
 * plugins.php?deactivate=true once the plugin is deactivated. Wait for that URL (or for any
 * other page, if a plugin redirected away). Waiting for the modal to disappear is not enough,
 * and a plain waitForURL(/plugins.php/) would resolve right away because the test starts on
 * plugins.php; the deactivate=true query cannot match the starting URL.
 *
 * Then check the plugins list. If another plugin's onboarding screen replaced it (seen in CI
 * with the WPForms setup wizard), confirm the plugin state with WP-CLI instead.
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 * @param {() => Promise<void>} action - Click that starts deactivation
 */
const waitForDeactivationNavigation = async (page, pluginId, action) => {
  await action();
  await page.waitForURL(
    (url) =>
      url.searchParams.get('deactivate') === 'true' ||
      !url.pathname.endsWith('/plugins.php'),
    { timeout: 30000 }
  );

  const onPluginsList =
    page.url().includes('/plugins.php') &&
    (await page.locator('#the-list').isVisible().catch(() => false));
  if (onPluginsList) {
    await verifyPluginDeactivated(page, pluginId);
    return;
  }

  fancyLog(
    `Plugins list not shown after deactivation (at ${page.url()}); verifying via WP-CLI`
  );
  expect(await isPluginActiveViaCLI(pluginId)).toBe(false);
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
