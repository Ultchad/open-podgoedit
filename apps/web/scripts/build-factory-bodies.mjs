// Build the bundled factory preset bodies from a POD Go Edit `L6Setlist`
// export (`.pgs`).
//
// The web app ships as a static site with no pedal attached, so opening a
// factory slot offline needs the real preset body. This script takes a factory
// setlist export and writes one packed asset:
//
//   apps/web/public/fixtures/factory_presets_fw250.pgb
//   {
//     "schema": "PodgoFactoryBodies",
//     "version": 1,
//     "source": { "name": "Factory", "build_sha": "…" },
//     "slots": [{ "name": "US Deluxe Nrm" }, {}, …],
//     "encoding": "Base64",
//     "compression": { "type": "zlib", "decompressed_size": N, "crc32": C },
//     "encoded_data": "<base64 of zlib-compressed [{}, body, …]>"
//   }
//
// The payload is a 128-entry array matching the slot order: each entry is the
// preset `data` body (`device`, `device_version`, `meta`, `tone`) exactly as
// the setlist stores it, and `{}` for an empty slot. Nothing is synthesized,
// so an empty factory slot stays empty.
//
// The top-level `slots` list carries the matching names (`{}` when empty).
// The uncompressed setlist is ~750 KB, so the names stay outside the payload
// and load with the rest of the asset instead of being inflated on startup.
//
// The input is a local export under `reverse/` (gitignored) and is *not*
// committed; only the packed asset is. Factory preset bodies are Line 6
// content and are bundled with the publisher's permission for offline use.
//
// Usage:
//   node apps/web/scripts/build-factory-bodies.mjs \
//     [reverse/presets/Setlist/POD Go Wireless-Factory.pgs]

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");
const input = resolve(
  repoRoot,
  process.argv[2] ?? "reverse/presets/Setlist/POD Go Wireless-Factory.pgs",
);
const output = resolve(
  repoRoot,
  "apps/web/public/fixtures/factory_presets_fw250.pgb",
);

const SLOT_COUNT = 128;

/** Decode the `.pgs` envelope: `{encoding, compression, encoded_data}`. */
function decodeSetlistExport(document) {
  const { encoding, compression, encoded_data: encoded } = document;
  if (encoding !== "Base64" || typeof encoded !== "string") {
    throw new Error('Expected a Base64 "encoded_data" setlist export.');
  }
  const stored = Buffer.from(encoded, "base64");
  if (compression?.type !== "zlib") {
    throw new Error(`Unsupported compression "${compression?.type}".`);
  }
  const bytes = inflateSync(stored);
  if (bytes.length !== compression.decompressed_size) {
    throw new Error(
      `Decoded ${bytes.length} bytes, expected ${compression.decompressed_size}.`,
    );
  }
  if (crc32(bytes) !== compression.crc32) {
    throw new Error("zlib checksum mismatch on the decoded setlist.");
  }
  const decoded = JSON.parse(bytes.toString("utf8"));
  return decoded;
}

const raw = JSON.parse(await readFile(input, "utf8"));
const setlist = decodeSetlistExport(raw);
const presets = setlist.presets;
if (!Array.isArray(presets) || presets.length !== SLOT_COUNT) {
  throw new Error(
    `Expected ${SLOT_COUNT} factory slots, found ${presets?.length ?? 0}.`,
  );
}

const bodies = presets.map((preset, slot) => {
  if (!preset || Object.keys(preset).length === 0) {
    return {};
  }
  if (!preset.tone || typeof preset.tone !== "object") {
    throw new Error(`Factory slot ${slot} has no tone object.`);
  }
  return preset;
});

const payload = Buffer.from(JSON.stringify(bodies), "utf8");
const packed = deflateSync(payload, { level: 9 });
const document = {
  schema: "PodgoFactoryBodies",
  version: 1,
  source: {
    name: setlist.meta?.name ?? "Factory",
    build_sha: raw.meta?.build_sha ?? null,
    device: raw.meta?.device ?? null,
    device_version: raw.meta?.device_version ?? null,
  },
  slots: bodies.map((body) =>
    body.tone ? { name: body.meta?.name ?? "" } : {},
  ),
  encoding: "Base64",
  compression: {
    type: "zlib",
    decompressed_size: payload.length,
    crc32: crc32(payload),
  },
  encoded_data: packed.toString("base64"),
};

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(document, null, 1)}\n`);
console.log(
  `wrote ${output}: ${bodies.filter((body) => body.tone).length} presets, ` +
    `${payload.length} bytes → ${packed.length} bytes`,
);
