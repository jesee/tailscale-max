import type { SshAuthMode, TailscalePeer } from '../services/tsmaxCore';

export type PeerHostKind = 'magicdns' | 'tailscale' | 'direct' | 'public' | 'lan' | 'ipv6';

export interface PeerHostCandidate {
  host: string;
  kind: PeerHostKind;
  tag: string;
  isPhysical: boolean;
}

function cleanDns(raw?: string | null): string {
  return (raw ?? '').trim().replace(/\.$/, '');
}

/**
 * Strips the WireGuard UDP port from Tailscale endpoint strings such as
 * "10.0.0.130:41641" or "[2408:8256:328f:1a7::c16]:41641".
 */
export function stripEndpointPort(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx > 1) {
      return trimmed.slice(1, closeIdx).trim();
    }
    return '';
  }
  const firstColon = trimmed.indexOf(':');
  if (firstColon !== -1 && trimmed.indexOf(':', firstColon + 1) === -1) {
    // IPv4:port
    return trimmed.slice(0, firstColon).trim();
  }
  return trimmed;
}

function parseIPv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

/**
 * Returns true for virtual, loopback, link-local, Docker bridge, Clash TUN,
 * or Tailscale CGNAT addresses that should not be offered as physical SSH targets.
 */
export function isFilteredVirtualOrNoiseIp(ip: string): boolean {
  const clean = stripEndpointPort(ip).toLowerCase();
  if (!clean) {
    return true;
  }

  const v4 = parseIPv4Octets(clean);
  if (v4) {
    const [a, b, _c, d] = v4;
    if (a === 0 || a === 127 || a >= 224) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    // Tailscale / CGNAT 100.64.0.0/10
    if (a === 100 && b >= 64 && b <= 127) {
      return true;
    }
    // Clash / Fake-IP / benchmarking 198.18.0.0/15
    if (a === 198 && (b === 18 || b === 19)) {
      return true;
    }
    // Docker default bridge (172.17.0.0/16) and custom bridge gateway IPs (172.18-31.x.1)
    if (a === 172 && b === 17) {
      return true;
    }
    if (a === 172 && b >= 18 && b <= 31 && d === 1) {
      return true;
    }
    return false;
  }

  if (clean.includes(':')) {
    if (
      clean === '::' ||
      clean === '::1' ||
      clean.startsWith('fe80:') ||
      clean.startsWith('fd7a:115c:a1e0:') ||
      clean.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }

  return true;
}

function classifyPhysicalIp(
  ip: string,
  curAddrIp: string | null,
): { kind: 'direct' | 'public' | 'lan' | 'ipv6'; tag: string; rank: number } {
  const norm = ip.toLowerCase();
  if (curAddrIp && norm === curAddrIp.toLowerCase()) {
    return { kind: 'direct', tag: 'Direct', rank: 0 };
  }

  const v4 = parseIPv4Octets(ip);
  if (v4) {
    const [a, b] = v4;
    const isLan =
      a === 10 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31);
    return isLan
      ? { kind: 'lan', tag: 'LAN', rank: 2 }
      : { kind: 'public', tag: 'Public', rank: 1 };
  }

  return { kind: 'ipv6', tag: 'IPv6', rank: 3 };
}

/**
 * Extracts and ranks clean physical endpoint IPs from Tailscale PeerStatus `curAddr` + `endpoints`.
 */
