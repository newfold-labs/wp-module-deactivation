/**
 * Deactivation Module Test Helpers for Playwright
 *
 * Utilities for testing the Deactivation module functionality.
 * Includes plugin activation/deactivation helpers and survey interactions.
 */
import { expect } from '@playwright/test';
import { createRequire } from 'module';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
// Resolve plugin directory from PLUGIN_DIR env var (set by playwright.config.mjs) or process.cwd()
const pluginDir = process.env.PLUGIN_DIR || process.cwd();
const pluginHelpersDir = join(pluginDir, 'tests/playwright/helpers');

/**
 * Brand plugins ship their Playwright helpers in one of two layouts:
 * - `index.js` (wp-plugin-bluehost): loaded synchronously with require(), as before.
 * - `index.mjs` only (wp-plugin-web, -vodien, -bigrock, -webhostbox): ES modules.
 *   Playwright compiles this file to CommonJS, where top-level await is not
 *   allowed, so these are loaded with import() on first use instead.
 */
const syncPluginHelpers = existsSync(join(pluginHelpersDir, 'index.js'))
  ? createRequire(join(pluginDir, 'package.json'))('./tests/playwright/helpers/index.js')
  : null;

let pluginHelpersPromise = null;

/**
 * Copy the plugin helpers dir to a sibling dir and return the copy's index.mjs.
 * Same depth as the original, so relative ('../x') and package imports resolve
 * exactly as they do from the original. Files are only rewritten when changed.
 *
 * @returns {string}
 */
function createFreshPluginHelpersCopy() {
  const copyDir = join(dirname(pluginHelpersDir), '.helpers-deactivation-esm');
  mkdirSync(copyDir, { recursive: true });
  for (const name of readdirSync(pluginHelpersDir)) {
    const source = join(pluginHelpersDir, name);
    if (!statSync(source).isFile()) {
      continue;
    }
    const target = join(copyDir, name);
    const content = readFileSync(source);
    if (!existsSync(target) || !readFileSync(target).equals(content)) {
      writeFileSync(target, content);
    }
  }
  return join(copyDir, 'index.mjs');
}

/**
 * Import the plugin's index.mjs helpers.
 *
 * Some plugins' global setup (e.g. wp-plugin-web) already loaded part of the
 * helpers in Playwright's CommonJS form, and importing the same files as ES
 * modules then fails ("./utils.mjs does not provide an export named 'default'").
 * In that case import a copy at a path nothing has loaded yet. Same workaround
 * as wp-module-onboarding's Playwright helpers.
 */
async function importPluginHelpers() {
  try {
    return await import(pathToFileURL(join(pluginHelpersDir, 'index.mjs')).href);
  } catch (importError) {
    try {
      return await import(pathToFileURL(createFreshPluginHelpersCopy()).href);
    } catch (copyError) {
      copyError.message += `\n(direct import() also failed: ${importError.message})`;
      throw copyError;
    }
  }
}

/**
 * @returns {Promise<{auth: object, wordpress: object, newfold: object, a11y: object, utils: object}>}
 */
function loadPluginHelpers() {
  if (syncPluginHelpers) {
    return Promise.resolve(syncPluginHelpers);
  }
  if (!pluginHelpersPromise) {
    pluginHelpersPromise = importPluginHelpers();
  }
  return pluginHelpersPromise;
}

/**
 * The plugin's helper namespace (auth, wordpress, ...). With `index.mjs` it is a
 * stand-in whose methods load the helpers on first call, so callers just await
 * them as usual (e.g. `await auth.loginToWordPress(page)`).
 *
 * @param {string} name Namespace exported by the plugin helpers.
 * @returns {object}
 */
function pluginNamespace(name) {
  if (syncPluginHelpers) {
    return syncPluginHelpers[name];
  }
  return new Proxy(
    {},
    {
      get(_target, method) {
        // Not a thenable; symbols (inspection) are not helper methods.
        if (method === 'then' || typeof method === 'symbol') {
          return undefined;
        }
        return async (...args) => {
          const namespace = (await loadPluginHelpers())[name];
          if (typeof namespace?.[method] !== 'function') {
            throw new TypeError(`Plugin helpers have no ${name}.${String(method)}()`);
          }
          return namespace[method](...args);
        };
      },
    }
  );
}

