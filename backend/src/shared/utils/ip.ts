import net from 'node:net';

export function normalizeIp(ip: string | undefined | null): string {
  if (!ip) return '0.0.0.0';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

/** Проверяет IP по списку: точные адреса и IPv4 CIDR (10.0.0.0/8) */
export function ipAllowed(ip: string, allowList: string[]): boolean {
  if (allowList.length === 0) return true;
  const addr = normalizeIp(ip);
  return allowList.some(rule => {
    if (!rule.includes('/')) return normalizeIp(rule) === addr;
    const [base, bitsRaw] = rule.split('/');
    const bits = Number(bitsRaw);
    if (!base || !net.isIPv4(base) || !net.isIPv4(addr) || !(bits >= 0 && bits <= 32)) {
      return false;
    }
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipv4ToInt(addr) & mask) === (ipv4ToInt(base) & mask);
  });
}

export function isValidIpRule(rule: string): boolean {
  if (!rule.includes('/')) return net.isIP(rule) !== 0;
  const [base, bits] = rule.split('/');
  return !!base && net.isIPv4(base) && /^\d+$/.test(bits ?? '') && Number(bits) <= 32;
}
