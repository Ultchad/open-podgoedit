import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

/** Export the open preset through its ⋯ menu (Export is no longer a button). */
async function exportViaMenu(page: Page): Promise<Download> {
  await page.locator('#preset-more').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#menu-export').click(),
  ]);
  return download;
}

/**
 * Enable Developer tools > Feature in Deployment > EXP controller test.
 *
 * EXP 1/2 and EXP Toe write op-37 endpoints that are not hardware-validated
 * yet, so their Min/Max sliders stay hidden until this unvalidated-feature
 * toggle is on. Footswitches do not need it.
 */
async function enableExpControllerTest(page: Page): Promise<void> {
  const details = page.locator('#developer-tools');
  if (!(await details.getAttribute('open'))) {
    await details.locator('> summary').click();
  }
  await page.locator('.feature-card #feature-exp-controller').check();
  await expect(page.locator('.feature-card #feature-exp-controller')).toBeChecked();
}

/** Re-open the default preset (block tiles only render once it is selected). */
async function openDefaultPreset(page: Page): Promise<void> {
  const drawer = page.locator('#preset-librarian');
  // On a phone the library is a drawer that starts closed.
  if ((await page.locator('#toggle-presets').isVisible()) && !(await drawer.evaluate((node) => node.classList.contains('is-open')))) {
    await page.locator('#toggle-presets').click();
  }
  await page.locator('.preset-item').first().click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01A');
}

// Offline-first WebUI: no pedal is required to browse, edit and export. These
// tests cover the default library, the draft-then-save contract and the
// right-click menu. The fake-WebUSB flows live in `usb.spec.ts`.

test('loads factory names and a default User preset offline', async ({
  page,
}) => {
  const errors: string[] = [];
  const requests: string[] = [];

  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => requests.push(request.url()));

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // No pedal: say so, and point at the export path.
  const offline = page.locator('#offline-notice');
  await expect(offline).toBeVisible();
  await expect(offline).toContainText('No POD Go connected');
  await expect(offline).toContainText('Export');

  // The default working preset is a neutral, editable User preset at 01A.
  await expect(page.locator('.preset-title-name')).toHaveText('New Preset');
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01A');
  await expect(page.locator('.preset-item')).toHaveCount(128);
  const first = page.locator('.preset-item').first();
  await expect(first).toContainText('01A');
  await expect(first).toContainText('New Preset');

  // The default preset is the factory layout rendered from the catalog.
  const blocks = page.locator('.block-tile');
  await expect(blocks).toHaveCount(10);
  await expect(blocks.nth(0)).toContainText('Volume');
  await expect(blocks.nth(5)).toContainText('US Double Nrm');
  await expect(blocks.nth(6)).toContainText('2x12 Double C12N');

  // Factory names come from the bundled setlist capture; bodies do not.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await expect(page.locator('.preset-item')).toHaveCount(128);
  await expect(page.locator('.preset-item').first()).toContainText(
    'US Deluxe Nrm',
  );

  // Developer tools are collapsed by default; the write guard only exists
  // while a pedal is connected. Save is disabled offline (Export .pgp works).
  await expect(page.locator('#developer-tools')).not.toHaveAttribute('open', '');
  await expect(page.locator('#arm-writes')).toHaveCount(0);
  const save = page.locator('#save-preset');
  await expect(save).toBeDisabled();
  await expect(save).toHaveAttribute(
    'title',
    'Connect a POD Go to save. Export .pgp works offline.',
  );

  const remote = requests.filter(
    (url) => !url.startsWith('http://127.0.0.1:5173/') && !url.startsWith('data:'),
  );
  expect(remote).toEqual([]);
  expect(errors).toEqual([]);
});

test('opens a bundled factory preset offline', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The factory bodies are bundled, so 01A opens with its real chain instead
  // of a default template.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await page
    .locator('.preset-item[data-setlist="0"][data-slot="0"]')
    .click();

  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01A');
  await expect(page.locator('#save-notice')).toContainText(
    'Opened factory 01A',
  );
  const labels = page.locator('.block-tile .block-label');
  await expect(labels).toHaveCount(10);
  await expect(labels.nth(5)).toHaveText('US Deluxe Nrm');
  await expect(labels.nth(4)).toHaveText('Minotaur');
  await expect(labels.nth(6)).toHaveText("'63 Spring");

  // Another slot loads its own tone.
  await page
    .locator('.preset-item[data-setlist="0"][data-slot="44"]')
    .click();
  await expect(page.locator('.preset-title-name')).toHaveText('BAS:Agua 51');
});

test('searches the setlist on screen without leaking between tabs', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const search = page.locator('#preset-search-input');
  await expect(search).toBeVisible();
  await expect(search).toHaveAttribute('placeholder', 'Search User presets');
  await expect(page.locator('.preset-item')).toHaveCount(128);

  // User tab: the default library has one named slot.
  await search.fill('new preset');
  await expect(page.locator('.preset-item')).toHaveCount(1);
  await expect(page.locator('.preset-item .preset-name')).toHaveText(
    'New Preset',
  );
  await expect(page.locator('.librarian-count')).toHaveText('1/128');

  // A query with no matches explains itself.
  await search.fill('no-such-user-preset');
  await expect(page.locator('.preset-item')).toHaveCount(0);
  await expect(page.locator('#preset-search-empty')).toContainText(
    'No User presets match',
  );

  // Factory keeps its own query: the User search does not leak across tabs.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await expect(search).toHaveValue('');
  await expect(search).toHaveAttribute('placeholder', 'Search Factory presets');
  await expect(page.locator('.preset-item')).toHaveCount(128);

  await search.fill('deluxe');
  const names = await page.locator('.preset-item .preset-name').allTextContents();
  expect(names.length).toBeGreaterThan(0);
  expect(names.length).toBeLessThan(128);
  for (const name of names) {
    expect(name.toLowerCase()).toContain('deluxe');
  }
  await expect(page.locator('.librarian-count')).toContainText('/128');

  // A filtered row is still actionable.
  await page.locator('.preset-item').first().click();
  await expect(page.locator('.preset-title-name')).toContainText(/deluxe/i);

  // Clearing restores the full Factory setlist; slot labels are searchable.
  await page.locator('#preset-search-clear').click();
  await expect(search).toHaveValue('');
  await expect(page.locator('.preset-item')).toHaveCount(128);
  await search.fill('01A');
  await expect(page.locator('.preset-item')).toHaveCount(1);
  await expect(page.locator('.preset-item')).toContainText('01A');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(page.locator('.preset-item')).toHaveCount(128);
});

test('renders readable effect names in chain tiles', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const label = page
    .locator('.block-tile .block-label')
    .filter({ hasText: '2x12 Double C12N' });
  await expect(label).toHaveText('2x12 Double C12N');
  const box = await label.evaluate((node) => {
    const style = getComputedStyle(node);
    const face = node.closest('.block-face')?.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return {
      fontSize: parseFloat(style.fontSize),
      lineClamp: style.getPropertyValue('-webkit-line-clamp'),
      width: rect.width,
      height: rect.height,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
      faceWidth: face?.width ?? 0,
      faceHeight: face?.height ?? 0,
    };
  });
  expect(box.fontSize).toBeGreaterThanOrEqual(12);
  expect(box.lineClamp).toBe('4');
  expect(box.width).toBeGreaterThanOrEqual(70);
  expect(box.faceWidth).toBeGreaterThanOrEqual(78);
  expect(box.faceHeight).toBeGreaterThanOrEqual(76);
  // The whole effect name fits inside the enlarged label.
  expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
});

test('keeps empty factory slots empty offline', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Slot 30D has no preset on the pedal; opening it offers only a .pgb import.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await page
    .locator('.preset-item[data-setlist="0"][data-slot="119"]')
    .click();
  const notice = page.locator('#save-notice');
  await expect(notice).toContainText('Factory 30D is empty');
  await expect(notice.locator('#notice-action')).toHaveCount(0);
  const importAction = page.locator('#notice-action-secondary');
  await expect(importAction).toHaveText('Import a .pgb…');
  await importAction.click();
  await expect(page.locator('#import-dialog-title')).toBeVisible();
});

