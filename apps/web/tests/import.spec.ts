import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

/** Export the open preset through its ⋯ menu (Export is no longer a button). */
async function exportViaMenu(page: Page): Promise<Download> {
  await page.locator('#preset-more').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#menu-export').click(),
  ]);
  return download;
}

// Synthetic POD Go Edit files. They use the observed shapes (L6Preset,
// L6Setlist, AF6L header + zlib members + IDGP directory) but contain only
// invented names, so the repository never ships a personal backup.

interface ToneOptions {
  name: string;
}

function tone({ name }: ToneOptions) {
  const dsp0: Record<string, unknown> = {
    input: {
      '@input': 3,
      '@model': 'P34_AppDSPFlowInput',
      noiseGate: true,
      threshold: -48,
      decay: 0.5,
    },
  };
  dsp0.block0 = {
    '@enabled': true,
    '@model': 'HD2_VolPanVolStereo',
    '@no_snapshot_bypass': false,
    '@position': 0,
    '@type': 0,
    Pedal: 1,
    VolumeTaper: false,
  };
  dsp0.block1 = {
    '@enabled': true,
    '@fs_enabled': true,
    '@fs_index': 2,
    '@fs_label': 'Wah',
    '@model': 'HD2_WahFasselStereo',
    '@no_snapshot_bypass': false,
    '@position': 1,
    '@type': 0,
    FcHigh: 2155,
    FcLow: 455,
    Level: 0,
    Mix: 1,
    Pedal: 0.5,
  };
  for (let index = 2; index < 10; index += 1) {
    dsp0[`block${index}`] = { '@position': index };
  }
  dsp0.output = {
    '@model': 'P34_AppDSPFlowOutput',
    '@output': 1,
    gain: 0,
    pan: 0.5,
  };
  return {
    controller: {
      dsp0: {
        block1: {
          Pedal: { '@controller': 1, '@min': 0, '@max': 1 },
        },
      },
    },
    dsp0,
    global: {
      '@current_snapshot': 0,
      '@model': '@global_params',
      '@pedalstate': 2,
      '@tempo': 120,
    },
    snapshot0: {
      '@name': 'SNAPSHOT 1',
      '@pedalstate': 2,
      '@tempo': 120,
      '@valid': true,
    },
    snapshot1: { '@name': 'SNAPSHOT 2', '@valid': false },
    snapshot2: { '@name': 'SNAPSHOT 3', '@valid': false },
    snapshot3: { '@name': 'SNAPSHOT 4', '@valid': false },
    footswitch: {
      dsp0: {
        block1: {
          '@fs_enabled': true,
          '@fs_index': 2,
          '@fs_label': 'Wah',
        },
      },
    },
    meta: { name },
  };
}

function presetDocument(name: string) {
  return {
    data: {
      device: 2162696,
      device_version: 0x02500000,
      meta: { application: 'POD Go Edit', build_sha: 'v2.50-test', name },
      tone: tone({ name }),
    },
    meta: { original: 0, pbn: 0, premium: 0 },
    schema: 'L6Preset',
    version: 6,
  };
}

function presetBody(name: string) {
  return presetDocument(name).data;
}

