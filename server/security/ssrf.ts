import dns from 'node:dns/promises';
import net from 'node:net';

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // IPv6 ULA
  if (normalized.startsWith('fe80:')) return true; // IPv6 link-local
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrBlockedIpv4(normalized.replace('::ffff:', ''));
  }
  if (net.isIPv4(normalized)) {
    return isPrivateOrBlockedIpv4(normalized);
  }
  return false;
}

export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid outbound URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocol "${parsed.protocol}" is blocked. Only http: and https: are allowed.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(`Outbound requests to internal host "${host}" are blocked by SSRF policy.`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error(`Outbound requests to private/loopback IP "${host}" are blocked by SSRF policy.`);
    }
    return parsed;
  }

  try {
    const lookups = await dns.lookup(host, { all: true });
    if (!lookups || lookups.length === 0) {
      throw new Error(`Could not resolve host "${host}".`);
    }
    for (const record of lookups) {
      if (isPrivateOrBlockedIp(record.address)) {
        throw new Error(
          `Host "${host}" resolved to blocked private/loopback address "${record.address}".`
        );
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('SSRF') || err instanceof Error && err.message.includes('blocked')) {
      throw err;
    }
    throw new Error(`DNS lookup failed for "${host}": ${err instanceof Error ? err.message : 'unknown error'}`);
  }

  return parsed;
}
