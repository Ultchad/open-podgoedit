import { Fragment, useState } from 'react';
import { describeDevice, type PodgoDeviceInfo } from '../usb/podgoUsb';
import { wasmRuntime } from '../wasmClient';

type ShellKind = 'web' | 'desktop' | 'android';

interface SystemInfoProps {
  coreVersion: string | null;
  shell: ShellKind;
  webusbSupported: boolean;
  device: PodgoDeviceInfo | null;
}

interface InfoRow {
  label: string;
  value: string;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no';
}

function shellLabel(shell: ShellKind): string {
  if (shell === 'android') {
    return 'Android USB host';
  }
  if (shell === 'desktop') {
    return 'Desktop USB (libusb)';
  }
  return 'WebUSB';
}

/** Size of the fetched WASM binary, when resource timing recorded it. */
function wasmBinaryBytes(): number | null {
  if (typeof performance === 'undefined') {
    return null;
  }
  const entry = performance
    .getEntriesByType('resource')
    .find((item) => item.name.includes('podgo_wasm_bg.wasm')) as
    | PerformanceResourceTiming
    | undefined;
  return entry?.decodedBodySize || entry?.encodedBodySize || null;
}

/**
 * Read-only diagnostics for the WASM core, browser and USB transport.
 *
 * Everything is read from this tab: no network request, no telemetry. The
 * badge in the header opens Developer tools and scrolls here.
 */
export default function SystemInfo({
  coreVersion,
  shell,
  webusbSupported,
  device,
}: SystemInfoProps) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runtime = wasmRuntime();
  const binaryBytes = wasmBinaryBytes();
  const nav = typeof navigator === 'undefined' ? null : navigator;
  const uaPlatform = (
    nav as (Navigator & { userAgentData?: { platform?: string } }) | null
  )?.userAgentData?.platform;

  const rows: InfoRow[] = [
    { label: 'App', value: `v${__APP_VERSION__}` },
    {
      label: 'WASM core',
      value: coreVersion ? `v${coreVersion}` : 'unavailable',
    },
  ];
  if (runtime?.initMs !== null && runtime?.initMs !== undefined) {
    rows.push({ label: 'WASM init', value: `${runtime.initMs.toFixed(0)} ms` });
  }
  if (binaryBytes !== null) {
    rows.push({ label: 'WASM binary', value: formatBytes(binaryBytes) });
  }
  rows.push({
    label: 'Linear memory',
    value: runtime
      ? `${formatBytes(runtime.memoryBytes)} (${runtime.memoryPages} pages)`
      : 'unavailable',
  });

  if (nav) {
    rows.push(
      { label: 'Browser', value: nav.userAgent },
      {
        label: 'Platform',
        value: uaPlatform || nav.platform || 'unknown',
      },
      { label: 'Language', value: nav.language || 'unknown' },
      { label: 'Secure context', value: yesNo(window.isSecureContext) },
      {
        label: 'Cross-origin isolated',
        value: yesNo(window.crossOriginIsolated),
      },
      {
        label: 'CPU threads',
        value:
          typeof nav.hardwareConcurrency === 'number'
            ? String(nav.hardwareConcurrency)
            : 'unknown',
      },
    );
    const deviceMemory = (nav as Navigator & { deviceMemory?: number })
      .deviceMemory;
    if (typeof deviceMemory === 'number') {
      rows.push({ label: 'Device memory', value: `${deviceMemory} GiB` });
    }
  }

  rows.push(
    { label: 'Transport', value: shellLabel(shell) },
    { label: 'WebUSB', value: webusbSupported ? 'available' : 'unavailable' },
  );
  if (device) {
    rows.push({ label: 'Connected device', value: describeDevice(device) });
  }

  function buildReport(): string {
    return [
      'POD Go Editor — system info',
      `Generated: ${new Date().toISOString()}`,
      '',
      ...rows.map((row) => `${row.label}: ${row.value}`),
      '',
      'Privacy: everything is read in this browser tab; nothing is uploaded.',
    ].join('\n');
  }

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(buildReport());
      setCopied(true);
      setError(null);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(`Could not copy the system info: ${message}`);
    }
  }

  return (
    <section className="info-card system-info" id="system-info">
      <div className="device-head">
        <div>
          <h2>System info</h2>
          <p className="hint">
            WASM runtime, browser and transport details. Read-only.
          </p>
        </div>
        <button
          id="copy-system-info"
          type="button"
          onClick={() => void copy()}
        >
          {copied ? 'Copied' : 'Copy info'}
        </button>
      </div>

      <dl className="info-grid">
        {rows.map((row) => (
          <Fragment key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </Fragment>
        ))}
      </dl>

      {error && <p className="inline-error">{error}</p>}

      <p className="hint info-privacy">
        Everything is read in this browser tab. Nothing is uploaded or cached.
      </p>
    </section>
  );
}