function setlistDocument(name: string, presets: unknown[]) {
  return {
    data: { meta: { name }, presets },
    schema: 'L6Setlist',
    version: 2,
  };
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

function u64(value: number): Buffer {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer;
}

interface Member {
  tag: string;
  stored: Buffer;
  codec: number;
  original: number;
}

function member(tag: string, document: unknown): Member {
  const plain = Buffer.from(JSON.stringify(document), 'utf8');
  const stored = deflateSync(plain);
  return { tag, stored, codec: 1, original: plain.length };
}

/** A stored (uncompressed) member, for raw payloads such as an IR. */
function rawMember(tag: string, bytes: Buffer): Member {
  return { tag, stored: bytes, codec: 0, original: bytes.length };
}

const DEFAULT_TEST_GLOBALS = {
  DSP: { AmpOutSource: 1 },
  System: { TempoGlobal: 120 },
  Tuner: { Output: 0, RefFreq: 440 },
};

function buildPgb(
  setlists: { name: string; presets: unknown[] }[],
  extras: Member[] = [],
  globals: Record<string, unknown> = DEFAULT_TEST_GLOBALS,
): Buffer {
  const members: Member[] = [
    {
      tag: 'SLNM',
      stored: Buffer.from('Factory\0User\0', 'latin1'),
      codec: 0,
      original: 13,
    },
    member('GLOB', globals),
    ...setlists.map((setlist, index) =>
      member(`SL0${index}`, setlistDocument(setlist.name, setlist.presets)),
    ),
    ...extras,
  ];

  const headerLength = 48;
  let offset = headerLength;
  const records: {
    tag: string;
    offset: number;
    stored: Member;
  }[] = [];
  for (const item of members) {
    records.push({ tag: item.tag, offset, stored: item });
    offset += item.stored.length;
  }
  const directoryOffset = offset;

  const header = Buffer.alloc(headerLength);
  header.write('AF6L', 0, 'latin1');
  header.writeUInt32LE(1, 4);
  header.writeBigUInt64LE(BigInt(directoryOffset), 8);

  const directorySize = 8 + 24 + records.length * 36 + 4;
  const directory = Buffer.alloc(directorySize);
  directory.write('IDGP', 0, 'latin1');
  directory.writeUInt32LE(24, 4);
  // The 24-byte directory header body is reserved; records start at +32.
  let pos = 32;
  for (const record of records) {
    directory.writeUInt32LE(0, pos);
    const reversed = Buffer.from(record.tag, 'latin1').reverse();
    reversed.copy(directory, pos + 4);
    directory.writeBigUInt64LE(BigInt(record.offset), pos + 8);
    directory.writeBigUInt64LE(BigInt(record.stored.stored.length), pos + 16);
    directory.writeUInt32LE(record.stored.codec, pos + 24);
    directory.writeBigUInt64LE(BigInt(record.stored.original), pos + 28);
    pos += 36;
  }

  return Buffer.concat([
    header,
    ...members.map((item) => item.stored),
    directory,
  ]);
}

async function dispatchFileDrag(
  page: Page,
  events: ('dragenter' | 'dragover' | 'drop')[],
  name: string,
  content: string | Buffer,
  mimeType = 'application/json',
): Promise<void> {
  const bytes = Array.from(
    typeof content === 'string' ? Buffer.from(content, 'utf8') : content,
  );
  await page.locator('.preset-view').evaluate(
    (target, payload) => {
      const dt = new DataTransfer();
      dt.items.add(
        new File([new Uint8Array(payload.bytes)], payload.name, {
          type: payload.mimeType,
        }),
      );
      for (const type of payload.events) {
        target.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
      }
    },
    { events, name, bytes, mimeType },
  );
}

test('drops a .pgp file to replace the open User preset after confirmation', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  const pgp = JSON.stringify(presetDocument('Dropped Lead'));

  await dispatchFileDrag(page, ['dragenter', 'dragover'], 'Dropped Lead.pgp', pgp);
  await expect(page.locator('.preset-view')).toHaveClass(/is-drop-target/);
  await expect(page.locator('.preset-drop-overlay')).toContainText(
    'Drop .pgp preset to replace the open preset',
  );
  await expect(page.locator('.preset-drop-overlay')).toContainText(
    'You will be asked to confirm before the slot is replaced.',
  );

  const promptPromise = page.waitForEvent('dialog');
  const dropPromise = dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Dropped Lead.pgp',
    pgp,
  );
  const prompt = await promptPromise;
  expect(prompt.message()).toContain(
    'Replace User 01A “New Preset” with the dropped preset “Dropped Lead”?',
  );
  expect(prompt.message()).toContain('The pedal is not written.');
  await prompt.accept();
  await dropPromise;

  await expect(page.locator('.preset-title-name')).toHaveText('Dropped Lead');
  await expect(page.locator('#save-notice')).toContainText(
    'Replaced User 01A with “Dropped Lead” from dropped Dropped Lead.pgp as an offline copy.',
  );
  await expect(page.locator('.preset-drop-overlay')).toHaveCount(0);
  await expect(page.locator('.preset-view')).not.toHaveClass(/is-drop-target/);
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="0"] .preset-name'),
  ).toHaveText('Dropped Lead');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"] .preset-name'),
  ).toHaveText('Empty');
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
});

test('declining a dropped .pgp replacement leaves the open slot unchanged', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  const pgp = JSON.stringify(presetDocument('Dropped Lead'));

  const promptPromise = page.waitForEvent('dialog');
  const dropPromise = dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Dropped Lead.pgp',
    pgp,
  );
  const prompt = await promptPromise;
  expect(prompt.message()).toContain(
    'Replace User 01A “New Preset” with the dropped preset “Dropped Lead”?',
  );
  await prompt.dismiss();
  await dropPromise;

  await expect(page.locator('.preset-title-name')).toHaveText('New Preset');
  await expect(page.locator('#save-notice')).toContainText(
    'Drop import cancelled. User 01A was not changed.',
  );
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="0"] .preset-name'),
  ).toHaveText('New Preset');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"] .preset-name'),
  ).toHaveText('Empty');
  await expect(page.locator('.preset-drop-overlay')).toHaveCount(0);
});

test('drops a .pgp file into the currently open User slot, not the first empty one', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  const pgp = JSON.stringify(presetDocument('Test Clean'));

  // Import into User 01B through the dialog, which leaves it open.
  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'Test Clean.pgp',
    mimeType: 'application/json',
    buffer: Buffer.from(pgp),
  });
  await page.locator('#import-open').click();
  await expect(page.locator('.editor-source')).toContainText('User 01B');

  const dropped = JSON.stringify(presetDocument('Dropped Lead'));
  const promptPromise = page.waitForEvent('dialog');
  const dropPromise = dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Dropped Lead.pgp',
    dropped,
  );
  const prompt = await promptPromise;
  expect(prompt.message()).toContain(
    'Replace User 01B “Test Clean” with the dropped preset “Dropped Lead”?',
  );
  await prompt.accept();
  await dropPromise;

  await expect(page.locator('.preset-title-name')).toHaveText('Dropped Lead');
  await expect(page.locator('#save-notice')).toContainText(
    'Replaced User 01B with “Dropped Lead” from dropped Dropped Lead.pgp as an offline copy.',
  );
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="0"] .preset-name'),
  ).toHaveText('New Preset');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"] .preset-name'),
  ).toHaveText('Dropped Lead');
});

