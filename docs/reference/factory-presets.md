# Bundled factory presets

> **Status:** the fw 2.50 factory bodies ship with the web app and open every
> factory slot offline. Read-only on the pedal; edits export as `.pgp`.

The web app is a static site with no pedal attached, so opening a factory slot
offline would otherwise only have its name. One asset carries the real bodies:

```
apps/web/public/fixtures/factory_presets_fw250.pgb
```

## Asset format

```json
{
  "schema": "PodgoFactoryBodies",
  "version": 1,
  "source": {
    "name": "Factory",
    "build_sha": "v1.10-272-g7d825e7",
    "device": 2162696,
    "device_version": 38797312
  },
  "slots": [ { "name": "US Deluxe Nrm" }, { "name": "A30 Fawn Brt" }, ... ],
  "encoding": "Base64",
  "compression": {
    "type": "zlib",
    "decompressed_size": 748507,
    "crc32": 3684999184
  },
  "encoded_data": "<base64 of the zlib-compressed 128-entry array>"
}
```

- `slots` has 128 entries in slot order (`{ "name": "..." }`); `{}` marks an
  empty factory slot.
- `encoded_data` inflates to a JSON array of 128 preset `data` bodies (the
  shape a `.pgb` setlist stores, minus the envelope). `{}` in the array means
  empty.
- `apps/web/src/factoryPresets.ts` validates `decompressed_size` and CRC-32
  before parsing, so a truncated or edited asset is rejected instead of
  half-loaded.

The unpacked payload is 748 507 bytes; the packed file is about 50 kB.

## Regenerating

The source of truth is a factory setlist export from POD Go Edit
(`Setlist/POD Go Wireless-Factory.pgs`, zlib + base64 `encoded_data` decoding
to `{meta, presets}`). That export is not in the repository; keep it locally
(e.g. under the gitignored `reverse/presets/`).

```sh
node apps/web/scripts/build-factory-bodies.mjs path/to/POD\ Go\ Wireless-Factory.pgs
```

The script writes the asset above. It asserts 120 named presets, 128 entries,
`{}` for slots 119–126, and keeps slot 127 (`New Preset`), which is a real but
shorter body. Do not substitute the separate `New Preset*.pgp` template: its
body differs.

After regenerating, run the factory Playwright tests
(`npx playwright test tests/web.spec.ts -g "factory|Factory"`) and rebuild the
app so the PWA manifest picks up the new file.

## How the app uses it

- `App.tsx` loads the asset at startup (`fetchFactoryBodies`) and keeps it in
  `factoryBodiesRef`, next to `factoryNamesRef`.
- `seedOfflineLibrary` overrides the name list from the pedal-stream capture
  `factory_setlist_fw250.bin` with the asset's names, so an empty slot is empty
  in both.
- `openFactoryPreset` clones the body into the working copy. The factory slot
  never becomes a local `0:N` document: parameter, block and paste edits are
  held in the working copy and export as `.pgp`.
- `startFactoryCopy` clones the body into a User slot (`setlist = 1`) for a
  durable library copy. It confirms before replacing an occupied slot.

## Licensing

Factory preset bodies are Line 6 content. They are bundled only so the offline
library can play and edit the stock tones; they are read-only here and are never
written back to a pedal. Categories, model names and parameter definitions come
from the catalog, not from this asset.