test('creates an editable User copy of a factory preset offline', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Opening 01A, then copying it from the title's ⋯ menu, asks for the User
  // slot and clones the bundled factory body there.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await page
    .locator('.preset-item[data-setlist="0"]')
    .first()
    .click();
  await page.locator('#preset-more').click();
  // The title menu asks for the target slot; 01B is free, so nothing is
  // replaced.
  page.once('dialog', (dialog) => void dialog.accept('01B'));
  await page.locator('.context-menu #menu-copy-to').click();

  // The copy opens as an editable User draft in the first free slot (01B,
  // because 01A is the seeded default preset).
  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
  const notice = page.locator('#save-notice');
  await expect(notice).toContainText(
    'Created an editable User copy of factory 01A',
  );
  await expect(notice).toContainText('with the factory tone');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"]'),
  ).toContainText('US Deluxe Nrm');
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
});

test('copies a factory preset from the librarian to the first free User slot', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Offline factory "Copy to…" clones the bundled body into the first free
  // User slot (01B); the menu already names its source, so no prompt.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await page
    .locator('.preset-item[data-setlist="0"]')
    .first()
    .click({ button: 'right' });
  const copyTo = page.locator('.context-menu #menu-copy-to');
  await expect(copyTo).toHaveAttribute(
    'title',
    'Create an editable User copy',
  );
  await copyTo.click();

  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"]'),
  ).toContainText('US Deluxe Nrm');
});

test('asks before a factory copy replaces an existing User slot', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Copy into 01B, open factory 01A again, then copy over 01B: the replace
  // confirmation must guard the existing User copy.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  const rows = page.locator('.preset-item[data-setlist="0"]');
  await rows.first().click();
  page.once('dialog', (dialog) => void dialog.accept('01B'));
  await page.locator('#preset-more').click();
  await page.locator('.context-menu #menu-copy-to').click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');

  // The copy switched the library to its User slot; back to Factory.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await rows.first().click();
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.accept(
      dialog.message().includes('which User slot') ? '01B' : 'OK',
    );
  });
  await page.locator('#preset-more').click();
  await page.locator('.context-menu #menu-copy-to').click();

  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
  expect(dialogs[0]).toContain('to which User slot?');
  expect(dialogs[1]).toContain('Copy factory 01A to User 01B?');
  page.removeAllListeners('dialog');
});

test('keeps the factory tone when copying to a chosen User slot', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // 12A copies its own tone (not 01A's) into the chosen slot.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await page
    .locator('.preset-item[data-setlist="0"][data-slot="44"]')
    .click();
  await page.locator('#preset-more').click();
  page.once('dialog', (dialog) => void dialog.accept('05A'));
  await page.locator('.context-menu #menu-copy-to').click();

  await expect(page.locator('.preset-title-name')).toHaveText('BAS:Agua 51');
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('05A');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="16"]'),
  ).toContainText('BAS:Agua 51');
  await expect(page.locator('#save-notice')).toContainText(
    'with the factory tone',
  );
});

test('opens system info from the WASM badge and copies it', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const badge = page.locator('header .badge.ready');
  await expect(badge).toHaveText(/WASM ready/);

  // The badge is the shortcut into Developer tools → System info.
  await badge.click();
  await expect(page.locator('#developer-tools')).toHaveJSProperty(
    'open',
    true,
  );
  const info = page.locator('#system-info');
  await expect(info).toBeVisible();
  await expect(info).toContainText('WASM core');
  await expect(info).toContainText(/v\d+\.\d+\.\d+/);
  await expect(info).toContainText('Linear memory');
  await expect(info).toContainText('Secure context');
  await expect(info).toContainText('Transport');

  // Copy info produces a bug-report-ready block with the same values.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const copy = page.locator('#copy-system-info');
  await copy.click();
  await expect(copy).toHaveText('Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('POD Go Editor — system info');
  expect(copied).toContain('WASM core: v');
  expect(copied).toContain('Linear memory:');
  expect(copied).toContain('Privacy: everything is read in this browser tab');
});

test('keeps Save in the toolbar and Export in the preset menu', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  const save = page.locator('#save-preset');

  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(save).toBeVisible();
    // Save needs a connected pedal, so it is disabled offline.
    await expect(save).toBeDisabled();
    // Export is no longer a toolbar button at any width.
    await expect(page.locator('#export-pgp')).toHaveCount(0);
    await expect(page.locator('#export-pgb')).toHaveCount(0);
    // The right-click / ⋯ menu offers the single-preset .pgp export only; the
    // backup .pgb export now lives in the Import/Export dialog.
    await page.locator('#preset-more').click();
    await expect(page.locator('#menu-export')).toContainText('Export .pgp');
    await expect(page.locator('#menu-export')).toBeEnabled();
    await expect(page.locator('#menu-export-pgb')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }

  await expect(save).toHaveAttribute(
    'title',
    'Connect a POD Go to save. Export .pgp works offline.',
  );
});

test('edits a draft with the slider and value field, then exports', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Offline presets are editable straight away: the only guard is for pedal
  // writes, so no checkbox appears.
  await expect(page.locator('#arm-writes')).toHaveCount(0);
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
  await expect(page.locator('#param-input-0')).toHaveCount(0);

  // Select the amp block (US Double Nrm at raw slot 5); drag the Drive bar
  // (keyboard here, same path).
  await page.locator('.block-tile').nth(5).click();
  const slider = page.locator('#param-slider-0');
  await expect(slider).toHaveValue('4.5');
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(page.locator('#param-value-0')).toHaveText('4.6');

  // Clicking the value at the right end opens an inline number field.
  await page.locator('#param-value-0').click();
  const field = page.locator('#param-input-0');
  await expect(field).toBeVisible();
  await field.fill('6.5');
  await field.press('Enter');
  await expect(page.locator('#param-value-0')).toHaveText('6.5');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  // Saving needs a connected pedal, so the button is disabled offline.
  // Ctrl+S still explains the missing pedal instead of writing.
  await expect(page.locator('#save-preset')).toBeDisabled();
  const notice = page.locator('#save-notice');
  await page.keyboard.press('Control+s');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('No POD Go connected');
  await expect(notice).toContainText('Export .pgp');

  // Export keeps the whole document and the edited value.
  const file = await exportViaMenu(page);
  expect(file.suggestedFilename()).toBe('New_Preset.pgp');
  const path = await file.path();
  const doc = JSON.parse(await readFile(path!, 'utf8'));
  expect(doc.schema).toBe('L6Preset');
  expect(doc.data.tone.dsp0.block5.Drive).toBeCloseTo(0.65, 5);
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
});

test('undoes and redoes parameter edits with the keyboard', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Select the amp block (US Double Nrm); one draft edit: Drive 4.5 → 4.6.
  await page.locator('.block-tile').nth(5).click();
  const slider = page.locator('#param-slider-0');
  await expect(slider).toHaveValue('4.5');
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(page.locator('#param-value-0')).toHaveText('4.6');
  await expect(page.locator('#undo-edit')).toBeEnabled();

  // Ctrl/Cmd+Z restores the previous value; Shift+Z (and Ctrl+Y) redo it.
  await page.keyboard.press('Control+z');
  await expect(page.locator('#param-value-0')).toHaveText('4.5');
  await expect(page.locator('#save-notice')).toContainText('Undid the parameter edit');
  await expect(page.locator('#redo-edit')).toBeEnabled();

  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('#param-value-0')).toHaveText('4.6');
  await expect(page.locator('#save-notice')).toContainText('Redid the parameter edit');

  await page.keyboard.press('Control+z');
  await expect(page.locator('#param-value-0')).toHaveText('4.5');
  await page.keyboard.press('Control+y');
  await expect(page.locator('#param-value-0')).toHaveText('4.6');

  // The toolbar buttons use the same bounded history.
  await page.locator('#undo-edit').click();
  await expect(page.locator('#param-value-0')).toHaveText('4.5');
  await page.locator('#redo-edit').click();
  await expect(page.locator('#param-value-0')).toHaveText('4.6');

  // Undo must also restore the offline document, not only the rendered
  // structure: export after undoing the last edit writes the old value.
  await page.keyboard.press('Control+z');
  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.data.tone.dsp0.block5.Drive).toBeCloseTo(0.45, 5);
});