test('rejects dropping a .pgp file while a read-only Factory preset is open', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await page.getByRole('tab', { name: /^Factory/ }).click();
  await page
    .locator('.preset-item[data-setlist="0"][data-slot="0"]')
    .click();
  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');

  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Dropped Lead.pgp',
    JSON.stringify(presetDocument('Dropped Lead')),
  );

  await expect(page.locator('#save-notice')).toContainText(
    'Cannot import “Dropped Lead.pgp”: Factory 01A is read-only; open a User preset to replace with the dropped .pgp file.',
  );
  expect(dialogs).toEqual([]);
  await expect(page.locator('.preset-title-name')).toHaveText('US Deluxe Nrm');
  await page.getByRole('tab', { name: /^User/ }).click();
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="0"] .preset-name'),
  ).toHaveText('New Preset');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"] .preset-name'),
  ).toHaveText('Empty');
});

test('rejects dropped files that are not valid .pgp presets', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  const title = page.locator('.preset-title-name');
  const before = await title.textContent();

  // Wrong extension: rejected before reading, even if the bytes are JSON.
  await dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Not a preset.pgb',
    JSON.stringify(presetDocument('Ignored')),
  );
  await expect(page.locator('#save-notice')).toContainText(
    'Cannot import “Not a preset.pgb”: only .pgp preset files can be dropped here',
  );
  await expect(title).toHaveText(before ?? '');

  // Valid extension, malformed JSON.
  await dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Broken.pgp',
    '{not valid json',
  );
  await expect(page.locator('#save-notice')).toContainText(
    'Cannot import “Broken.pgp”',
  );
  await expect(title).toHaveText(before ?? '');

  // A .pgb backup renamed to .pgp is still not a single preset.
  const backup = buildPgb([
    { name: 'Factory', presets: [{}, {}, {}, {}, {}] },
    { name: 'User', presets: [presetBody('Backup Lead')] },
  ]);
  await dispatchFileDrag(
    page,
    ['dragenter', 'dragover', 'drop'],
    'Renamed.pgp',
    backup,
    'application/octet-stream',
  );
  await expect(page.locator('#save-notice')).toContainText(
    'Cannot import “Renamed.pgp”: the file is a .pgb backup, not a .pgp preset',
  );
  await expect(title).toHaveText(before ?? '');
  await expect(
    page.locator('.preset-item[data-setlist="1"][data-slot="1"] .preset-name'),
  ).toHaveText('Empty');
});

test('opens .pgp and .pgb files without device writes', async ({ page }) => {
  const pgp = presetDocument('Test Clean');
  const pgb = buildPgb([
    {
      name: 'Factory',
      presets: [presetBody('Factory Clean'), {}, {}, {}, {}],
    },
    {
      name: 'User',
      presets: [{}, {}, {}, {}, {}, presetBody('User Lead')],
    },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await expect(page.locator('#import-dialog-title')).toBeVisible();
  await page.locator('#import-file').setInputFiles({
    name: 'Test Clean.pgp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(pgp)),
  });
  await expect(page.locator('#import-preset-name')).toHaveText('Test Clean');
  await expect(page.locator('#import-summary')).toContainText(
    'POD Go (0x210008) / 2.50',
  );
  await expect(page.locator('#import-detail')).toContainText(
    '1 footswitch assignment(s)',
  );
  await page.locator('#import-open').click();

  await expect(page.locator('.preset-title-name')).toHaveText('Test Clean');
  await expect(page.locator('.block-tile')).toHaveCount(10);
  await expect(page.locator('.editor-source')).toContainText('User 01B');
  // Imported presets have no l6-helix body and no pedal is connected, so the
  // raw .bin download and the write guard are absent; the JSON copy is still
  // editable and exports as .pgp.
  await expect(page.locator('#arm-writes')).toHaveCount(0);
  await expect(page.locator('#download-preset')).toBeDisabled();

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await expect(page.locator('.import-setlist-tab').nth(0)).toContainText(
    'Factory (1)',
  );
  await expect(page.locator('.import-setlist-tab').nth(1)).toContainText(
    'User (1)',
  );

  await page.locator('.import-setlist-tab').nth(1).click();
  await page.locator('.import-slot[data-slot="5"]').click();
  await expect(page.locator('#import-detail')).toContainText('User Lead');
  await page.locator('#import-open').click();

  await expect(page.locator('.preset-title-name')).toHaveText('User Lead');
  await expect(page.locator('.editor-source')).toContainText('User 02B');
  await expect(page.locator('#download-preset')).toBeDisabled();
});


test('labels a standard POD Go (0x210007) preset by name', async ({ page }) => {
  // Community/official-app presets carry device 0x210007 (the standard POD Go
  // id); it must read as "POD Go", not a raw "device 0x210007".
  const pgp = presetDocument('Standard Go');
  pgp.data.device = 2162695;
  pgp.data.device_version = 0x01110000;
  pgp.data.meta.build_sha = 'v1.10-113-gb7e0145';

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'Standard Go.pgp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(pgp)),
  });
  await expect(page.locator('#import-preset-name')).toHaveText('Standard Go');
  await expect(page.locator('#import-summary')).toContainText(
    'POD Go (0x210007) / 1.11',
  );
});

