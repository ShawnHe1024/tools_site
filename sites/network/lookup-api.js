// Browser network lookup client with multi-provider HTTPS fallback, timeouts, and session caching.
import {
  findBootstrapRdapUrl,
  ipToReversePtr,
  mergeDomainRdap,
  normalizeGeoResponse,
  parseDohResponse,
  parseDomainRdap,
  parseDomaineeWhois,
  parseIpRdap
} from './lookup-utils.js';

const CACHE_TTL_MS = 2 * 60 * 1000;
const geoCache = new Map();
const ptrCache = new Map();
const ipRdapCache = new Map();
const dnsCache = new Map();
const whoisCache = new Map();
let ianaBootstrapPromise = null;

function cacheGet(map, key) {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function cacheSet(map, key, value) {
  map.set(key, { value, at: Date.now() });
}

// Additional well-known RDAP servers for TLDs occasionally missing from IANA dns.json.
const EXTRA_RDAP_SERVERS = {
  io: 'https://rdap.nic.io/',
  me: 'https://rdap.identitydigital.services/rdap/'
};

function combineSignals(parentSignal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs);
  const onAbort = () => controller.abort(parentSignal.reason || new DOMException('已取消', 'AbortError'));
  if (parentSignal) {
    if (parentSignal.aborted) onAbort();
    else parentSignal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
    }
  };
}

async function fetchJson(url, { headers = {}, signal, timeoutMs = 8000 } = {}) {
  const { signal: combined, cleanup } = combineSignals(signal, timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: combined,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    });
    if (!response.ok) {
      const error = new Error('HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    cleanup();
  }
}

const GEO_PROVIDERS = [
  {
    name: 'ipwho.is',
    url: ip => 'https://ipwho.is/' + (ip ? encodeURIComponent(ip) : '') + '?lang=zh-CN'
  },
  {
    name: 'ip.sb',
    url: ip => 'https://api.ip.sb/geoip' + (ip ? '/' + encodeURIComponent(ip) : '')
  },
  {
    name: 'freeipapi',
    url: ip => 'https://free.freeipapi.com/api/v1/json/' + (ip ? encodeURIComponent(ip) : '')
  },
  {
    name: 'geojs',
    url: ip => 'https://get.geojs.io/v1/ip/geo' + (ip ? '/' + encodeURIComponent(ip) : '') + '.json'
  }
];

const GEO_COOLDOWN_MS = 10 * 60 * 1000;
const geoCooldownUntil = new Map();
let preferredGeoIndex = 0;

export async function fetchIpGeo(ip = '', signal) {
  if (ip) {
    const cached = cacheGet(geoCache, ip);
    if (cached) return cached;
  }

  const now = Date.now();
  const baseOrder = [
    preferredGeoIndex,
    ...GEO_PROVIDERS.map((_, i) => i).filter(i => i !== preferredGeoIndex)
  ];
  const readyOrder = baseOrder.filter(i => (geoCooldownUntil.get(GEO_PROVIDERS[i].name) || 0) <= now);
  const order = readyOrder.length ? readyOrder : baseOrder;

  const errors = [];
  for (const index of order) {
    const provider = GEO_PROVIDERS[index];
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    try {
      const data = await fetchJson(provider.url(ip), { signal, timeoutMs: 7000 });
      const normalized = normalizeGeoResponse(provider.name, data);
      if (normalized) {
        preferredGeoIndex = index;
        cacheSet(geoCache, normalized.ip, normalized);
        return normalized;
      }
      errors.push(provider.name + ': 返回数据不完整');
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error?.status === 429) {
        geoCooldownUntil.set(provider.name, Date.now() + GEO_COOLDOWN_MS);
      }
      errors.push(provider.name + ': ' + (error?.message || '请求失败'));
    }
  }
  throw new Error('未能从公开 IP 归属接口获取地址信息（' + errors.join('；') + '）');
}

const DOH_PROVIDERS = [
  {
    name: 'Cloudflare DoH',
    url: (name, type) => 'https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(name) + '&type=' + encodeURIComponent(type),
    headers: { Accept: 'application/dns-json' }
  },
  {
    name: 'Google DoH',
    url: (name, type) => 'https://dns.google/resolve?name=' + encodeURIComponent(name) + '&type=' + encodeURIComponent(type),
    headers: {}
  },
  {
    name: 'AliDNS DoH',
    url: (name, type) => 'https://dns.alidns.com/resolve?name=' + encodeURIComponent(name) + '&type=' + encodeURIComponent(type),
    headers: {}
  }
];

let preferredDohIndex = 0;

