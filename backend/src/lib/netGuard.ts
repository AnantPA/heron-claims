import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { lookup as dnsLookupAsync } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Keeps webhooks from reaching private networks. An organisation's Admin chooses webhook URLs, so
 * without this they could point one at the database, the cache, another container or the cloud
 * metadata service, and read the results in the delivery log. Hosts listed in
 * WEBHOOK_ALLOWED_HOSTS (the demo receiver, a test server) are exempt.
 */

// Separate lists: a BlockList also checks IPv4 addresses against its IPv6 rules (as ::ffff:a.b.c.d),
// so the IPv4-mapped rule below would otherwise block every IPv4 address.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  blocked4.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::ffff:0:0', 96], // IPv4-mapped: could carry any private IPv4 address
  ['64:ff9b::', 96], // NAT64: same
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  blocked6.addSubnet(net, prefix, 'ipv6');
}

/** True for loopback, private, link-local, metadata and other non-public addresses (and non-IPs). */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return blocked4.check(ip, 'ipv4');
  if (family === 6) return blocked6.check(ip, 'ipv6');
  return true;
}

export const PRIVATE_ADDRESS_MESSAGE = 'The address is on a private network, so Heron won’t send webhooks to it.';

export class PrivateAddressError extends Error {
  readonly code = 'EPRIVATEADDRESS';
  constructor() {
    super(PRIVATE_ADDRESS_MESSAGE);
  }
}

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

function isAllowed(host: string, allowedHosts: readonly string[]): boolean {
  return allowedHosts.includes(host);
}

/**
 * Checks a webhook URL when it is saved. Returns false when it points at a private address.
 * A name that doesn't resolve yet is accepted: the endpoint may not exist yet, and every delivery
 * checks again.
 */
export async function isPublicWebhookUrl(rawUrl: string, allowedHosts: readonly string[]): Promise<boolean> {
  const host = hostOf(new URL(rawUrl));
  if (isAllowed(host, allowedHosts)) return true;
  if (isIP(host)) return !isPrivateAddress(host);
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  try {
    const addresses = await dnsLookupAsync(host, { all: true, verbatim: true });
    return !addresses.some((a) => isPrivateAddress(a.address));
  } catch {
    return true;
  }
}

/** Throws PrivateAddressError when the URL's host is a private IP written out literally. */
export function assertPublicLiteral(url: URL, allowedHosts: readonly string[]): void {
  const host = hostOf(url);
  if (!isAllowed(host, allowedHosts) && isIP(host) && isPrivateAddress(host)) throw new PrivateAddressError();
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * A `lookup` for http.request that refuses private addresses. The connection is made to the
 * address checked here, so a name can't be re-pointed between the check and the connection.
 * (Node skips `lookup` for literal IPs; see assertPublicLiteral.)
 */
export function guardedLookup(allowedHosts: readonly string[]) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, []);
      const list = addresses as LookupAddress[];
      if (!isAllowed(hostname.toLowerCase(), allowedHosts) && list.some((a) => isPrivateAddress(a.address))) {
        return callback(new PrivateAddressError(), []);
      }
      if (options.all) return callback(null, list);
      const first = list[0];
      if (!first) return callback(Object.assign(new Error(`No address for ${hostname}`), { code: 'ENOTFOUND' }), []);
      callback(null, first.address, first.family);
    });
  };
}