test('edits an imported preset offline and exports a .pgp', async ({ page }) => {
  const pgp = presetDocument('Test Clean');
  // An unknown field must survive the round trip untouched.
  (pgp.data.tone.dsp0.block1 as Record<string, unknown>)['@custom_tag'] =
    'keep-me';

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'Test Clean.pgp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(pgp)),
  });
  await expect(page.locator('#import-preset-name')).toHaveText('Test Clean');
  await page.locator('#import-open').click();

  // The preset is an offline copy: export is offered, device writes are not.
  await expect(page.locator('.readonly-chip')).toHaveText('offline');
  // Export is offered through the preset menu, not as a toolbar button.
  await page.locator('#preset-more').click();
  await expect(page.locator('#menu-export')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#arm-writes')).toHaveCount(0);

  // Edit the Wah Mix (catalog index 3, a 0..1 knob shown on the 0-10 scale)
  // through the value field at the end of its slider. The change is a draft
  // until Export.
  await page.locator('.block-tile').nth(1).click();
  await page.locator('#param-value-3').click();
  await expect(page.locator('#param-input-3')).toBeVisible();
  await page.locator('#param-input-3').fill('2.5');
  await page.locator('#param-input-3').press('Enter');
  await expect(page.locator('.readonly-chip')).toHaveText('unsaved changes');
  await expect(page.locator('.report.log')).toContainText('Draft:');

  // Rename the offline copy through the Advanced preset actions dialog (the
  // toolbar Rename button is hidden on narrow layouts).
  await page.locator('#developer-tools > summary').click();
  await page.locator('#preset-actions').click();
  await page.locator('#rename-name').fill('Renamed Clean');
  await page.locator('#rename-local').click();
  await expect(page.locator('.preset-title-name')).toHaveText('Renamed Clean');
  await page.getByRole('button', { name: 'Close' }).first().click();

  // Export and inspect the JSON.
  const download = await exportViaMenu(page);
  expect(download.suggestedFilename()).toBe('Renamed_Clean.pgp');
  const path = await download.path();
  const exported = JSON.parse(readFileSync(path ?? '', 'utf8'));
  expect(exported.schema).toBe('L6Preset');
  expect(exported.version).toBe(6);
  expect(exported.data.meta.name).toBe('Renamed Clean');
  expect(exported.data.device).toBe(2162696);
  expect(exported.data.tone.dsp0.block1.Mix).toBeCloseTo(0.25, 6);
  expect(exported.data.tone.dsp0.block1['@custom_tag']).toBe('keep-me');
  expect(exported.data.tone.dsp0.block1.FcHigh).toBe(2155);
  expect(exported.data.tone.snapshot0['@name']).toBe('SNAPSHOT 1');
  await expect(page.locator('.readonly-chip')).toHaveText('offline');

  // The exported file re-opens in this reader with the edited values.
  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'Renamed Clean.pgp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(exported)),
  });
  await expect(page.locator('#import-preset-name')).toHaveText('Renamed Clean');
  await page.locator('#import-open').click();
  await page.locator('.block-tile').nth(1).click();
  await page.locator('#param-value-3').click();
  await expect(page.locator('#param-input-3')).toHaveValue('2.5');
  await page.locator('#param-input-3').press('Escape');

  // A preset opened from a .pgb is exported with the observed .pgp envelope.
  const pgb = buildPgb([
    { name: 'Factory', presets: [presetBody('Factory Clean')] },
    { name: 'User', presets: [{}, {}, {}, {}, {}, presetBody('User Lead')] },
  ]);
  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await page.locator('.import-setlist-tab').nth(1).click();
  await page.locator('.import-slot[data-slot="5"]').click();
  await expect(page.locator('#import-detail')).toContainText('User Lead');
  await page.locator('#import-open').click();

  const backupExport = await exportViaMenu(page);
  expect(backupExport.suggestedFilename()).toBe('User_Lead.pgp');
  const backupPath = await backupExport.path();
  const fromBackup = JSON.parse(readFileSync(backupPath ?? '', 'utf8'));
  expect(fromBackup.schema).toBe('L6Preset');
  expect(fromBackup.version).toBe(6);
  expect(fromBackup.meta).toEqual({ original: 0, pbn: 0, premium: 0 });
  expect(fromBackup.data.meta.name).toBe('User Lead');
  expect(fromBackup.data.tone.dsp0.block1.Mix).toBe(1);
});