async function queryDohSingle(name, type, signal) {
  const order = [
    preferredDohIndex,
    ...[0, 1, 2].filter(i => i !== preferredDohIndex)
  ];
  let lastError;
  for (const index of order) {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const provider = DOH_PROVIDERS[index];
    try {
      const json = await fetchJson(provider.url(name, type), {
        headers: provider.headers,
        signal,
        timeoutMs: 6500
      });
      preferredDohIndex = index;
      return { provider: provider.name, parsed: parseDohResponse(json, type), raw: json };
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError || new Error('DNS 查询失败');
}

export async function fetchIpPtr(ip, signal) {
  const cached = cacheGet(ptrCache, ip);
  if (cached !== undefined) return cached;
  const reverseName = ipToReversePtr(ip);
  if (!reverseName) return [];
  try {
    const { parsed } = await queryDohSingle(reverseName, 'PTR', signal);
    const hosts = parsed.records.filter(r => r.type === 'PTR').map(r => r.value);
    cacheSet(ptrCache, ip, hosts);
    return hosts;
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  }
}

export async function fetchIpRdap(ip, signal) {
  const cached = cacheGet(ipRdapCache, ip);
  if (cached !== undefined) return cached;
  try {
    const data = await fetchJson('https://rdap.org/ip/' + encodeURIComponent(ip), {
      headers: { Accept: 'application/rdap+json, application/json' },
      signal,
      timeoutMs: 9000
    });
    const parsed = parseIpRdap(data);
    if (parsed) cacheSet(ipRdapCache, ip, parsed);
    return parsed;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

export async function fetchDomainDns(hostname, signal) {
  const key = hostname.toLowerCase();
  const cached = cacheGet(dnsCache, key);
  if (cached) return cached;

  const types = ['A', 'AAAA', 'CNAME', 'NS', 'MX', 'TXT', 'SOA'];
  const settled = await Promise.allSettled(
    types.map(type => queryDohSingle(key, type, signal))
  );
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');

  const records = [];
  const seen = new Set();
  let provider = '';
  let soaZone = '';
  let nxdomain = false;
  let anySuccess = false;

  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue;
    anySuccess = true;
    const { provider: p, parsed } = outcome.value;
    if (!provider) provider = p;
    if (parsed.status === 3) nxdomain = true;
    if (!soaZone && parsed.soaZone) soaZone = parsed.soaZone;
    for (const rec of parsed.records) {
      const id = rec.type + '|' + rec.name + '|' + rec.value;
      if (seen.has(id)) continue;
      seen.add(id);
      records.push(rec);
    }
  }

  if (!anySuccess) {
    throw new Error('未能连接 DNS-over-HTTPS 解析服务，请检查网络后重试。');
  }

  const ipv4 = records.filter(r => r.type === 'A');
  const ipv6 = records.filter(r => r.type === 'AAAA');
  const cname = records.filter(r => r.type === 'CNAME');

  const result = { hostname: key, provider, records, ipv4, ipv6, cname, soaZone, nxdomain };
  cacheSet(dnsCache, key, result);
  return result;
}

async function getIanaBootstrap(signal) {
  if (!ianaBootstrapPromise) {
    ianaBootstrapPromise = fetchJson('https://data.iana.org/rdap/dns.json', {
      signal,
      timeoutMs: 6500
    }).catch(() => {
      ianaBootstrapPromise = null;
      return null;
    });
  }
  return ianaBootstrapPromise;
}

async function enrichWithRegistrarRdap(rdapInfo, fetchedUrl, signal) {
  if (!rdapInfo?.relatedRdapUrl || rdapInfo.relatedRdapUrl === fetchedUrl) return rdapInfo;
  // Only fetch registrar RDAP if registrant or abuse details are still missing.
  const needsMore = !rdapInfo.abuse.email || (!rdapInfo.registrant.name && !rdapInfo.registrant.org);
  if (!needsMore) return rdapInfo;
  try {
    const related = await fetchJson(rdapInfo.relatedRdapUrl, {
      headers: { Accept: 'application/rdap+json, application/json' },
      signal,
      timeoutMs: 5000
    });
    const secondary = parseDomainRdap(related, new URL(rdapInfo.relatedRdapUrl).hostname);
    return mergeDomainRdap(rdapInfo, secondary);
  } catch {
    return rdapInfo;
  }
}

export async function fetchDomainWhois(apexDomain, tld, signal) {
  const key = apexDomain.toLowerCase();
  const cached = cacheGet(whoisCache, key);
  if (cached) return cached;

  let notFound = false;
  const attempts = [];

  // 1. Direct authoritative registry RDAP via IANA bootstrap (or known extra server).
  const bootstrap = await getIanaBootstrap(signal);
  const directBase = findBootstrapRdapUrl(bootstrap, tld) || EXTRA_RDAP_SERVERS[tld] || '';
  if (directBase) {
    attempts.push({
      kind: 'rdap',
      label: new URL(directBase).hostname,
      url: directBase + 'domain/' + encodeURIComponent(key)
    });
  }

  // 2. rdap.org redirect service.
  attempts.push({
    kind: 'rdap',
    label: 'rdap.org',
    url: 'https://rdap.org/domain/' + encodeURIComponent(key)
  });

  // 3. Keyless CORS WHOIS/RDAP fallback.
  attempts.push({
    kind: 'domainee',
    label: 'domainee.dev',
    url: 'https://api.domainee.dev/v1/tools/whois-lookup?domain=' + encodeURIComponent(key)
  });

  for (const attempt of attempts) {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    try {
      const headers = attempt.kind === 'rdap'
        ? { Accept: 'application/rdap+json, application/json' }
        : {};
      const data = await fetchJson(attempt.url, { headers, signal, timeoutMs: 8500 });
      if (attempt.kind === 'rdap') {
        const parsed = parseDomainRdap(data, attempt.label);
        if (parsed) {
          const enriched = await enrichWithRegistrarRdap(parsed, attempt.url, signal);
          cacheSet(whoisCache, key, enriched);
          return enriched;
        }
      } else {
        const parsed = parseDomaineeWhois(data);
        if (parsed) {
          cacheSet(whoisCache, key, parsed);
          return parsed;
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error?.status === 404) {
        notFound = true;
        if (attempt.kind === 'rdap' && directBase && attempt.url.startsWith(directBase)) {
          return { notFound: true, domain: key, source: attempt.label };
        }
      }
    }
  }

  if (notFound) {
    return { notFound: true, domain: key, source: 'RDAP' };
  }
  return {
    unsupported: true,
    domain: key,
    tld
  };
}