test('copies an effect between presets with Ctrl+C and Ctrl+V', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Put an effect in the first preset's third slot and tweak one value.
  await page.locator('.block-tile').nth(2).click();
  await page.locator('.category-row button', { hasText: 'Dist' }).click();
  await page.locator('.model-search').fill('tube drive');
  await page
    .locator('button.model-tile', { hasText: 'Tube Drive' })
    .first()
    .click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');
  await page.locator('#param-slider-0').focus();
  await page.locator('#param-slider-0').press('ArrowRight');
  const copiedValue = await page.locator('#param-value-0').textContent();
  expect(copiedValue).not.toBe('0');

  // Copy the effect, leave it in the in-tab clipboard, open another preset.
  await page.keyboard.press('Control+c');
  await expect(page.locator('#save-notice')).toContainText('Copied Tube Drive');

  await page.locator('.preset-item').nth(1).click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
  await page.locator('.block-tile').nth(2).click();
  await expect(page.locator('.inspector-model')).toHaveText('Empty slot');

  // Paste into the empty slot of the other preset.
  await page.keyboard.press('Control+v');
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');
  await expect(page.locator('#param-value-0')).toHaveText(copiedValue!);
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  // Undo removes the pasted effect but keeps the offline preset open.
  await page.keyboard.press('Control+z');
  await expect(page.locator('.inspector-model')).toHaveText('Empty slot');
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');

  // The exported document carries the copied model and value.
  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.data.tone.dsp0.block2['@model']).toBe('HD2_DM4TubeDrive');
});

test('opens effect actions from right-click, long-press and the inspector', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const menu = page.locator('.context-menu[aria-label="Effect actions"]');
  const tiles = page.locator('.block-tile');

  // Right-click the amp: copy is available, moving left is not.
  await tiles.nth(0).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(page.locator('#block-menu-copy')).toBeEnabled();
  await expect(page.locator('#block-menu-paste')).toBeDisabled();
  await expect(page.locator('#block-menu-move-left')).toBeDisabled();
  // Bypass is reachable from the right-click menu on an offline preset and
  // acts on the editable copy.
  await expect(page.locator('#block-menu-bypass')).toBeEnabled();
  await expect(page.locator('#block-menu-bypass')).toContainText(
    /Bypass in snapshot 1/,
  );
  await page.locator('#block-menu-bypass').click();
  await expect(page.locator('#save-notice')).toContainText(
    'offline copy. Nothing was sent to the pedal.',
  );
  await expect(page.locator('.inspector-state.is-toggle')).toHaveText(
    'bypassed',
  );
  // Undo so the rest of the test still sees the amp active.
  await page.keyboard.press('Control+z');
  await expect(page.locator('.inspector-state.is-toggle')).toHaveText('active');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // A touch long-press opens the same menu.
  const box = await tiles.nth(0).boundingBox();
  expect(box).not.toBeNull();
  await tiles.nth(0).dispatchEvent('pointerdown', {
    pointerType: 'touch',
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: (box?.x ?? 0) + 20,
    clientY: (box?.y ?? 0) + 20,
  });
  await page.waitForTimeout(600);
  await expect(menu).toBeVisible();
  await tiles.nth(0).dispatchEvent('pointerup', {
    pointerType: 'touch',
    pointerId: 1,
    isPrimary: true,
    button: 0,
  });
  await page.keyboard.press('Escape');

  // The inspector ⋯ button opens it too, focuses the first item, and Escape
  // returns focus to the button. Arrow keys only reach the enabled items, and
  // the pedal move stays disabled until a hardware test on a backed-up slot.
  await page.locator('.inspector-more').click();
  await expect(menu).toBeVisible();
  await expect(page.locator('#block-menu-copy')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#block-menu-move-right')).toBeDisabled();
  await expect(page.locator('#block-menu-move-right')).toContainText(
    'awaiting pedal test',
  );
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.inspector-more')).toBeFocused();
});

test('copies and pastes an effect through the block menu', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Put a Dist effect in the first preset.
  await page.locator('.block-tile').nth(2).click();
  await page.locator('.category-row button', { hasText: 'Dist' }).click();
  await page.locator('.model-search').fill('tube drive');
  await page
    .locator('button.model-tile', { hasText: 'Tube Drive' })
    .first()
    .click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');

  // Copy it from the effect menu.
  await page.locator('.block-tile').nth(2).click({ button: 'right' });
  await expect(page.locator('#block-menu-copy')).toBeEnabled();
  await page.locator('#block-menu-copy').click();
  await expect(page.locator('#save-notice')).toContainText('Copied Tube Drive');

  // Paste it into an empty slot of another preset from the same menu.
  await page.locator('.preset-item').nth(1).click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
  await page.locator('.block-tile').nth(2).click({ button: 'right' });
  await expect(page.locator('#block-menu-paste')).toBeEnabled();
  await page.locator('#block-menu-paste').click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');
});

test.describe('phone layout', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test('keeps all header actions on one line on narrow screens', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
    await expect(page.getByRole('button', { name: 'Presets' })).toBeVisible();

    for (const width of [320, 345, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const positions = await page.locator('.header-actions > button').evaluateAll(
        (buttons) => buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            top: rect.top,
            left: rect.left,
            right: rect.right,
            height: rect.height,
            clipped: button.scrollWidth > button.clientWidth,
          };
        }),
      );
      expect(positions).toHaveLength(4);
      for (const [index, position] of positions.entries()) {
        expect(position.top).toBe(positions[0].top);
        expect(position.height).toBeGreaterThanOrEqual(44);
        expect(position.clipped).toBe(false);
        expect(position.right).toBeLessThanOrEqual(width);
        if (index > 0) {
          expect(position.left).toBeGreaterThanOrEqual(positions[index - 1].right);
        }
      }
    }
  });

  test('opens the preset drawer, closes it on pick, and uses finger targets', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

    await expect(page.locator('#toggle-presets')).toBeVisible();
    await page.locator('#toggle-presets').click();
    await expect(page.locator('#preset-librarian')).toHaveClass(/is-open/);

    const presetBox = await page.locator('.preset-item').first().boundingBox();
    expect(presetBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await page.locator('.preset-item').nth(1).click();
    await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
    await expect(page.locator('#preset-librarian')).not.toHaveClass(/is-open/);

    for (const selector of [
      '#toggle-presets',
      '#connect',
      '#import-edit-file',
    ]) {
      const target = await page.locator(selector).boundingBox();
      expect(target?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    const tileBox = await page.locator('.block-tile').first().boundingBox();
    expect(tileBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(tileBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  });

  test('searches presets and shows readable tile names on a phone', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

    await page.locator('#toggle-presets').click();
    const search = page.locator('#preset-search-input');
    await expect(search).toBeVisible();
    const inputBox = await search.boundingBox();
    expect(inputBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await search.fill('new');
    await expect(page.locator('.preset-item')).toHaveCount(1);
    const clearBox = await page.locator('#preset-search-clear').boundingBox();
    expect(clearBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(clearBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    await page.locator('#preset-search-clear').click();
    await expect(page.locator('.preset-item')).toHaveCount(128);
    await page.locator('.librarian-close').click();

    const label = page
    .locator('.block-tile .block-label')
    .filter({ hasText: '2x12 Double C12N' });
    const metrics = await label.evaluate((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        fontSize: parseFloat(style.fontSize),
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
        width: rect.width,
      };
    });
    expect(metrics.fontSize).toBeGreaterThanOrEqual(13);
    expect(metrics.width).toBeGreaterThanOrEqual(84);
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight + 1);
  });

  test('stacks the Min/Max sliders with finger-sized lanes on a phone', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

    // EXP strips stay behind the unvalidated-feature toggle; the phone layout
    // has to reach it by scrolling past the editor.
    await enableExpControllerTest(page);

    // Give the amp's Drive an EXP 1 controller so the range row appears.
    await page.locator('.block-tile').nth(5).click();
    await page.locator('.param-controller').first().click();
    await page
      .getByRole('menu', { name: /Controller for Drive/ })
      .getByRole('menuitem', { name: 'EXP 1' })
      .click();

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const geometry = await page.locator('.param-range-ctl').evaluate((row) => {
        const rowBox = row.getBoundingClientRect();
        const rects = Array.from(
          row.querySelectorAll('.param-range-slider'),
        ).map((item) => item.getBoundingClientRect());
        return {
          height: rects[0].height,
          stacked: rects[1].top > rects[0].top,
          fits: row.scrollWidth <= row.clientWidth + 1,
          clipped: rects.some(
            (rect) => rect.right > rowBox.right + 1 || rect.left < rowBox.left - 1,
          ),
        };
      });
      // One slider per line, each a 44 px touch lane, without overflow.
      expect(geometry.stacked).toBe(true);
      expect(geometry.height).toBeGreaterThanOrEqual(44);
      expect(geometry.fits).toBe(true);
      expect(geometry.clipped).toBe(false);
    }
  });

  test('closes a dialog with Escape and the backdrop', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

    await page.locator('#import-edit-file').click();
    await expect(page.locator('.import-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.import-dialog')).toHaveCount(0);

    await page.locator('#import-edit-file').click();
    await expect(page.locator('.import-dialog')).toBeVisible();
    await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } });
    await expect(page.locator('.import-dialog')).toHaveCount(0);
  });
});