/** Read the `AF6L` directory of an exported backup (synthetic files only). */
function readPgbMembers(bytes: Buffer) {
  const directoryOffset = Number(bytes.readBigUInt64LE(8));
  expect(bytes.toString('latin1', 0, 4)).toBe('AF6L');
  expect(bytes.toString('latin1', directoryOffset, directoryOffset + 4)).toBe(
    'IDGP',
  );
  const headerLength = bytes.readUInt32LE(directoryOffset + 4);
  let pos = directoryOffset + 8 + headerLength;
  const members: {
    tag: string;
    offset: number;
    size: number;
    codec: number;
    original: number;
    stored: Buffer;
  }[] = [];
  while (pos + 36 <= bytes.length) {
    const tag = Buffer.from(bytes.subarray(pos + 4, pos + 8))
      .reverse()
      .toString('latin1');
    if (!/^[A-Z0-9]{4}$/.test(tag)) {
      break;
    }
    const offset = Number(bytes.readBigUInt64LE(pos + 8));
    const size = Number(bytes.readBigUInt64LE(pos + 16));
    members.push({
      tag,
      offset,
      size,
      codec: bytes.readUInt32LE(pos + 24),
      original: Number(bytes.readBigUInt64LE(pos + 28)),
      stored: bytes.subarray(offset, offset + size),
    });
    pos += 36;
  }
  return { directoryOffset, members };
}

