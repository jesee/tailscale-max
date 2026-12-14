import type { SshConnectionProfile, TailscalePeer } from '../services/tsmaxCore';
import { extractPeerPhysicalEndpoints, stripEndpointPort } from './peerEndpoints';

export type NodeUsernameSource = 'node' | 'profile' | 'default';

export function cleanHostString(raw: string): string {
  return raw.trim().replace(/\.$/, '');
}

export function normalizeHostKey(raw: string): string {
  return cleanHostString(raw).toLowerCase();
}

export function getPeerIdentityKeys(peer: TailscalePeer): string[] {
  const keys: string[] = [];
  const pushUnique = (key: string) => {
    if (key && !keys.includes(key)) {
      keys.push(key);
    }
  };
  if (peer.id?.trim()) {
    pushUnique(`peer:${peer.id.trim()}`);
  }
  const dns = normalizeHostKey(peer.dnsName || '');
  if (dns) {
    pushUnique(`host:${dns}`);
  }
  for (const ip of peer.tailscaleIPs ?? []) {
    const normIp = normalizeHostKey(ip || '');
    if (normIp) {
      pushUnique(`host:${normIp}`);
    }
  }
  return keys;
}

export function findMatchingPeerForHost(
  host: string,
  peers: TailscalePeer[],
): TailscalePeer | undefined {
  const norm = normalizeHostKey(host);
  if (!norm || peers.length === 0) {
    return undefined;
  }
  for (const peer of peers) {
    const dns = normalizeHostKey(peer.dnsName || '');
    if (dns && dns === norm) {
      return peer;
    }
    if ((peer.tailscaleIPs ?? []).some((ip) => normalizeHostKey(ip) === norm)) {
      return peer;
    }
  }
  const byHostName = peers.find((peer) => normalizeHostKey(peer.hostName || '') === norm);
  if (byHostName) {
    return byHostName;
  }
  const bareNorm = stripEndpointPort(norm).toLowerCase();
  if (!bareNorm) {
    return undefined;
  }
  return peers.find((peer) =>
    extractPeerPhysicalEndpoints(peer, 16).some(
      (ep) => ep.host.toLowerCase() === bareNorm,
    ),
  );
}

export function findSavedNodeUsername(
  peerOrHost: TailscalePeer | string | undefined | null,
  nodeUsernames: Record<string, string>,
  peers: TailscalePeer[] = [],
): string | null {
  if (!peerOrHost) {
    return null;
  }
  const keysToCheck: string[] = [];
  if (typeof peerOrHost === 'string') {
    const norm = normalizeHostKey(peerOrHost);
    if (norm) {
      keysToCheck.push(`host:${norm}`);
      const matchedPeer = findMatchingPeerForHost(norm, peers);
      if (matchedPeer) {
        for (const k of getPeerIdentityKeys(matchedPeer)) {
          if (!keysToCheck.includes(k)) {
            keysToCheck.push(k);
          }
        }
      }
    }
  } else {
    keysToCheck.push(...getPeerIdentityKeys(peerOrHost));
  }

  for (const key of keysToCheck) {
    const val = nodeUsernames[key]?.trim();
    if (val) {
      return val;
    }
  }
  return null;
}

export function resolveNodeUsernameWithSource(opts: {
  peer?: TailscalePeer | null;
  host?: string | null;
  nodeUsernames: Record<string, string>;
  matchedProfile?: Pick<SshConnectionProfile, 'username'> | null;
  defaultUsername: string;
  peers?: TailscalePeer[];
}): { username: string; source: NodeUsernameSource } {
  const nodeSaved =
    findSavedNodeUsername(opts.peer, opts.nodeUsernames, opts.peers) ??
    findSavedNodeUsername(opts.host, opts.nodeUsernames, opts.peers);
  if (nodeSaved) {
    return { username: nodeSaved, source: 'node' };
  }

  const profileUser = opts.matchedProfile?.username?.trim();
  if (profileUser) {
    return { username: profileUser, source: 'profile' };
  }

  return {
    username: opts.defaultUsername.trim() || 'root',
    source: 'default',
  };
}

export function resolveNodeUsername(opts: {
  peer?: TailscalePeer | null;
  host?: string | null;
  nodeUsernames: Record<string, string>;
  matchedProfile?: Pick<SshConnectionProfile, 'username'> | null;
  defaultUsername: string;
  peers?: TailscalePeer[];
}): string {
  return resolveNodeUsernameWithSource(opts).username;
}

export function buildUsernameQuickChips(opts: {
  peer?: TailscalePeer | null;
  host?: string | null;
  nodeUsernames: Record<string, string>;
  usernameHistory: string[];
  profiles: SshConnectionProfile[];
  defaultUsername: string;
  peers?: TailscalePeer[];
  maxChips?: number;
}): string[] {
  const limit = opts.maxChips ?? 8;
  const out: string[] = [];
  const add = (raw?: string | null) => {
    const val = raw?.trim();
    if (!val || out.includes(val) || out.length >= limit) {
      return;
    }
    out.push(val);
  };

  add(findSavedNodeUsername(opts.peer, opts.nodeUsernames, opts.peers));
  add(findSavedNodeUsername(opts.host, opts.nodeUsernames, opts.peers));

  const normHost = normalizeHostKey(
    opts.host || opts.peer?.dnsName || opts.peer?.tailscaleIPs?.[0] || '',
  );
  if (normHost) {
    for (const p of opts.profiles) {
      if (normalizeHostKey(p.host) === normHost) {
        add(p.username);
      }
    }
  }

  for (const h of opts.usernameHistory) {
    add(h);
  }
  for (const p of opts.profiles) {
    add(p.username);
  }
  add(opts.defaultUsername);
  add('root');
  add('ubuntu');

  return out;
}
