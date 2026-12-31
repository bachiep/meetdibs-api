import { isIPv6 } from 'node:net';

/**
 * Who a visitor is when attempts are counted. One IPv6 customer is given at least a /64 network and
 * may use another address of it for every request, so all of it counts as one.
 */
export function networkOf(address: string): string {
  if (!isIPv6(address) || address.includes('.')) return address;
  const [start = [], end] = address.split('::').map((half) => half.split(':').filter(Boolean));
  const groups = end
    ? [...start, ...Array<string>(8 - start.length - end.length).fill('0')]
    : start;
  const network = [...groups, ...(end ?? [])].slice(0, 4);
  return `${network.map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}