test('exports a .pgb with the edited slot and untouched members', async ({
  page,
}) => {
  const pgb = buildPgb([
    { name: 'Factory', presets: [presetBody('Factory Clean')] },
    { name: 'User', presets: [{}, {}, {}, {}, {}, presetBody('User Lead')] },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await page.locator('.import-setlist-tab').nth(1).click();
  await page.locator('.import-slot[data-slot="5"]').click();
  await page.locator('#import-open').click();

  // Change the Wah Mix before exporting the backup that this preset came from.
  await page.locator('.block-tile').nth(1).click();
  await page.locator('#param-value-3').click();
  await page.locator('#param-input-3').fill('2.5');
  await page.locator('#param-input-3').press('Enter');

  // The preset came from a .pgb, so Import/Export offers the Backup (.pgb)
  // scope to rebuild that backup with this slot updated.
  await page.locator('#import-edit-file').click();
  await page.locator('#ie-mode-export').click();
  const backupScope = page
    .locator('.export-scope label', { hasText: 'Backup (.pgb)' })
    .locator('input[type="radio"]');
  await expect(backupScope).toBeEnabled();
  await backupScope.check();
  await expect(page.locator('#export-scope')).toContainText(
    'Export: backup (.pgb)',
  );

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-scope').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^podgo-backup-\d{4}-\d{2}-\d{2}\.pgb$/);
  const path = await download.path();
  const exported = readFileSync(path ?? '');
  const original = readPgbMembers(pgb);
  const rebuilt = readPgbMembers(exported);

  // Same members, same order: nothing was added or dropped.
  expect(rebuilt.members.map((member) => member.tag)).toEqual(
    original.members.map((member) => member.tag),
  );
  // Members that were not edited keep their exact stored bytes.
  for (const tag of ['SLNM', 'GLOB', 'SL00']) {
    const before = original.members.find((member) => member.tag === tag);
    const after = rebuilt.members.find((member) => member.tag === tag);
    expect(after?.codec).toBe(before?.codec);
    expect(after?.original).toBe(before?.original);
    expect(after?.stored.equals(before?.stored ?? Buffer.alloc(0))).toBe(true);
  }

  // Only the edited setlist was recompressed, and it carries the new value.
  const userBefore = original.members.find((member) => member.tag === 'SL01');
  const userAfter = rebuilt.members.find((member) => member.tag === 'SL01');
  expect(userAfter?.codec).toBe(1);
  expect(userAfter?.original).toBeGreaterThan(0);
  const userDocument = JSON.parse(
    inflateSync(userAfter?.stored ?? Buffer.alloc(0)).toString('utf8'),
  );
  expect(userDocument.schema).toBe('L6Setlist');
  expect(userDocument.data.presets[5].tone.dsp0.block1.Mix).toBeCloseTo(
    0.25,
    6,
  );
  expect(userDocument.data.presets[5].meta.name).toBe('User Lead');
  expect(userDocument.data.presets[0]).toEqual({});
  expect(userDocument.data.presets.length).toBe(128);
  expect(userDocument.data.presets[5].tone.dsp0.block1.FcHigh).toBe(2155);

  // The exported backup re-opens in this reader with the edited value.
  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'rebuilt.pgb',
    mimeType: 'application/octet-stream',
    buffer: exported,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await page.locator('.import-setlist-tab').nth(1).click();
  await page.locator('.import-slot[data-slot="5"]').click();
  await expect(page.locator('#import-detail')).toContainText('User Lead');
  await page.locator('#import-open').click();
  await expect(page.locator('.preset-title-name')).toHaveText('User Lead');
});

test('edits Global EQ in an imported backup and exports it in GLOB', async ({
  page,
}) => {
  const globals = {
    DSP: { AmpOutSource: 1, MasterVolSelect: 0 },
    EQ: {
      Enable: true,
      LowCut: 19.9,
      LowFreq: 110,
      LowGain: 0,
      LowQ: 0.707,
      MidFreq: 2000,
      MidGain: 0,
      MidQ: 0.707,
      HighFreq: 8000,
      HighGain: 0,
      HighQ: 0.707,
      HighCut: 20100,
    },
    System: { PodGoExp2FSAssign: false, TempoGlobal: 120 },
    Tuner: { Output: 0, RefFreq: 440 },
  };
  const pgb = buildPgb(
    [
      { name: 'Factory', presets: [presetBody('Factory Clean')] },
      { name: 'User', presets: [{}, {}, {}, {}, {}, presetBody('User Lead')] },
    ],
    [],
    globals,
  );

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await expect(page.locator('#global-settings')).toBeDisabled();

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await page.locator('.import-setlist-tab').nth(1).click();
  await page.locator('.import-slot[data-slot="5"]').click();
  await page.locator('#import-open').click();

  // Global settings only exist in the backup's GLOB member, so the header
  // button unlocks once a .pgb is open.
  await expect(page.locator('#global-settings')).toBeEnabled();
  await page.locator('#global-settings').click();
  const dialog = page.getByRole('dialog', { name: 'Global settings' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('The pedal is not written');
  await expect(page.locator('#global-eq-mid-gain')).toHaveValue('0');

  // A read of the real fw 2.50 GLOB gives the flat defaults; the flat reset
  // must restore them.
  await page.locator('#global-eq-low-gain').fill('3');
  await page.locator('#global-eq-reset').click();
  await expect(page.locator('#global-eq-low-gain')).toHaveValue('0');

  await page.locator('#global-eq-mid-gain').fill('4.5');
  await page.locator('#global-eq-enable').uncheck();
  await page.getByRole('tab', { name: 'Device' }).click();
  await expect(page.locator('#global-eq-mid-gain')).toBeHidden();
  await page.locator('#global-exp2-fs78').check();
  await page.getByRole('tab', { name: 'Global EQ' }).click();
  await expect(page.locator('#global-eq-mid-gain')).toBeVisible();
  await page.locator('#global-apply').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#save-notice')).toContainText(
    'Global settings updated',
  );

  await page.locator('#import-edit-file').click();
  await page.locator('#ie-mode-export').click();
  await page
    .locator('.export-scope label', { hasText: 'Backup (.pgb)' })
    .locator('input[type="radio"]')
    .check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-scope').click(),
  ]);
  const exported = readFileSync((await download.path()) ?? '');
  const original = readPgbMembers(pgb);
  const rebuilt = readPgbMembers(exported);

  // Only GLOB and the source setlist are recompressed; the other members
  // keep their stored bytes.
  for (const tag of ['SLNM', 'SL00']) {
    const before = original.members.find((member) => member.tag === tag);
    const after = rebuilt.members.find((member) => member.tag === tag);
    expect(after?.stored.equals(before?.stored ?? Buffer.alloc(0))).toBe(true);
  }

  const glob = rebuilt.members.find((member) => member.tag === 'GLOB');
  expect(glob?.codec).toBe(1);
  const document = JSON.parse(
    inflateSync(glob?.stored ?? Buffer.alloc(0)).toString('utf8'),
  );
  expect(document.EQ.MidGain).toBeCloseTo(4.5, 6);
  expect(document.EQ.Enable).toBe(false);
  expect(document.EQ.LowGain).toBe(0);
  expect(document.System.PodGoExp2FSAssign).toBe(true);
  // Keys the dialog does not edit survive the merge.
  expect(document.DSP.MasterVolSelect).toBe(0);
  expect(document.System.TempoGlobal).toBe(120);
  expect(document.Tuner.RefFreq).toBe(440);
});

test('shows the unofficial-project disclaimer', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  const disclaimer = page.locator('#unofficial-disclaimer');
  await expect(disclaimer).toContainText('Unofficial project');
  await expect(disclaimer).toContainText('not linked to the official POD Go Edit');
  await expect(disclaimer).toContainText('at your own risk');
});