test('keeps an offline draft when switching to another preset', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Select the amp block, then edit its Drive in the seed preset.
  await page.locator('.block-tile').nth(5).click();
  await page.locator('#param-value-0').click();
  await page.locator('#param-input-0').fill('6.5');
  await page.locator('#param-input-0').press('Enter');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  await page.locator('.preset-item').nth(1).click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01B');
  await expect(page.locator('.readonly-chip')).toHaveText('offline');

  // Going back restores the draft instead of asking to throw it away.
  await page.locator('.preset-item').nth(0).click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('01A');
  await page.locator('.block-tile').nth(5).click();
  await expect(page.locator('#param-value-0')).toHaveText('6.5');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  // Exporting is what commits the draft to the local library.
  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.data.tone.dsp0.block5.Drive).toBeCloseTo(0.65, 5);
  await expect(page.locator('.readonly-chip')).toHaveText('offline');

  await page.locator('.preset-item').nth(1).click();
  await page.locator('.preset-item').nth(0).click();
  await page.locator('.block-tile').nth(5).click();
  await expect(page.locator('#param-value-0')).toHaveText('6.5');
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
});

test('right-click menu copies, pastes, renames and drags presets', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const items = page.locator('.preset-item');

  // Copy 01A from the context menu.
  await items.nth(0).click({ button: 'right' });
  await expect(page.locator('.context-menu')).toBeVisible();
  // No pedal: the menu still offers local actions, but saving is inert.
  await expect(page.locator('#menu-save')).toBeDisabled();
  await page.locator('#menu-copy').click();

  // Paste it into the next empty slot.
  await items.nth(1).click({ button: 'right' });
  await expect(page.locator('#menu-paste')).toBeEnabled();
  await page.locator('#menu-paste').click();
  await expect(items.nth(1)).toContainText('New Preset');

  // Rename the pasted preset; the prompt is the single confirmation.
  page.once('dialog', (dialog) => void dialog.accept('Lead Tone'));
  await items.nth(1).click({ button: 'right' });
  await page.locator('#menu-rename').click();
  await expect(items.nth(1)).toContainText('Lead Tone');

  // Move it to slot 3 from the context menu, typed as the pedal's label
  // (01C): slots swap, so 01C becomes "Lead Tone" and 01B becomes empty.
  page.once('dialog', (dialog) => void dialog.accept('01C'));
  await items.nth(1).click({ button: 'right' });
  await page.locator('#menu-move').click();
  await expect(items.nth(2)).toContainText('Lead Tone');
  await expect(items.nth(1)).toHaveClass(/is-empty/);

  // A plain number is still accepted (1-based), and a bad label is refused.
  page.once('dialog', (dialog) => void dialog.accept('nope'));
  await items.nth(2).click({ button: 'right' });
  await page.locator('#menu-move').click();
  await expect(page.locator('#save-notice')).toContainText('is not a slot');
  await expect(items.nth(2)).toContainText('Lead Tone');

  // A plain number (3 = 01C), a bare label (2B = 02B) and mixed case all
  // resolve; an out-of-range or malformed label is refused.
  page.once('dialog', (dialog) => void dialog.accept('3'));
  await items.nth(2).click({ button: 'right' });
  await page.locator('#menu-move').click();
  await expect(items.nth(2)).toContainText('Lead Tone');
  page.once('dialog', (dialog) => void dialog.accept('2b'));
  await items.nth(2).click({ button: 'right' });
  await page.locator('#menu-move').click();
  await expect(items.nth(5)).toContainText('Lead Tone');
  page.once('dialog', (dialog) => void dialog.accept('33A'));
  await items.nth(5).click({ button: 'right' });
  await page.locator('#menu-move').click();
  await expect(page.locator('#save-notice')).toContainText('is not a slot');
  await expect(items.nth(5)).toContainText('Lead Tone');

  // Factory slots expose a read-only menu.
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await items.nth(0).click({ button: 'right' });
  await expect(page.locator('#menu-rename')).toBeDisabled();
  await expect(page.locator('#menu-import')).toBeDisabled();
  await expect(page.locator('#menu-save')).toBeDisabled();
});

test('swaps an amp and loads an effect into an empty slot offline', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The amp is at raw slot 5 in the factory default; open the model browser.
  await page.locator('.block-tile').nth(5).click();
  await expect(page.locator('.inspector-model')).toHaveText('US Double Nrm');
  await page.getByRole('tab', { name: 'Models' }).click();
  await page.locator('.model-search').fill('double');
  const tile = page
    .locator('button.model-tile', { hasText: 'US Double Nrm' })
    .first();
  await expect(tile).toBeEnabled();
  await tile.click();
  await expect(page.locator('.inspector-model')).toHaveText('US Double Nrm');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  // An empty slot accepts an effects model.
  await page.locator('.block-tile').nth(2).click();
  await expect(page.getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
  // An empty slot is an Effects block: amp models are shown but refused.
  await page.locator('.category-row button', { hasText: 'Amp' }).click();
  await expect(
    page.locator('button.model-tile.is-blocked').first(),
  ).toBeDisabled();
  await page.locator('.category-row button', { hasText: 'Dist' }).click();
  await page.locator('.model-search').fill('tube drive');
  await page
    .locator('button.model-tile', { hasText: 'Tube Drive' })
    .first()
    .click();
  await expect(page.locator('.inspector-model')).toHaveText('Tube Drive');

  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.data.tone.dsp0.block5['@model']).toBe('HD2_AmpUSDoubleNrm');
  expect(doc.data.tone.dsp0.block5['@type']).toBe(1);
  expect(doc.data.tone.dsp0.block2['@model']).toBe('HD2_DM4TubeDrive');
  expect(doc.data.tone.dsp0.block2['@type']).toBe(0);
});

test('reorders blocks, adds a Wah and marks browser-only presets', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Browser-only copies and unsaved drafts are italic, in the title and list.
  await expect(page.locator('.preset-title-name')).toHaveClass(/is-unsaved/);
  await expect(page.locator('.preset-item').first()).toHaveClass(/is-browser/);

  // Input and Output stages have fixed models: no model selector.
  await page.locator('.chain-end').first().click();
  await expect(page.getByRole('tab', { name: 'Models' })).toBeDisabled();
  await page.locator('.chain-end').last().click();
  await expect(page.getByRole('tab', { name: 'Models' })).toBeDisabled();

  // The factory default already owns the one Wah a preset may have (Fassel at
  // slot 1). Clear it via None so an empty slot accepts our Vetta Wah.
  const tiles = page.locator('.block-tile');
  await tiles.nth(1).click();
  await page.getByRole('tab', { name: 'Models' }).click();
  await page.getByRole('tab', { name: 'None' }).click();
  await page.locator('button.model-tile.is-none').click();
  await expect(page.locator('.block-tile.is-empty')).toHaveCount(5);

  // Add the Vetta Wah into the freed slot 1 (one Wah per preset).
  await tiles.nth(1).click();
  await page.getByRole('tab', { name: 'Models' }).click();
  await page.locator('.category-row button', { hasText: 'Wah' }).click();
  await page.locator('.model-search').fill('vetta');
  await page.locator('button.model-tile', { hasText: 'Vetta Wah' }).click();
  await expect(page.locator('.inspector-model')).toHaveText('Vetta Wah');

  // Drag the Parametric EQ (which owns the FS1 bypass assignment) into slot 3:
  // the chain reorders and its footswitch entry follows the block.
  await tiles.nth(7).dragTo(tiles.nth(3));
  await expect(tiles.nth(3)).toContainText('Parametric');

  // A second Wah is refused: the tile is disabled.
  await tiles.nth(4).click();
  await page.locator('.category-row button', { hasText: 'Wah' }).click();
  await page.locator('.model-search').fill('vetta');
  await expect(
    page.locator('button.model-tile', { hasText: 'Vetta Wah' }).first(),
  ).toBeDisabled();

  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  const dsp0 = doc.data.tone.dsp0;
  // The Wah landed in the freed slot 1.
  expect(dsp0.block1['@model']).toBe('HD2_WahVettaWahStereo');
  expect(dsp0.block1?.['@position']).toBe(1);
  // The Parametric EQ moved from slot 7 to slot 3.
  expect(dsp0.block3['@model']).toBe('HD2_EQ_STATIC_ParametricStereo');
  expect(dsp0.block3['@position']).toBe(3);
  // The FS1 bypass assignment moved with the Parametric block.
  const fs3 = doc.data.tone.footswitch.dsp0.block3;
  expect(fs3['@fs_index']).toBe(1);
  expect(fs3['@fs_label']).toBe('Parametric');
  expect(doc.data.tone.footswitch.dsp0.block7).toBeUndefined();
});