export function extractPeerPhysicalEndpoints(
  peer?: TailscalePeer | null,
  maxItems = 4,
): PeerHostCandidate[] {
  if (!peer) {
    return [];
  }
  const rawCur = stripEndpointPort(peer.curAddr);
  const curAddrIp = rawCur && !isFilteredVirtualOrNoiseIp(rawCur) ? rawCur : null;

  const rawList = [
    ...(curAddrIp ? [curAddrIp] : []),
    ...(peer.endpoints ?? []),
  ];

  const seen = new Set<string>();
  const ranked: (PeerHostCandidate & { rank: number; order: number })[] = [];

  for (const raw of rawList) {
    const host = stripEndpointPort(raw);
    if (!host || isFilteredVirtualOrNoiseIp(host)) {
      continue;
    }
    const key = host.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const meta = classifyPhysicalIp(host, curAddrIp);
    ranked.push({
      host,
      kind: meta.kind,
      tag: meta.tag,
      isPhysical: true,
      rank: meta.rank,
      order: ranked.length,
    });
  }

  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked.slice(0, maxItems).map(({ host, kind, tag, isPhysical }) => ({
    host,
    kind,
    tag,
    isPhysical,
  }));
}

/**
 * Builds ordered Host quick-selection candidates for a Tailscale peer under Scheme A:
 * Tailscale IP / MagicDNS first (default), followed by clean physical endpoint IPs.
 */
export function buildPeerHostCandidates(peer?: TailscalePeer | null): PeerHostCandidate[] {
  if (!peer) {
    return [];
  }
  const out: PeerHostCandidate[] = [];
  const seen = new Set<string>();
  const push = (candidate: PeerHostCandidate) => {
    const key = candidate.host.trim().toLowerCase();
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);
    out.push(candidate);
  };

  for (const ip of peer.tailscaleIPs ?? []) {
    const trimmed = ip.trim();
    if (trimmed) {
      push({ host: trimmed, kind: 'tailscale', tag: 'Tailscale', isPhysical: false });
    }
  }

  const dns = cleanDns(peer.dnsName);
  if (dns) {
    push({ host: dns, kind: 'magicdns', tag: 'MagicDNS', isPhysical: false });
  }

  for (const phys of extractPeerPhysicalEndpoints(peer)) {
    push(phys);
  }

  return out;
}

export function getPrimaryTailscaleHost(peer?: TailscalePeer | null): string {
  if (!peer) {
    return '';
  }
  return cleanDns(peer.dnsName) || peer.tailscaleIPs[0] || peer.hostName;
}

export function getPrimaryPhysicalEndpoint(
  peer?: TailscalePeer | null,
): PeerHostCandidate | null {
  return extractPeerPhysicalEndpoints(peer, 1)[0] ?? null;
}

export function isTailscaleAddressForPeer(
  host: string,
  peer?: TailscalePeer | null,
): boolean {
  const norm = stripEndpointPort(host).toLowerCase().replace(/\.$/, '');
  if (!norm || !peer) {
    return false;
  }
  const dns = cleanDns(peer.dnsName).toLowerCase();
  const hostName = peer.hostName.trim().toLowerCase();
  if ((dns && norm === dns) || (hostName && norm === hostName)) {
    return true;
  }
  return (peer.tailscaleIPs ?? []).some((ip) => ip.trim().toLowerCase() === norm);
}

export function isPhysicalEndpointHost(
  host: string,
  peer?: TailscalePeer | null,
): boolean {
  const norm = stripEndpointPort(host).toLowerCase();
  if (!norm || !peer) {
    return false;
  }
  return extractPeerPhysicalEndpoints(peer, 16).some(
    (item) => item.host.toLowerCase() === norm,
  );
}

/**
 * Resolves the prefill host for a peer.
 * - For `tailscale` auth mode: always selects MagicDNS / 100.x Tailscale address.
 * - For non-Tailscale SSH / Files (`preferPhysical` or `key` / `password` / `auto`):
 *   honors per-peer saved host if valid, otherwise prefers the primary filtered physical
 *   endpoint IP (e.g. direct/public IP) when available, falling back to MagicDNS / 100.x.
 */