test('drops the backup export when another preset becomes the working copy', async ({
  page,
}) => {
  const pgb = buildPgb([
    { name: 'Factory', presets: [presetBody('Factory Clean')] },
    { name: 'User', presets: [{}, {}, {}, {}, {}, presetBody('User Lead')] },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await page.locator('.import-setlist-tab').nth(1).click();
  await page.locator('.import-slot[data-slot="5"]').click();
  await page.locator('#import-open').click();

  // The preset came from the .pgb, so the Backup (.pgb) scope is available.
  const backupScope = page
    .locator('.export-scope label', { hasText: 'Backup (.pgb)' })
    .locator('input[type="radio"]');
  await page.locator('#import-edit-file').click();
  await page.locator('#ie-mode-export').click();
  await expect(backupScope).toBeEnabled();
  await page.keyboard.press('Escape');

  // Starting another preset replaces the working copy; the backup offer must
  // disappear so the new preset is never written into the imported slot.
  page.on('dialog', (dialog) => void dialog.accept());
  await page.locator('.preset-item[data-setlist="1"][data-slot="0"]').click();
  await page.locator('#import-edit-file').click();
  await page.locator('#ie-mode-export').click();
  await expect(backupScope).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.locator('#preset-more').click();
  await expect(page.locator('#menu-export')).toBeEnabled();
  await page.keyboard.press('Escape');
});

test('exports only the chosen parts of a .pgb backup', async ({ page }) => {
  const ir = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(24)]);
  const pgb = buildPgb(
    [
      { name: 'Factory', presets: [presetBody('Factory Clean')] },
      { name: 'User', presets: [{}, presetBody('User Lead')] },
    ],
    [rawMember('I000', ir)],
  );

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  // The content picker reports what the file holds.
  await expect(page.locator('#ie-content-factory')).toBeChecked();
  await expect(page.locator('#ie-content-user')).toBeChecked();
  await expect(page.locator('#ie-content-irs')).toBeChecked();

  // Export only the User setlist and its IR; drop Factory and globals.
  await page.locator('#ie-mode-export').click();
  await page.locator('#ie-content-factory').uncheck();
  await page.locator('#ie-content-globals').uncheck();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-backup-file').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    /^podgo-backup-\d{4}-\d{2}-\d{2}-user-irs\.pgb$/,
  );
  const exported = readFileSync((await download.path()) ?? '');
  const members = readPgbMembers(exported).members.map((item) => item.tag);
  expect(members).toContain('SL01');
  expect(members).toContain('I000');
  // Dropped parts are gone; the name table stays so the file remains readable.
  expect(members).not.toContain('SL00');
  expect(members).not.toContain('GLOB');
  expect(members).toContain('SLNM');

  // The subset re-opens in this reader with one setlist and the IR intact.
  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'user-only.pgb',
    mimeType: 'application/octet-stream',
    buffer: exported,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(1, {
    timeout: 30000,
  });
  await expect(page.locator('.import-setlist-tab').first()).toContainText(
    'User (1)',
  );
});

/** Re-parse the `SL01` User setlist member from exported bytes, as raw slots. */
function readPgbSetlists(bytes: Buffer) {
  const { members } = readPgbMembers(bytes);
  const member = members.find((m) => m.tag === 'SL01');
  if (!member) {
    return [];
  }
  const raw = member.codec === 1 ? inflateSync(member.stored) : member.stored;
  const doc = JSON.parse(raw.toString('utf8'));
  return doc.data.presets as Array<Record<string, unknown> | null>;
}

test('exports only the ticked User presets of a .pgb backup', async ({
  page,
}) => {
  const pgb = buildPgb([
    { name: 'Factory', presets: [presetBody('Factory Clean')] },
    {
      name: 'User',
      presets: [
        presetBody('User A'),
        presetBody('User B'),
        presetBody('User C'),
      ],
    },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });

  // Export with User ticked, but keep only slot 1 (the second User preset).
  await page.locator('#ie-mode-export').click();
  await page.locator('#ie-content-factory').uncheck();
  await page.locator('#ie-content-globals').uncheck();
  await page.locator('#ie-content-irs').uncheck();
  await page.locator('.import-slot[data-slot="1"]').click();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-backup-file').click(),
  ]);
  const exported = readFileSync((await download.path()) ?? '');
  const presets = readPgbSetlists(exported);
  // Only the ticked slot survives; the others are emptied to `{}`.
  expect((presets[1] as { meta?: { name?: string } } | null)?.meta?.name).toBe(
    'User B',
  );
  expect(presets[0]).toEqual({});
  expect(presets[2]).toEqual({});
});

test('exports a single ticked User preset as a .pgp', async ({ page }) => {
  const pgb = buildPgb([
    { name: 'Factory', presets: [] },
    {
      name: 'User',
      presets: [{}, {}, presetBody('Solo Lead')],
    },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });

  await page.locator('#ie-mode-export').click();
  await page.locator('#ie-content-factory').uncheck();
  await page.locator('#ie-content-globals').uncheck();
  await page.locator('#ie-content-irs').uncheck();
  // Tick exactly one User slot and drop the others.
  await page.locator('.import-slot[data-slot="2"]').click();

  await expect(page.locator('#export-single-pgp')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-single-pgp').click(),
  ]);
  expect(download.suggestedFilename()).toBe('Solo_Lead.pgp');
  const text = readFileSync((await download.path()) ?? '', 'utf8');
  const doc = JSON.parse(text);
  expect(doc.schema).toBe('L6Preset');
  expect(doc.data.meta.name).toBe('Solo Lead');
});