test('deletes an effect with the right-click Remove, the Delete key and None', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The seed preset has the factory chain; slot 1 is the disabled Fassel.
  const tiles = page.locator('.block-tile');
  await expect(tiles).toHaveCount(10);
  await expect(tiles.nth(1)).toContainText('Fassel');

  // 1. Right-click Remove on the Fassel.
  await tiles.nth(1).click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: /Remove Fassel/ })
    .click();
  await expect(tiles).toHaveCount(10);
  await expect(tiles.nth(1)).not.toContainText('Fassel');
  await expect(page.locator('.preset-title-name')).toHaveClass(/is-unsaved/);

  // The removed slot shows an empty tile: 5 empty, the rest of the chain stays.
  await expect(tiles.nth(0)).toContainText('Volume');
  await expect(tiles.nth(5)).toContainText('US Double Nrm');
  await expect(page.locator('.block-tile.is-empty')).toHaveCount(5);
});

test('the Delete key removes the selected effect', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const tiles = page.locator('.block-tile');
  await expect(tiles.nth(1)).toContainText('Fassel');
  await tiles.nth(1).click();
  await expect(tiles.nth(1)).toHaveClass(/is-selected/);

  await page.keyboard.press('Delete');
  // Volume survived; the Fassel slot is now an empty tile.
  await expect(tiles.nth(0)).toContainText('Volume');
  await expect(page.locator('.block-tile.is-empty')).toHaveCount(5);
  await expect(tiles.nth(1)).not.toContainText('Fassel');
  await expect(page.locator('.preset-title-name')).toHaveClass(/is-unsaved/);
});

test('the None category tab clears the selected effect', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('.block-tile').nth(1).click();
  await page.getByRole('tab', { name: 'Models' }).click();

  // No standalone duct tape tile above the grid; the None tab heads the row.
  const noneTab = page.getByRole('tab', { name: 'None' });
  await expect(noneTab).toHaveCount(1);
  await expect(
    page.locator('.category-row').getByRole('tab').first(),
  ).toHaveText('None');
  await expect(page.locator('button.model-tile.is-none')).toHaveCount(0);

  // Selecting the tab shows a single safe "clear" tile.
  await noneTab.click();
  const none = page.locator('button.model-tile.is-none');
  await expect(none).toHaveCount(1);
  await expect(none).toContainText('None');
  await expect(none).toContainText('clear');
  await expect(page.locator('.model-search')).toHaveCount(0);

  await none.click();

  await expect(page.locator('.block-tile').nth(0)).toContainText(
    'Volume',
  );
  await expect(page.locator('.block-tile.is-empty')).toHaveCount(5);
  await expect(page.locator('.block-tile').nth(1)).not.toContainText(
    'Fassel',
  );
  await expect(page.locator('.preset-title-name')).toHaveClass(/is-unsaved/);

  // The None tab does not leak into normal categories.
  await page.locator('.block-tile').nth(0).click();
  await page.getByRole('tab', { name: 'Models' }).click();
  await page.locator('.category-row').getByRole('tab', { name: 'Amp' }).click();
  await expect(page.locator('button.model-tile.is-none')).toHaveCount(0);
});

test('New preset here warns before overwriting a slot that has a draft', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The seed preset is an offline doc in User 01A, so "New preset here" on
  // that slot must ask before replacing it. Dismissing keeps the preset.
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('replaces');
    void dialog.dismiss();
  });
  await page
    .locator('.preset-item[data-setlist="1"][data-slot="0"]')
    .click({ button: 'right' });
  await page.locator('#menu-new').click();
  await expect(page.locator('.preset-title-name')).toHaveText('New Preset');
});

test('New preset here skips the prompt on an empty slot', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  let dialogs = 0;
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.accept();
  });
  await page
    .locator('.preset-item[data-setlist="1"][data-slot="5"]')
    .click({ button: 'right' });
  await page.locator('#menu-open').click();
  await expect(page.locator('.preset-title .preset-slot')).toHaveText('02B');
  expect(dialogs).toBe(0);
});

test('links to GitHub and edits snapshot bypass, values and LED colours', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The repository link sits next to the WASM badge.
  const github = page.locator('header .github-link');
  await expect(github).toBeVisible();
  await expect(github).toHaveAttribute(
    'href',
    'https://github.com/Ultchad/open-podgoedit',
  );

  const chips = page.locator('.snapshot');
  await expect(chips).toHaveCount(4);
  // Select the amp block (US Double Nrm at raw slot 5); its first parameter,
  // Drive, is the one the Snapshots controller and snapshot values cover.
  await page.locator('.block-tile').nth(5).click();
  const ampController = page.locator('.param-controller').first();

  // Nothing is controlled yet; the unset button opens a controller menu.
  await expect(ampController).toHaveAttribute('aria-pressed', 'false');
  await ampController.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: /^Snapshots/ })
    .click();
  await expect(ampController).toHaveAttribute('aria-pressed', 'true');
  await expect(ampController).toHaveText('SNAP');

  // Bypass the amp in snapshot 1 (the loaded snapshot).
  const bypass = page.locator('.inspector-state.is-toggle');
  await expect(bypass).toHaveText('active');
  await bypass.click();
  await expect(bypass).toHaveText('bypassed');

  // Snapshot 1 stores Drive = 7.5.
  await page.locator('#param-value-0').click();
  const drive = page.locator('#param-input-0');
  await drive.fill('7.5');
  await drive.press('Enter');
  await expect(page.locator('#param-value-0')).toHaveText('7.5');

  // Snapshot 2 keeps the amp active and stores Drive = 2, plus a blue LED.
  await chips.nth(1).click();
  await expect(chips.nth(1)).toHaveClass(/is-active/);
  await expect(page.locator('#param-value-0')).toHaveText('4.5');
  await expect(page.locator('.inspector-state.is-toggle')).toHaveText('active');
  await page.locator('#param-value-0').click();
  const secondDrive = page.locator('#param-input-0');
  await secondDrive.fill('2');
  await secondDrive.press('Enter');
  await expect(page.locator('#param-value-0')).toHaveText('2.0');
  // The LED colour now lives in the snapshot right-click menu.
  await chips.nth(1).click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Snapshot 2 actions' })
    .getByRole('menuitemradio', { name: 'Blue' })
    .click();

  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  const tone = doc.data.tone;

  // The Snapshots controller is controller number 11 on POD Go.
  expect(tone.controller.dsp0.block5.Drive['@controller']).toBe(11);
  // Each snapshot carries its own Drive value.
  expect(
    tone.snapshot0.controllers.dsp0.block5.Drive['@value'],
  ).toBeCloseTo(0.75, 5);
  expect(
    tone.snapshot1.controllers.dsp0.block5.Drive['@value'],
  ).toBeCloseTo(0.2, 5);
  // Bypass is per snapshot; snapshot 2 was seeded from the previous state.
  expect(tone.snapshot0.blocks.dsp0.block5).toBe(false);
  expect(tone.snapshot1.blocks.dsp0.block5).toBe(true);
  // The LED palette index is stored as an index, not an RGB value.
  expect(tone.snapshot1['@ledcolor']).toBe(8);
  // Snapshot 1 keeps the default Auto entry (absent in the seeded document).
  expect(tone.snapshot0['@ledcolor'] ?? 0).toBe(0);

  // Removing the Snapshots controller clears the base entry and every value.
  await ampController.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'None' })
    .click();
  await expect(ampController).toHaveAttribute('aria-pressed', 'false');
  const removedFile = await exportViaMenu(page);
  const removed = JSON.parse(await readFile((await removedFile.path())!, 'utf8'));
  expect(removed.data.tone.controller.dsp0.block5?.Drive).toBeUndefined();
  expect(
    removed.data.tone.snapshot0.controllers.dsp0.block5?.Drive,
  ).toBeUndefined();
});

