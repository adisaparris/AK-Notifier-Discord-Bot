import { BlockList, isIP } from 'node:net';

// Which addresses the bot may open for a link someone gave it (PLAN.md
// section 5, "Security, required"). Friends can submit links and the bot sits
// inside the owner's home network, so only public internet addresses pass:
// never loopback, the home network, link-local (cloud metadata), Tailscale,
// or anything else that isn't the public internet.

/** Each blocked IPv4 range, with what it is, for the refusal message. */
const IPV4_RANGES: [string, number, string][] = [
  ['0.0.0.0', 8, 'this machine'],
  ['10.0.0.0', 8, 'a private network'],
  ['100.64.0.0', 10, 'Tailscale or a carrier network'],
  ['127.0.0.0', 8, 'this machine'],
  ['169.254.0.0', 16, 'a link-local address'],
  ['172.16.0.0', 12, 'a private network'],
  ['192.0.0.0', 24, 'a reserved address'],
  ['192.0.2.0', 24, 'a reserved address'],
  ['192.88.99.0', 24, 'a reserved address'],
  ['192.168.0.0', 16, 'a private network'],
  ['198.18.0.0', 15, 'a reserved address'],
  ['198.51.100.0', 24, 'a reserved address'],
  ['203.0.113.0', 24, 'a reserved address'],
  ['224.0.0.0', 4, 'a multicast address'],
  ['240.0.0.0', 4, 'a reserved address'],
];

/**
 * Blocked IPv6 ranges inside 2000::/3, the only part of IPv6 that is the
 * public internet. Everything outside it (loopback, link-local, unique local
 * including Tailscale's fd7a:115c:a1e0::/48, multicast) is blocked too.
 */
const IPV6_RANGES: [string, number, string][] = [
  ['2001::', 23, 'a reserved address'],
  ['2001:db8::', 32, 'a reserved address'],
  ['2002::', 16, 'a 6to4 address'],
  ['3fff::', 20, 'a reserved address'],
];

function lists(
  ranges: [string, number, string][],
  type: 'ipv4' | 'ipv6',
): [BlockList, string][] {
  return ranges.map(([network, prefix, what]) => {
    const list = new BlockList();
    list.addSubnet(network, prefix, type);
    return [list, what];
  });
}

const V4 = lists(IPV4_RANGES, 'ipv4');
const V6 = lists(IPV6_RANGES, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const tailscaleV6 = new BlockList();
tailscaleV6.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/**
 * Why the bot must not connect to this IP address, or undefined if it is a
 * public internet address. Anything that isn't an IP address is refused.
 */
export function blockedAddress(address: string): string | undefined {
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(ip);
  if (family === 4) return blockedV4(ip);
  if (family !== 6) return 'not an internet address';
  const embedded = embeddedV4(ip);
  if (embedded !== undefined) return blockedV4(embedded);
  if (tailscaleV6.check(ip, 'ipv6')) return 'Tailscale';
  if (!globalV6.check(ip, 'ipv6')) return 'not a public internet address';
  return V6.find(([list]) => list.check(ip, 'ipv6'))?.[1];
}

function blockedV4(ip: string): string | undefined {
  return V4.find(([list]) => list.check(ip, 'ipv4'))?.[1];
}

/**
 * The IPv4 address inside an IPv4-mapped (::ffff:a.b.c.d) or NAT64
 * (64:ff9b::a.b.c.d) address, which reach that IPv4 address. Undefined for
 * any other IPv6 address. (The old IPv4-compatible ::a.b.c.d is outside
 * 2000::/3, so it is blocked whatever it holds.)
 */
function embeddedV4(ip: string): string | undefined {
  const groups = expand(ip);
  if (!groups) return undefined;
  const zeros = (from: number, to: number) =>
    groups.slice(from, to).every((group) => group === 0);
  const mapped = zeros(0, 5) && groups[5] === 0xffff;
  const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && zeros(2, 6);
  if (!mapped && !nat64) return undefined;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

/** The eight 16-bit groups of an IPv6 address. */
function expand(ip: string): number[] | undefined {
  let text = ip.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1]) {
    const parts = dotted[1].split('.').map(Number);
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    text =
      text.slice(0, -dotted[1].length) +
      `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const parse = (part: string | undefined) =>
    part ? part.split(':').map((group) => Number.parseInt(group, 16)) : [];
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return undefined;
  const groups = [
    ...head,
    ...Array<number>(Math.max(0, fill)).fill(0),
    ...tail,
  ];
  return groups.some(Number.isNaN) ? undefined : groups;
}

/**
 * Why a host name is refused before it is even looked up: localhost, and
 * names with no dot, which only the home network's own DNS can answer
 * ("router", "jellyfin"). Undefined if the name may be looked up.
 */
export function blockedHostname(hostname: string): string | undefined {
  const name = hostname.toLowerCase().replace(/\.$/, '');
  if (name === 'localhost' || name.endsWith('.localhost'))
    return 'this machine';
  if (isIP(name.replace(/^\[|\]$/g, '')) !== 0) return undefined;
  if (!name.includes('.')) return 'a name only the home network knows';
  if (/\.(local|internal|lan|home\.arpa)$/.test(name))
    return 'a name only the home network knows';
  return undefined;
}