test('imports the selected setlists into the offline library', async ({
  page,
}) => {
  const pgb = buildPgb([
    { name: 'Factory', presets: [presetBody('Factory A')] },
    {
      name: 'User',
      presets: [{}, {}, {}, {}, {}, presetBody('User A'), presetBody('User B')],
    },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });

  // Unchecking Factory hides that setlist and narrows the bulk import.
  await page.locator('#ie-content-factory').uncheck();
  await expect(page.locator('.import-setlist-tab')).toHaveCount(1);
  await expect(page.locator('.import-setlist-tab').first()).toContainText(
    'User (2)',
  );
  await expect(page.locator('#import-library')).toContainText(
    'Import 2 preset(s)',
  );

  await page.locator('#import-library').click();
  await expect(page.locator('#save-notice')).toContainText(
    'Imported 2 preset(s)',
  );
  // The first imported User preset opens as an offline copy.
  await expect(page.locator('.preset-title-name')).toHaveText('User A');
  await expect(page.locator('.import-dialog')).toHaveCount(0);
});

test('imports only the ticked User slots of a .pgb backup', async ({
  page,
}) => {
  const pgb = buildPgb([
    { name: 'Factory', presets: [] },
    {
      name: 'User',
      presets: [{}, {}, {}, {}, {}, presetBody('User A'), presetBody('User B')],
    },
  ]);

  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);

  await page.locator('#import-edit-file').click();
  await page.locator('#import-file').setInputFiles({
    name: 'backup.pgb',
    mimeType: 'application/octet-stream',
    buffer: pgb,
  });
  await expect(page.locator('.import-setlist-tab')).toHaveCount(2, {
    timeout: 30000,
  });
  await page.locator('#ie-content-factory').uncheck();

  // Tick only the slot holding User B (source index 6); the imported count
  // narrows from 2 to 1.
  await page.locator('.import-slot[data-slot="6"]').click();
  await expect(page.locator('#import-library')).toContainText(
    'Import 1 preset(s)',
  );

  await page.locator('#import-library').click();
  await expect(page.locator('#save-notice')).toContainText(
    'Imported 1 preset(s)',
  );
  await expect(page.locator('.preset-title-name')).toHaveText('User B');
});

test('Export tab offers the five export scopes', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await page.locator('#import-edit-file').click();
  await page.locator('#ie-mode-export').click();

  const scope = page.locator('.export-scope');
  await expect(scope).toBeVisible();
  // Active preset and Playlist are always available.
  await expect(
    scope.locator('label', { hasText: 'Active preset' }).locator('input'),
  ).toBeEnabled();
  await expect(
    scope.locator('label', { hasText: 'Playlist' }).locator('input'),
  ).toBeEnabled();
  // Offline with no imported backup, the Backup (.pgb) scope is disabled, as
  // are the pedal-backed full backup and User + IR scopes.
  await expect(
    scope.locator('label', { hasText: 'Backup (.pgb)' }).locator('input'),
  ).toBeDisabled();
  await expect(
    scope.locator('label', { hasText: 'Full backup' }).locator('input'),
  ).toBeDisabled();
  await expect(
    scope.locator('label', { hasText: 'User library' }).locator('input'),
  ).toBeDisabled();

  // The scope-aware Export button reflects the default (active preset).
  await expect(page.locator('#export-scope')).toContainText(
    'Export: active preset',
  );

  // Choosing Playlist shows the offline User preset picker with a "Select all"
  // line and a per-bank group (the default library has one preset, 01A).
  await scope
    .locator('label', { hasText: 'Playlist' })
    .locator('input[type="radio"]')
    .check();
  await expect(page.locator('.export-playlist')).toBeVisible();
  await expect(
    page.locator('.export-playlist .export-select-all'),
  ).toContainText('Select all');
  await expect(
    page.locator('.export-playlist .export-bank'),
  ).toContainText('Bank 1');
  await expect(
    page.locator('.export-playlist .export-preset .export-scope-name'),
  ).toContainText('01A');
  await page.keyboard.press('Escape');
});

test('exports the chosen WebUI presets as a playlist .zip of .pgp files', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('header .badge')).toHaveText(/WASM ready/);
  await page.locator('#import-edit-file').click();
  await page.locator('#ie-mode-export').click();

  // Select the Playlist scope and tick the offline preset (01A New Preset).
  const scope = page.locator('.export-scope');
  await scope
    .locator('label', { hasText: 'Playlist' })
    .locator('input[type="radio"]')
    .check();
  await page
    .locator('.export-playlist .export-preset')
    .locator('input[type="checkbox"]')
    .first()
    .check();

  // Exporting downloads a .zip named playlist-<date>.zip.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-scope').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^playlist-.*\.zip$/);
  const path = await download.path();
  const bytes = readFileSync(path);
  // The archive is a valid ZIP (end-of-central-directory magic `PK\x05\x06`).
  const eocd = bytes.subarray(bytes.length - 22, bytes.length - 18);
  expect(Array.from(eocd)).toEqual([0x50, 0x4b, 0x05, 0x06]);
});