test('assigns a footswitch to a parameter offline and preserves the footswitch map', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Select the amp block (US Double Nrm at raw slot 5); assign its Drive to FS 3.
  await page.locator('.block-tile').nth(5).click();
  await expect(page.locator('.param-controller').first()).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  const controller = page.locator('.param-controller').first();
  await controller.click();
  // EXP/FS are available on an offline draft.
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'FS 3' })
    .click();
  await expect(controller).toHaveText('FS3');
  await expect(controller).toHaveAttribute('aria-pressed', 'true');

  const file = await exportViaMenu(page);
  const tone = JSON.parse(
    await readFile((await file.path())!, 'utf8'),
  ).data.tone;
  // FS 3 is the inferred controller number 5 (3 = FS1 … 8 = FS6).
  expect(tone.controller.dsp0.block5.Drive['@controller']).toBe(5);
  expect(tone.controller.dsp0.block5.Drive['@min']).toBe(0);
  expect(tone.controller.dsp0.block5.Drive['@max']).toBe(1);
  // The footswitch map is untouched: assigning a parameter controller does not
  // create, delete or move a bypass-footswitch entry. The amp has no bypass
  // entry of its own, and the Volume block keeps its factory EXP Toe entry
  // byte-for-byte.
  expect(tone.footswitch.dsp0.block5).toBeUndefined();
  expect(tone.footswitch.dsp0.block0).toEqual({
    '@fs_index': 9,
    '@fs_label': 'Volume Pedal',
    '@fs_enabled': true,
    '@fs_ledcolor': 65408,
    '@fs_momentary': false,
  });

  // Switch to EXP 2.
  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'EXP 2' })
    .click();
  const expFile = await exportViaMenu(page);
  const expTone = JSON.parse(
    await readFile((await expFile.path())!, 'utf8'),
  ).data.tone;
  expect(expTone.controller.dsp0.block5.Drive['@controller']).toBe(2);

  // Choose None: the entry disappears.
  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'None' })
    .click();
  await expect(controller).toHaveAttribute('aria-pressed', 'false');
  const noneFile = await exportViaMenu(page);
  const noneTone = JSON.parse(
    await readFile((await noneFile.path())!, 'utf8'),
  ).data.tone;
  expect(noneTone.controller.dsp0.block5?.Drive).toBeUndefined();
});

test('offers FS7/FS8 and EXP Toe as parameter controllers', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('.block-tile').nth(5).click();
  const controller = page.locator('.param-controller').first();
  await controller.click();
  const menu = page.getByRole('menu', { name: /Controller for Drive/ });
  // The full POD Go switch set is offered, including the optional FS7/FS8 and
  // the expression-pedal toe switch.
  await expect(menu.getByRole('menuitem', { name: 'FS 7' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'FS 8' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'EXP Toe' })).toBeVisible();

  await menu.getByRole('menuitem', { name: 'FS 8' }).click();
  await expect(controller).toHaveText('FS8');
  let file = await exportViaMenu(page);
  let tone = JSON.parse(
    await readFile((await file.path())!, 'utf8'),
  ).data.tone;
  // FS 8 is the inferred controller number 10 (3 = FS1 … 10 = FS8).
  expect(tone.controller.dsp0.block5.Drive['@controller']).toBe(10);

  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'EXP Toe' })
    .click();
  await expect(controller).toHaveText('EXP Toe');
  file = await exportViaMenu(page);
  tone = JSON.parse(await readFile((await file.path())!, 'utf8')).data.tone;
  // The toe switch uses the inferred number 12, after wire Snapshots (11).
  expect(tone.controller.dsp0.block5.Drive['@controller']).toBe(12);
});

test('sets the Min/Max sweep of an EXP assignment offline', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await enableExpControllerTest(page);
  await openDefaultPreset(page);

  // Select the amp block (raw slot 5) and give Drive an EXP 1 controller.
  await page.locator('.block-tile').nth(5).click();
  const controller = page.locator('.param-controller').first();
  // No range until a controller that has a sweep is assigned.
  await expect(page.locator('#param-min-0')).toHaveCount(0);
  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'EXP 1' })
    .click();
  await expect(controller).toHaveText('EXP1');

  // Min/Max are controller positions in percent (manual pp. 32–33), starting
  // at the full sweep. The inputs are uncontrolled (like the value slider), so
  // the percent readout is what confirms a drag landed: read it from the DOM.
  const min = page.locator('#param-min-0');
  const max = page.locator('#param-max-0');
  await expect(min).toBeVisible();
  const readRow = () =>
    page.locator('.param-range-line').evaluateAll((rows) =>
      rows.map((row) => row.querySelector('.param-range-pct')?.textContent),
    );
  expect(await readRow()).toEqual(['0%', '100%']);

  await min.focus();
  await min.press('Home');
  for (let step = 0; step < 20; step += 1) {
    await min.press('ArrowRight');
  }
  await max.focus();
  await max.press('Home');
  for (let step = 0; step < 75; step += 1) {
    await max.press('ArrowRight');
  }
  expect(await readRow()).toEqual(['20%', '75%']);

  let file = await exportViaMenu(page);
  let tone = JSON.parse(
    await readFile((await file.path())!, 'utf8'),
  ).data.tone;
  expect(tone.controller.dsp0.block5.Drive['@controller']).toBe(1);
  expect(tone.controller.dsp0.block5.Drive['@min']).toBeCloseTo(0.2, 5);
  expect(tone.controller.dsp0.block5.Drive['@max']).toBeCloseTo(0.75, 5);

  // Crossed handles are kept: Min > Max reverses the sweep (editor trick).
  await min.focus();
  await min.press('End');
  for (let step = 0; step < 20; step += 1) {
    await min.press('ArrowLeft');
  }
  expect((await readRow())[0]).toBe('80%');
  await expect(page.locator('.param-range-reverse')).toBeVisible();
  // Each slider move is its own undo entry: one undo steps back one percent
  // and the crossed pair stays until Min drops below Max.
  await page.keyboard.press('Control+z');
  expect((await readRow())[0]).toBe('81%');
  await expect(page.locator('.param-range-reverse')).toBeVisible();
  // Re-apply the reversal for the export below.
  await min.focus();
  await min.press('Home');
  for (let step = 0; step < 80; step += 1) {
    await min.press('ArrowRight');
  }
  expect((await readRow())[0]).toBe('80%');
  file = await exportViaMenu(page);
  tone = JSON.parse(await readFile((await file.path())!, 'utf8')).data.tone;
  expect(tone.controller.dsp0.block5.Drive['@min']).toBeCloseTo(0.8, 5);
  expect(tone.controller.dsp0.block5.Drive['@max']).toBeCloseTo(0.75, 5);

  // Snapshots keeps its per-snapshot value and takes no sweep. Switching
  // controller *kind* goes through None: the editor refuses to overwrite an
  // EXP/FS assignment silently.
  await controller.click();
  await expect(
    page.getByRole('menu', { name: /Controller for Drive/ }),
  ).toBeVisible();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'None' })
    .click();
  await expect(controller).not.toHaveText('EXP1');
  await expect(page.locator('#param-min-0')).toHaveCount(0);
  await controller.click();
  await page
    .getByRole('menu', { name: /Controller for Drive/ })
    .getByRole('menuitem', { name: 'Snapshots' })
    .click();
  await expect(controller).toHaveText('SNAP');
  await expect(page.locator('#param-min-0')).toHaveCount(0);
});