export function resolvePreferredPeerHost(
  peer: TailscalePeer,
  nodePreferredHosts: Record<string, string>,
  options?: { authMode?: SshAuthMode; preferPhysical?: boolean },
): { host: string; isPhysical: boolean } {
  const defaultHost = getPrimaryTailscaleHost(peer);
  if (options?.authMode === 'tailscale') {
    return { host: defaultHost, isPhysical: false };
  }

  const saved = nodePreferredHosts[`peer:${peer.id}`]?.trim();
  if (saved) {
    const candidates = buildPeerHostCandidates(peer);
    const matched = candidates.find(
      (c) => c.host.toLowerCase() === saved.toLowerCase(),
    );
    if (matched) {
      return { host: matched.host, isPhysical: matched.isPhysical };
    }
  }

  const shouldPreferPhysical =
    Boolean(options?.preferPhysical) || options?.authMode !== undefined;
  if (shouldPreferPhysical) {
    const topPhysical = getPrimaryPhysicalEndpoint(peer);
    if (topPhysical) {
      return { host: topPhysical.host, isPhysical: true };
    }
  }

  return { host: defaultHost, isPhysical: false };
}

/**
 * Suggests an automatic host update when switching auth mode inside a connect modal:
 * - Switching to Key/Password/Auto from the peer's MagicDNS/100.x switches to its physical IP.
 * - Switching to Tailscale from one of the peer's physical endpoint IPs restores MagicDNS/100.x.
 */
export function resolveHostForAuthModeSwitch(params: {
  nextMode: SshAuthMode;
  currentHost: string;
  matchedPeer?: TailscalePeer | null;
  nodePreferredHosts: Record<string, string>;
}): string | null {
  const { nextMode, currentHost, matchedPeer, nodePreferredHosts } = params;
  if (!matchedPeer) {
    return null;
  }

  if (nextMode === 'tailscale') {
    if (isPhysicalEndpointHost(currentHost, matchedPeer)) {
      return getPrimaryTailscaleHost(matchedPeer) || null;
    }
    return null;
  }

  if (!currentHost.trim() || isTailscaleAddressForPeer(currentHost, matchedPeer)) {
    const resolved = resolvePreferredPeerHost(matchedPeer, nodePreferredHosts, {
      authMode: nextMode,
      preferPhysical: true,
    });
    if (resolved.isPhysical && resolved.host) {
      return resolved.host;
    }
  }
  return null;
}

export function getPeerEndpointCacheKeys(peer?: TailscalePeer | null): string[] {
  if (!peer) {
    return [];
  }
  const keys: string[] = [];
  const id = peer.id?.trim();
  if (id) {
    keys.push(`peer:${id}`);
  }
  const dns = cleanDns(peer.dnsName).toLowerCase();
  if (dns) {
    keys.push(`dns:${dns}`);
  }
  return keys;
}

export function lookupCachedPeerEndpoints(
  peer: TailscalePeer,
  nodeCachedEndpoints: Record<string, string[]>,
): string[] {
  for (const key of getPeerEndpointCacheKeys(peer)) {
    const cached = nodeCachedEndpoints[key];
    if (Array.isArray(cached) && cached.length > 0) {
      return cached;
    }
  }
  return [];
}

/**
 * Populates missing physical endpoints from the persisted per-peer cache
 * (for peers that logged out or went offline so Tailscale stopped sending Endpoints).
 */
export function enrichPeersWithCachedEndpoints(
  peers: TailscalePeer[],
  nodeCachedEndpoints: Record<string, string[]>,
): { peers: TailscalePeer[]; cachedPeerIds: Record<string, boolean> } {
  const cachedPeerIds: Record<string, boolean> = {};
  const enriched = peers.map((peer) => {
    const livePhysical = extractPeerPhysicalEndpoints(peer, 8);
    if (livePhysical.length > 0) {
      return peer;
    }
    const cached = lookupCachedPeerEndpoints(peer, nodeCachedEndpoints);
    if (cached.length === 0) {
      return peer;
    }
    cachedPeerIds[peer.id] = true;
    return {
      ...peer,
      endpoints: [...cached],
    };
  });
  return { peers: enriched, cachedPeerIds };
}