const auth = pluginNamespace('auth');
const wordpress = pluginNamespace('wordpress');
const newfold = pluginNamespace('newfold');
const a11y = pluginNamespace('a11y');
const utils = pluginNamespace('utils');
const { wpCli } = wordpress;

/**
 * Log through the plugin's fancyLog. Callers do not await it, so with
 * `index.mjs` a failed helper load falls back to console.log.
 *
 * @param {...any} args fancyLog arguments.
 */
const fancyLog = (...args) => {
  if (syncPluginHelpers) {
    syncPluginHelpers.utils.fancyLog(...args);
    return;
  }
  loadPluginHelpers()
    .then((helpers) => helpers.utils.fancyLog(...args))
    .catch(() => console.log(args[0]));
};

/** wp_options holding wp-module-installer queues (matches wp-plugin-bluehost). */
const INSTALLER_QUEUE_OPTIONS = [
  'nfd_module_installer_plugin_install_queue',
  'nfd_module_installer_plugin_activation_queue',
  'nfd_module_installer_plugin_deactivation_queue',
  'nfd_module_installer_plugin_uninstall_queue',
  'nfd_module_installer_plugins_init_status',
];

/** wp-module-installer cron hooks (matches wp-plugin-bluehost). */
const INSTALLER_CRON_HOOKS = [
  'nfd_module_installer_plugin_install_cron',
  'nfd_module_installer_plugin_activation_event',
  'nfd_module_installer_plugin_deactivation_event',
  'nfd_module_installer_plugin_uninstall_cron',
  'nfd_module_installer_theme_install_cron',
];

/**
 * Clear pending wp-module-installer work. Uses the plugin's own
 * `newfold.clearInstallerQueues` where it exists; some brand plugins
 * (e.g. wp-plugin-web) do not provide it, so fall back to the same cleanup.
 * The PHP must not contain single quotes (it is wrapped in a single-quoted arg).
 */
async function clearInstallerQueues() {
  const helpers = await loadPluginHelpers();
  if (typeof helpers.newfold?.clearInstallerQueues === 'function') {
    await helpers.newfold.clearInstallerQueues();
    return;
  }
  const quoted = (names) => names.map((name) => `"${name}"`).join(', ');
  const php = [
    `foreach ( array( ${quoted(INSTALLER_QUEUE_OPTIONS)} ) as $o ) { delete_option( $o ); }`,
    `foreach ( array( ${quoted(INSTALLER_CRON_HOOKS)} ) as $h ) { wp_clear_scheduled_hook( $h ); }`,
  ].join(' ');
  const result = await helpers.wordpress.wpCli(`eval '${php}' --skip-plugins --skip-themes`, {
    failOnNonZeroExit: true,
  });
  // wpCli implementations that do not throw report failure as "Error: ..." or an exit code.
  if ((typeof result === 'string' && result.startsWith('Error:')) || (typeof result === 'number' && result !== 0)) {
    throw new Error(`clearInstallerQueues failed: ${result}`);
  }
}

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
 * Run a Skip/Submit action and wait until deactivation has finished.
 *
 * Skip/Submit set window.location.href to the deactivate URL. Waiting for the
 * modal to disappear is not enough — that passes as soon as the old document is
 * torn down. waitForURL(/plugins.php/) is also unsafe here because the page is
 * already on plugins.php, so the waiter can resolve before the redirect runs.
 * Wait for the Activate link instead (the post-deactivation plugins list).
 *
 * @param {import('@playwright/test').Page} page - Playwright page object
 * @param {string} pluginId - Plugin ID
 * @param {() => Promise<void>} action - Click that starts deactivation
 */
const waitForDeactivationNavigation = async (page, pluginId, action) => {
  await action();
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
  waitForDeactivationNavigation,
  clearInstallerQueues,
};