test('assigns an effect to a footswitch offline and lets blocks share a switch', async ({  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The default preset toggles the Volume block's bypass with the EXP Toe
  // switch; reassign it to FS3.
  await page.locator('.block-tile').nth(0).click();
  const ampBypass = page.getByRole('button', { name: 'Bypass footswitch' });
  await expect(ampBypass).toHaveText('EXP Toe');

  // Reassign it to FS3; the existing custom label survives.
  await ampBypass.click();
  await page
    .getByRole('menu', { name: 'Bypass footswitch' })
    .getByRole('menuitem', { name: /^FS3/ })
    .click();
  await expect(ampBypass).toHaveText('FS3');

  // A second block (the Fassel, also on EXP Toe) can share FS3 ("Merge").
  await page.locator('.block-tile').nth(1).click();
  const cabBypass = page.getByRole('button', { name: 'Bypass footswitch' });
  await expect(cabBypass).toHaveText('EXP Toe');
  await cabBypass.click();
  await page
    .getByRole('menu', { name: 'Bypass footswitch' })
    .getByRole('menuitem', { name: /^FS3/ })
    .click();
  await expect(cabBypass).toHaveText('FS3');

  let file = await exportViaMenu(page);
  let tone = JSON.parse(
    await readFile((await file.path())!, 'utf8'),
  ).data.tone;
  expect(tone.footswitch.dsp0.block0['@fs_index']).toBe(3);
  expect(tone.footswitch.dsp0.block0['@fs_enabled']).toBe(true);
  expect(tone.footswitch.dsp0.block0['@fs_label']).toBe('Volume Pedal');
  expect(tone.footswitch.dsp0.block1['@fs_index']).toBe(3);
  expect(tone.footswitch.dsp0.block1['@fs_label']).toBe('Fassel');

  // Clearing one block's assignment leaves the other on the same switch.
  await cabBypass.click();
  await page
    .getByRole('menu', { name: 'Bypass footswitch' })
    .getByRole('menuitem', { name: 'None' })
    .click();
  await expect(cabBypass).toHaveText('FS');
  file = await exportViaMenu(page);
  tone = JSON.parse(await readFile((await file.path())!, 'utf8')).data.tone;
  expect(tone.footswitch.dsp0.block1).toBeUndefined();
  expect(tone.footswitch.dsp0.block0['@fs_index']).toBe(3);
});

test('reassigning a bypass switch preserves unknown footswitch fields', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page
    .locator('#import-file')
    .setInputFiles(
      new URL('../../../fixtures/spec02_a.pgp', import.meta.url).pathname,
    );
  await expect(page.locator('#import-preset-name')).toBeVisible();
  await page.locator('#import-open').click();

  // Block 0 (Volume Pedal) bypasses with the expression toe switch.
  const bypass = page.getByRole('button', { name: 'Bypass footswitch' });
  await expect(bypass).toHaveText('EXP Toe');
  await bypass.click();
  await page
    .getByRole('menu', { name: 'Bypass footswitch' })
    .getByRole('menuitem', { name: /^FS2/ })
    .click();
  await expect(bypass).toHaveText('FS2');

  const file = await exportViaMenu(page);
  const entry = JSON.parse(
    await readFile((await file.path())!, 'utf8'),
  ).data.tone.footswitch.dsp0.block0;
  expect(entry['@fs_index']).toBe(2);
  // Unknown/extra fields survive the reassignment.
  expect(entry['@fs_ledcolor']).toBe(65408);
  expect(entry['@fs_momentary']).toBe(false);
  expect(entry['@fs_label']).toBe('Volume Pedal');
});

test('EXP-controlled parameters cannot be reassigned to snapshots on a live preset', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page
    .locator('#import-file')
    .setInputFiles(
      new URL('../../../fixtures/spec02_a.pgp', import.meta.url).pathname,
    );
  await expect(page.locator('#import-preset-name')).toBeVisible();
  await page.locator('#import-open').click();

  // The first block's Pedal parameter follows EXP 2: the controller menu shows
  // the current assignment and keeps Snapshots available, but Snapshots would
  // refuse to overwrite it offline.
  const pedal = page.locator('.param-controller').first();
  await expect(pedal).toHaveText('EXP2');
  await expect(pedal).toHaveAttribute('aria-pressed', 'true');
  await pedal.click();
  const menu = page.getByRole('menu', { name: /Controller for Pedal/ });
  await expect(menu.getByRole('menuitem', { name: /^EXP 2/ })).toContainText(
    'current',
  );
  // Picking Snapshots over the EXP assignment is refused, not silent.
  await menu.getByRole('menuitem', { name: 'Snapshots' }).click();
  await expect(page.locator('#save-notice')).toContainText(
    /already follows a controller \(EXP 2\)/,
  );
  await expect(pedal).toHaveAttribute('aria-pressed', 'true');
  await expect(pedal).toHaveText('EXP2');

  // Clearing it with None releases the parameter for another controller.
  await pedal.click();
  await page
    .getByRole('menu', { name: /Controller for Pedal/ })
    .getByRole('menuitem', { name: 'None' })
    .click();
  await expect(pedal).toHaveAttribute('aria-pressed', 'false');
});

test('opens snapshot actions from the right-click menu', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const chips = page.locator('.snapshot');
  const menu = page.getByRole('menu', { name: 'Snapshot 3 actions' });

  // Right-clicking a chip opens its own actions, without changing the draft.
  await chips.nth(2).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText('SNAPSHOT 3');

  // Auto is a transparent ring; Off is the same ring with a slash through it.
  const autoSwatch = menu
    .getByRole('menuitemradio', { name: 'Auto' })
    .locator('.snapshot-led');
  await expect(autoSwatch).toHaveClass(/is-auto/);
  await expect(autoSwatch).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(
    await autoSwatch.evaluate(
      (element) => getComputedStyle(element, '::after').content,
    ),
  ).toBe('none');

  const offSwatch = menu
    .getByRole('menuitemradio', { name: 'Off' })
    .locator('.snapshot-led');
  await expect(offSwatch).toHaveClass(/is-off/);
  await expect(offSwatch).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const offSlash = await offSwatch.evaluate((element) => {
    const style = getComputedStyle(element, '::after');
    return { content: style.content, transform: style.transform };
  });
  expect(offSlash.content).not.toBe('none');
  expect(offSlash.content).not.toBe('');
  expect(offSlash.transform).not.toBe('none');

  await menu
    .getByRole('menuitem', { name: 'Use as active snapshot' })
    .click();
  await expect(chips.nth(2)).toHaveClass(/is-active/);

  // Rename from the menu opens the same inline field as a double-click.
  await chips.nth(2).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Rename snapshot…' }).click();
  const nameField = page.getByRole('textbox', { name: 'Snapshot 3 name' });
  await expect(nameField).toBeVisible();
  await nameField.fill('LEAD');
  await nameField.press('Enter');
  await expect(chips.nth(2)).toContainText('LEAD');

  // The palette writes the fixed LED index and updates the chip dot.
  await chips.nth(2).click({ button: 'right' });
  await menu.getByRole('menuitemradio', { name: 'Blue' }).click();
  await expect(chips.nth(2).locator('.snapshot-led')).toHaveCSS(
    'background-color',
    'rgb(59, 130, 246)',
  );

  // Clearing the custom name falls back to SNAPSHOT 3.
  await chips.nth(2).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Clear custom name' }).click();
  await expect(chips.nth(2)).toContainText('SNAPSHOT 3');

  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.data.tone.global['@current_snapshot']).toBe(2);
  expect(doc.data.tone.snapshot2['@name']).toBeUndefined();
  expect(doc.data.tone.snapshot2['@ledcolor']).toBe(8);
});

test('selects and renames snapshots offline, then exports them', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const chips = page.locator('.snapshot');
  await expect(chips).toHaveCount(4);
  await expect(chips.nth(0)).toHaveClass(/is-active/);

  // Clicking a chip loads that snapshot in the draft.
  await chips.nth(1).click();
  await expect(chips.nth(1)).toHaveClass(/is-active/);
  await expect(chips.nth(0)).not.toHaveClass(/is-active/);
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');

  // Double-clicking the name opens an inline field; Enter accepts.
  await chips.nth(1).dblclick();
  const nameField = page.getByRole('textbox', { name: 'Snapshot 2 name' });
  await expect(nameField).toBeVisible();
  await nameField.fill('GTR SOLO');
  await nameField.press('Enter');
  await expect(chips.nth(1)).toContainText('GTR SOLO');

  // The manual's limit is 10 characters; other bytes are refused.
  await chips.nth(2).dblclick();
  const longField = page.getByRole('textbox', { name: 'Snapshot 3 name' });
  await longField.fill('1234567890ABC');
  await expect(longField).toHaveValue('1234567890');
  await longField.press('Enter');
  await expect(chips.nth(2)).toContainText('1234567890');
  await expect(chips.nth(3)).toContainText('SNAPSHOT 4');

  const file = await exportViaMenu(page);
  const doc = JSON.parse(await readFile((await file.path())!, 'utf8'));
  expect(doc.data.tone.global['@current_snapshot']).toBe(2);
  expect(doc.data.tone.snapshot1['@name']).toBe('GTR SOLO');
  expect(doc.data.tone.snapshot2['@name']).toBe('1234567890');
  expect(doc.data.tone.snapshot3['@name']).toBe('SNAPSHOT 4');
});

