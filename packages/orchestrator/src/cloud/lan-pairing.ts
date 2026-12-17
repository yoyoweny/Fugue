import { networkInterfaces } from 'node:os';
import type { CloudLanPairingInfo } from '@fugue/protocol';

/**
 * Checks whether an IPv4 address belongs to a private RFC-1918 LAN subnet (`10/8`, `172.16/12`, `192.168/16`).
 */
export function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) {
    return false;
  }
  const nums = parts.map((segment) => {
    if (!/^\d{1,3}$/.test(segment)) {
      return -1;
    }
    return Number.parseInt(segment, 10);
  });
  if (nums.some((n) => n < 0 || n > 255)) {
    return false;
  }
  const a = nums[0]!;
  const b = nums[1]!;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Detects the primary non-internal IPv4 LAN address of the current desktop machine
 * for zero-account Wi-Fi QR pairing (`fugue://lan?...`).
 */
export function detectPrimaryLanIpv4(
  interfacesOverride?: ReturnType<typeof networkInterfaces>
): string | undefined {
  const ifaces = interfacesOverride ?? networkInterfaces();
  const fallbackCandidates: string[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    // Deprioritize virtual bridge/tunnel interfaces behind physical Wi-Fi / Ethernet NICs.
    const isVirtual =
      lowerName.startsWith('utun') ||
      lowerName.startsWith('tun') ||
      lowerName.startsWith('tap') ||
      lowerName.startsWith('docker') ||
      lowerName.startsWith('br-') ||
      lowerName.startsWith('veth') ||
      lowerName.startsWith('vmnet') ||
      lowerName.startsWith('vboxnet') ||
      lowerName.includes('wsl');

    for (const entry of entries) {
      const family = String(entry.family);
      if (entry.internal || (family !== 'IPv4' && family !== '4')) {
        continue;
      }
      const addr = entry.address.trim();
      if (!isPrivateLanIpv4(addr)) {
        continue;
      }
      if (!isVirtual) {
        return addr;
      }
      fallbackCandidates.push(addr);
    }
  }

  return fallbackCandidates[0];
}

export function buildLanPairingInfo(params: {
  host: string;
  port: number;
  token: string;
  deviceName?: string;
}): CloudLanPairingInfo {
  const cleanName = params.deviceName?.trim() || 'Fugue Desktop';
  return {
    lanUrl: `http://${params.host}:${params.port}`,
    qrPayload: `fugue://lan?host=${encodeURIComponent(params.host)}&port=${params.port}&token=${encodeURIComponent(params.token)}&name=${encodeURIComponent(cleanName)}`,
    host: params.host,
    port: params.port,
    deviceName: cleanName
  };
}