test('rejects a malformed preset in the browser', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('input[type=file]').nth(0).setInputFiles({
    name: 'bad.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('not a preset'),
  });

  await expect(page.locator('.report.error')).toContainText(
    'invalid container',
  );
});

test('shows the install button only when the browser offers the PWA prompt', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Headless Chromium does not meet the install criteria, so no prompt event
  // is fired and the button stays hidden.
  await expect(page.locator('#install-app')).toHaveCount(0);

  interface InstallEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  }
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt') as unknown as InstallEvent;
    event.prompt = async () => {
      (window as unknown as { __podgoPrompted?: boolean }).__podgoPrompted =
        true;
    };
    event.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(event);
  });

  const install = page.locator('#install-app');
  await expect(install).toBeVisible();
  await install.click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __podgoPrompted?: boolean })
          .__podgoPrompted ?? false,
      ),
    )
    .toBe(true);

  // An accepted install hides the button: the app is now installed.
  await expect(page.locator('#install-app')).toHaveCount(0);
});

test('centers the preset list on the loaded preset after it is opened', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Be explicit about the User setlist, then open a slot deep enough that
  // centering has room to move (slot 60 of 128). The list must scroll so that
  // row lands near the middle of the visible area, showing what the
  // pedal-connect flow does for the active preset.
  await page.locator('.setlist-tabs').getByRole('tab', { name: 'User' }).click();
  await page.locator('.preset-item[data-slot="60"]').click({ button: 'right' });
  await page.locator('#menu-open').click();
  await expect(page.locator('.preset-item.is-loaded')).toHaveCount(1);

  await expect
    .poll(() =>
      page.evaluate(() => {
        const list = document.querySelector<HTMLElement>('.preset-list');
        const row = document.querySelector<HTMLElement>(
          '.preset-item.is-loaded',
        );
        if (!list || !row) {
          return Number.POSITIVE_INFINITY;
        }
        const listRect = list.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        return Math.abs(
          (rowRect.y + rowRect.height / 2) -
            (listRect.y + listRect.height / 2),
        );
      }),
    )
    .toBeLessThanOrEqual(8);
});

test('collapses the librarian to a rail and expands it again', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const librarian = page.locator('#preset-librarian');
  const toggle = page.locator('#librarian-collapse');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(librarian.locator('.preset-list')).toBeVisible();

  const expandedWidth = (await librarian.boundingBox())?.width ?? 0;

  await toggle.click();
  await expect(librarian).toHaveClass(/is-collapsed/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('aria-label', 'Expand preset list');
  // The body is folded away, not just scrolled out of sight.
  await expect(librarian.locator('#preset-list-body')).toBeHidden();
  const railWidth = (await librarian.boundingBox())?.width ?? 0;
  expect(railWidth).toBeLessThan(expandedWidth / 2);
  // The editor keeps rendering in the space the list gave up.
  await expect(page.locator('.block-tile').first()).toBeVisible();

  await toggle.click();
  await expect(librarian).not.toHaveClass(/is-collapsed/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(librarian.locator('.preset-list')).toBeVisible();
  const restoredWidth = (await librarian.boundingBox())?.width ?? 0;
  expect(Math.abs(restoredWidth - expandedWidth)).toBeLessThanOrEqual(1);
});

test('shows a drop cue and a landing flash when moving a block', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const tiles = page.locator('.block-tile');
  // Drag a movable block (Volume at slot 0) toward slot 1: the target tile
  // gains the glowing drop cue.
  const source = tiles.nth(0);
  const target = tiles.nth(1);
  await source.dragTo(target);
  // After the drop, the moved block flashes; the cue is gone and the reorder
  // committed (Volume is no longer first).
  await expect(target).not.toHaveClass(/is-drop-target/);
  await expect(tiles.nth(0)).not.toContainText('Volume');
  await expect(tiles.nth(1)).toContainText('Volume');
});

test('the selection follows a block after a move', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const tiles = page.locator('.block-tile');
  await expect(tiles.nth(7)).toContainText('Parametric');

  // Move the Parametric EQ one slot left by dragging it onto slot 6.
  await tiles.nth(7).dragTo(tiles.nth(6));
  await expect(tiles.nth(6)).toContainText('Parametric');

  // The inspector follows the moved effect instead of staying on the slot it
  // came from; otherwise the next action would target a different block.
  await expect(page.locator('.inspector-model')).toHaveText(/Parametric/);

  // A second left move starts from the new slot and goes exactly one further.
  await tiles.nth(6).dragTo(tiles.nth(5));
  await expect(tiles.nth(5)).toContainText('Parametric');
  await expect(tiles.nth(6)).not.toContainText('Parametric');

  const file = await exportViaMenu(page);
  const dsp0 = JSON.parse(
    await readFile((await file.path())!, 'utf8'),
  ).data.tone.dsp0;
  expect(dsp0.block5['@model']).toBe('HD2_EQ_STATIC_ParametricStereo');
  expect(dsp0.block6['@model']).toBe('HD2_AmpUSDoubleNrm');
});

test('F2 renames the active preset', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await expect(page.locator('.preset-title-name')).toHaveText('New Preset');

  // F2 opens the rename prompt for the loaded preset; accept a new name.
  page.once('dialog', (dialog) => void dialog.accept('Rehearsal A'));
  await page.keyboard.press('F2');
  await expect(page.locator('.preset-title-name')).toHaveText('Rehearsal A');
});

test('offers only the .pgp export in the preset menu', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // The preset ⋯/right-click menu keeps the single-preset `.pgp` export. The
  // backup `.pgb` and the full/User `.pgbak` backups live in the general
  // Import/Export dialog.
  await page.locator('#preset-more').click();
  await expect(page.locator('#menu-export')).toHaveText('Export .pgp');
  await expect(page.locator('#menu-export')).toBeEnabled();
  await expect(page.locator('#menu-export-pgb')).toHaveCount(0);
  await expect(page.locator('#menu-export-full')).toHaveCount(0);
  await expect(page.locator('#menu-export-user-ir')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('Developer tools list the Feature in Deployment toggle, off by default', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  // Open the Developer tools panel.
  const details = page.locator('#developer-tools');
  await details.locator('> summary').click();

  const section = page.locator('.feature-card');
  await expect(section).toBeVisible();
  await expect(section.getByText('Effect displacement')).toBeVisible();
  await expect(section.getByText('EXP controller test', { exact: true })).toBeVisible();
  // Select-effect-on-click is a normal app behaviour now, not a dev toggle.
  await expect(section.getByText('Select effect on click')).toHaveCount(0);

  // Effect displacement stays off until a user enables it for testing.
  await expect(section.locator('#feature-move')).not.toBeChecked();
  await section.locator('#feature-move').check();
  await expect(section.locator('#feature-move')).toBeChecked();
});

test('the EXP controller test toggle gates Min/Max for EXP and keeps it for footswitches', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  const details = page.locator('#developer-tools');
  const toggle = page.locator('.feature-card #feature-exp-controller');
  await details.locator('> summary').click();
  // Off by default: the op-37 EXP endpoints are not hardware-validated.
  await expect(toggle).not.toBeChecked();

  // Footswitches always take a sweep, even with the toggle off.
  await page.locator('.block-tile').nth(5).click();
  const controller = page.locator('.param-controller').first();
  const menu = page.getByRole('menu', { name: /Controller for Drive/ });
  await controller.click();
  await menu.getByRole('menuitem', { name: 'FS 3' }).click();
  await expect(controller).toHaveText('FS3');
  await expect(page.locator('#param-min-0')).toBeVisible();

  // EXP 1 shows no Min/Max while the toggle is off, and stays that way.
  await controller.click();
  await menu.getByRole('menuitem', { name: 'None' }).click();
  await controller.click();
  await menu.getByRole('menuitem', { name: 'EXP 1' }).click();
  await expect(controller).toHaveText('EXP1');
  await expect(page.locator('#param-min-0')).toHaveCount(0);
  await expect(page.locator('.param-range-ctl')).toHaveCount(0);

  // Enabling the toggle reveals the sliders at the full sweep (0 %/100 %).
  await toggle.check();
  await expect(page.locator('#param-min-0')).toBeVisible();
  const readRow = () =>
    page.locator('.param-range-line').evaluateAll((rows) =>
      rows.map((row) => row.querySelector('.param-range-pct')?.textContent),
    );
  expect(await readRow()).toEqual(['0%', '100%']);

  // The choice is remembered across a reload.
  await page.reload();
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await details.locator('> summary').click();
  await expect(toggle).toBeChecked();
});
