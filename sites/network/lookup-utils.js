// Pure parsing, validation, and normalization utilities for IP, DNS, and WHOIS/RDAP lookups.

const regionNames = typeof Intl !== 'undefined' && Intl.DisplayNames
  ? new Intl.DisplayNames(['zh-CN'], { type: 'region' })
  : null;

const CONTINENT_NAMES = {
  AF: '非洲',
  AM: '美洲',
  AN: '南极洲',
  AS: '亚洲',
  EU: '欧洲',
  NA: '北美洲',
  OC: '大洋洲',
  SA: '南美洲',
  AFRICA: '非洲',
  AMERICAS: '美洲',
  ANTARCTICA: '南极洲',
  ASIA: '亚洲',
  EUROPE: '欧洲',
  'NORTH AMERICA': '北美洲',
  OCEANIA: '大洋洲',
  'SOUTH AMERICA': '南美洲'
};

export const DNS_TYPE_CODES = {
  1: 'A',
  2: 'NS',
  5: 'CNAME',
  6: 'SOA',
  12: 'PTR',
  15: 'MX',
  16: 'TXT',
  28: 'AAAA',
  257: 'CAA'
};

export const DNS_RCODES = {
  0: 'NOERROR',
  1: 'FORMERR',
  2: 'SERVFAIL',
  3: 'NXDOMAIN',
  4: 'NOTIMP',
  5: 'REFUSED'
};

const EPP_STATUS_LABELS = {
  active: '正常（已激活）',
  ok: '正常',
  inactive: '未激活（未配置解析）',
  'client delete prohibited': '禁止删除（注册商锁）',
  'client transfer prohibited': '禁止转移（注册商锁）',
  'client update prohibited': '禁止更新（注册商锁）',
  'client hold': '暂停解析（注册商）',
  'client renew prohibited': '禁止续费（注册商锁）',
  'server delete prohibited': '禁止删除（注册局锁）',
  'server transfer prohibited': '禁止转移（注册局锁）',
  'server update prohibited': '禁止更新（注册局锁）',
  'server hold': '暂停解析（注册局）',
  'server renew prohibited': '禁止续费（注册局锁）',
  'add period': '新注册宽限期',
  'auto renew period': '自动续费宽限期',
  'renew period': '续费宽限期',
  'transfer period': '转移宽限期',
  'redemption period': '赎回期',
  'pending delete': '待删除',
  'pending transfer': '转移处理中',
  'pending update': '更新处理中',
  'pending create': '创建处理中',
  'pending renew': '续费处理中',
  'pending restore': '恢复处理中',
  locked: '已锁定',
  associated: '已关联',
  validated: '已验证',
  removed: '已移除'
};

// Curated multi-level public suffixes for determining registrable apex domains.
const MULTI_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'me.uk', 'net.uk', 'ltd.uk', 'plc.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'mil.cn',
  'com.hk', 'org.hk', 'edu.hk', 'gov.hk', 'net.hk', 'idv.hk',
  'com.tw', 'org.tw', 'edu.tw', 'gov.tw', 'net.tw', 'idv.tw', 'club.tw',
  'co.jp', 'ne.jp', 'or.jp', 'go.jp', 'ac.jp', 'ed.jp', 'gr.jp', 'lg.jp',
  'co.kr', 'or.kr', 'ne.kr', 'go.kr', 'ac.kr', 're.kr', 'pe.kr',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'com.sg', 'net.sg', 'org.sg', 'edu.sg', 'gov.sg', 'per.sg',
  'com.my', 'net.my', 'org.my', 'edu.my', 'gov.my',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'co.in', 'net.in', 'org.in', 'gov.in', 'ac.in', 'edu.in', 'res.in',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz', 'ac.nz',
  'co.za', 'org.za', 'gov.za', 'ac.za', 'net.za',
  'com.tr', 'org.tr', 'gov.tr', 'edu.tr', 'net.tr',
  'com.ar', 'org.ar', 'gov.ar', 'edu.ar',
  'com.vn', 'net.vn', 'org.vn', 'gov.vn', 'edu.vn',
  'co.id', 'or.id', 'go.id', 'ac.id', 'web.id', 'my.id',
  'com.ua', 'org.ua', 'net.ua', 'gov.ua', 'edu.ua',
  'com.pl', 'net.pl', 'org.pl', 'gov.pl', 'edu.pl',
  'co.il', 'org.il', 'gov.il', 'ac.il',
  'com.sa', 'org.sa', 'gov.sa', 'edu.sa',
  'com.eg', 'org.eg', 'gov.eg', 'edu.eg',
  'com.ng', 'org.ng', 'gov.ng', 'edu.ng',
  'co.th', 'or.th', 'go.th', 'ac.th', 'in.th',
  'com.ph', 'org.ph', 'gov.ph', 'edu.ph',
  'com.pk', 'org.pk', 'gov.pk', 'edu.pk',
  'com.co', 'org.co', 'gov.co', 'edu.co',
  'com.pe', 'org.pe', 'gob.pe', 'edu.pe',
  'com.ve', 'org.ve', 'gob.ve', 'com.ec', 'com.uy', 'com.py', 'com.bo',
  'com.do', 'com.gt', 'com.hn', 'com.sv', 'com.ni', 'com.pa', 'com.pr',
  'co.ke', 'or.ke', 'go.ke', 'co.tz', 'co.ug', 'com.gh', 'com.bd', 'com.np',
  'com.ru', 'net.ru', 'org.ru', 'pp.ru', 'spb.ru', 'msk.ru',
  'com.mo', 'org.mo', 'gov.mo', 'edu.mo'
]);

export function countryCodeToFlag(code) {
  if (typeof code !== 'string' || !/^[A-Za-z]{2}$/.test(code)) return '';
  const upper = code.toUpperCase();
  return String.fromCodePoint(0x1f1e6 + upper.charCodeAt(0) - 65, 0x1f1e6 + upper.charCodeAt(1) - 65);
}

export function countryNameZh(code, fallback = '') {
  if (typeof code === 'string' && /^[A-Za-z]{2}$/.test(code) && regionNames) {
    try {
      const name = regionNames.of(code.toUpperCase());
      if (name && name.toUpperCase() !== code.toUpperCase()) return name;
    } catch {
      // Ignore unsupported region code
    }
  }
  return fallback || '';
}

export function continentNameZh(code, fallback = '') {
  const codeKey = typeof code === 'string' ? code.trim().toUpperCase() : '';
  const nameKey = typeof fallback === 'string' ? fallback.trim().toUpperCase() : '';
  return CONTINENT_NAMES[codeKey] || CONTINENT_NAMES[nameKey] || fallback || '';
}

// Parse strict IPv4 into [a, b, c, d] octets or null.
export function parseIpv4(input) {
  if (typeof input !== 'string') return null;
  const parts = input.split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

// Parse strict IPv6 into 8 16-bit group numbers or null.
export function parseIpv6(input) {
  if (typeof input !== 'string' || !input.includes(':')) return null;
  let text = input.toLowerCase();
  const zoneIndex = text.indexOf('%');
  if (zoneIndex !== -1) text = text.slice(0, zoneIndex);
  if (!text || text.includes(':::')) return null;

  const halves = text.split('::');
  if (halves.length > 2) return null;

  function parseSide(side) {
    if (!side) return [];
    const tokens = side.split(':');
    const groups = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(token);
        if (!v4) return null;
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  }

  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;

  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

// Format 8 16-bit groups using RFC 5952 canonical IPv6 compression.
export function formatIpv6(groups) {
  let bestStart = -1, bestLen = 0;
  let curStart = -1, curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  const hex = groups.map(g => g.toString(16));
  if (bestLen < 2) return hex.join(':');
  const head = hex.slice(0, bestStart).join(':');
  const tail = hex.slice(bestStart + bestLen).join(':');
  return head + '::' + tail;
}

// Extract and validate an IPv4 or IPv6 address from raw input (also tolerates URLs or ip:port).
export function parseIpInput(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;

  if (/^https?:\/\//i.test(text)) {
    try {
      text = new URL(text).hostname;
    } catch {
      return null;
    }
  } else {
    // Strip path/query/hash if someone pasted "1.1.1.1/test"
    const slash = text.search(/[/?#]/);
    if (slash !== -1) text = text.slice(0, slash);
  }

  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close === -1) return null;
    text = text.slice(1, close);
  } else if (text.includes('.') && (text.match(/:/g)?.length || 0) === 1) {
    // Strip IPv4 :port
    text = text.slice(0, text.lastIndexOf(':'));
  }

  const v4 = parseIpv4(text);
  if (v4) {
    return { ip: v4.join('.'), version: 4, octets: v4 };
  }
  const v6 = parseIpv6(text);
  if (v6) {
    return { ip: formatIpv6(v6), version: 6, groups: v6 };
  }
  return null;
}

export function classifySpecialIp(ipOrParsed) {
  const parsed = typeof ipOrParsed === 'string' ? parseIpInput(ipOrParsed) : ipOrParsed;
  if (!parsed) return null;

  if (parsed.version === 4) {
    const [a, b, c, d] = parsed.octets;
    if (a === 0) return { cidr: '0.0.0.0/8', label: '当前网络 / 未指定地址', rfc: 'RFC 1122', detail: '仅用于本机或未指定源地址，不可在公网路由。' };
    if (a === 10) return { cidr: '10.0.0.0/8', label: '私有局域网地址', rfc: 'RFC 1918', detail: '用于内部局域网通信，无公网地理位置归属。' };
    if (a === 100 && b >= 64 && b <= 127) return { cidr: '100.64.0.0/10', label: '运营商级 NAT 共享地址', rfc: 'RFC 6598', detail: '用于运营商 CGNAT 内部地址转换，无独立公网地理归属。' };
    if (a === 127) return { cidr: '127.0.0.0/8', label: '本地回环地址', rfc: 'RFC 1122', detail: '指向当前设备本机（localhost），流量不会离开本机网卡。' };
    if (a === 169 && b === 254) return { cidr: '169.254.0.0/16', label: '链路本地地址', rfc: 'RFC 3927', detail: 'DHCP 未获取地址时的自动配置地址，仅在当前链路有效。' };
    if (a === 172 && b >= 16 && b <= 31) return { cidr: '172.16.0.0/12', label: '私有局域网地址', rfc: 'RFC 1918', detail: '用于内部局域网或容器网络，无公网地理位置归属。' };
    if (a === 192 && b === 0 && c === 0) return { cidr: '192.0.0.0/24', label: 'IETF 协议保留地址', rfc: 'RFC 6890', detail: '保留用于 IETF 协议分配。' };
    if (a === 192 && b === 0 && c === 2) return { cidr: '192.0.2.0/24', label: '文档示例地址 (TEST-NET-1)', rfc: 'RFC 5737', detail: '专供文档和示例使用，不在公网路由。' };
    if (a === 192 && b === 168) return { cidr: '192.168.0.0/16', label: '私有局域网地址', rfc: 'RFC 1918', detail: '常见于家庭路由器与办公内网，无公网地理位置归属。' };
    if (a === 198 && (b === 18 || b === 19)) return { cidr: '198.18.0.0/15', label: '基准测试网络地址', rfc: 'RFC 2544', detail: '保留用于网络设备性能测试。' };
    if (a === 198 && b === 51 && c === 100) return { cidr: '198.51.100.0/24', label: '文档示例地址 (TEST-NET-2)', rfc: 'RFC 5737', detail: '专供文档和示例使用，不在公网路由。' };
    if (a === 203 && b === 0 && c === 113) return { cidr: '203.0.113.0/24', label: '文档示例地址 (TEST-NET-3)', rfc: 'RFC 5737', detail: '专供文档和示例使用，不在公网路由。' };
    if (a >= 224 && a <= 239) return { cidr: '224.0.0.0/4', label: '组播地址', rfc: 'RFC 5771', detail: '用于多播通信，无固定单一地理位置。' };
    if (a === 255 && b === 255 && c === 255 && d === 255) return { cidr: '255.255.255.255/32', label: '受限广播地址', rfc: 'RFC 919', detail: '表示当前局域网内所有主机的广播地址。' };
    if (a >= 240) return { cidr: '240.0.0.0/4', label: '保留地址', rfc: 'RFC 1112', detail: '保留用于未来用途，不在公网路由。' };
    return null;
  }

  const g = parsed.groups;
  const allZero = g.every(v => v === 0);
  if (allZero) return { cidr: '::/128', label: '未指定地址', rfc: 'RFC 4291', detail: '表示未指定 IPv6 地址，不可在公网路由。' };
  if (g.slice(0, 7).every(v => v === 0) && g[7] === 1) {
    return { cidr: '::1/128', label: '本地回环地址', rfc: 'RFC 4291', detail: '指向当前设备本机（IPv6 localhost）。' };
  }
  if (g.slice(0, 5).every(v => v === 0) && g[5] === 0xffff) {
    const v4 = [(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff];
    const nested = classifySpecialIp({ ip: v4.join('.'), version: 4, octets: v4 });
    return {
      cidr: '::ffff:0:0/96',
      label: nested ? 'IPv4 映射地址（' + nested.label + '）' : 'IPv4 映射地址',
      rfc: 'RFC 4291',
      detail: '对应 IPv4 地址 ' + v4.join('.') + (nested ? '，' + nested.detail : '，可直接查询对应 IPv4 获取归属地。')
    };
  }
  if ((g[0] & 0xfe00) === 0xfc00) return { cidr: 'fc00::/7', label: '唯一本地私有地址 (ULA)', rfc: 'RFC 4193', detail: '用于内部私有 IPv6 网络，不在公网路由。' };
  if ((g[0] & 0xffc0) === 0xfe80) return { cidr: 'fe80::/10', label: '链路本地地址', rfc: 'RFC 4291', detail: '仅在当前本地网络链路内有效，不可跨路由转发。' };
  if (g[0] === 0x2001 && g[1] === 0x0db8) return { cidr: '2001:db8::/32', label: '文档示例地址', rfc: 'RFC 3849', detail: '专供文档和示例使用，不在公网路由。' };
  if ((g[0] & 0xff00) === 0xff00) return { cidr: 'ff00::/8', label: 'IPv6 组播地址', rfc: 'RFC 4291', detail: '用于多播通信，无固定地理位置。' };
  return null;
}

export function ipToReversePtr(ipOrParsed) {
  const parsed = typeof ipOrParsed === 'string' ? parseIpInput(ipOrParsed) : ipOrParsed;
  if (!parsed) return null;
  if (parsed.version === 4) {
    return [...parsed.octets].reverse().join('.') + '.in-addr.arpa';
  }
  const nibbles = parsed.groups
    .map(g => g.toString(16).padStart(4, '0'))
    .join('')
    .split('')
    .reverse()
    .join('.');
  return nibbles + '.ip6.arpa';
}

export function extractApexDomain(asciiHostname, soaZone = '') {
  const host = String(asciiHostname || '').toLowerCase().replace(/\.$/, '');
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return host;

  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_LEVEL_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }

  // If SOA zone is an ancestor of host and has at least 2 labels (and isn't itself a multi-level suffix),
  // prefer the shorter apex only when it matches a valid registrable ancestor.
  const cleanSoa = String(soaZone || '').toLowerCase().replace(/\.$/, '');
  if (cleanSoa && cleanSoa !== host && host.endsWith('.' + cleanSoa)) {
    const soaLabels = cleanSoa.split('.');
    if (soaLabels.length >= 2 && !MULTI_LEVEL_SUFFIXES.has(cleanSoa)) {
      return cleanSoa;
    }
  }

  return lastTwo;
}

export function parseDomainInput(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;

  // Strip scheme or leading //
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\/\//, '');
  // Strip userinfo@
  const atIndex = text.indexOf('@');
  const slashIndex = text.search(/[/?#]/);
  if (atIndex !== -1 && (slashIndex === -1 || atIndex < slashIndex)) {
    text = text.slice(atIndex + 1);
  }
  // Strip path, query, hash
  const endIndex = text.search(/[/?#]/);
  if (endIndex !== -1) text = text.slice(0, endIndex);
  // Strip port (not IPv6)
  if (!text.startsWith('[') && (text.match(/:/g)?.length || 0) === 1) {
    text = text.slice(0, text.lastIndexOf(':'));
  }
  text = text.replace(/\.+$/, '').trim();
  if (!text || /\s/.test(text)) return null;

  // Reject IP addresses here (caller can redirect user to IP lookup)
  if (parseIpInput(text)) return null;

  let ascii;
  try {
    ascii = new URL('http://' + text).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }

  if (!ascii || ascii.length > 253 || !ascii.includes('.')) return null;
  if (parseIpInput(ascii)) return null;

  const labels = ascii.split('.');
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!label || label.length > 63) return null;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return null;
  }
  const tld = labels[labels.length - 1];
  if (!/^([a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)) return null;

  const display = text.toLowerCase();
  const apex = extractApexDomain(ascii);
  return {
    ascii,
    display: display === ascii ? ascii : display,
    isIdn: ascii !== display && ascii.includes('xn--'),
    apex,
    tld
  };
}

function cleanText(value) {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (!s || /^(unknown|none|null|undefined|-|n\/a)$/i.test(s)) return '';
  return s;
}

function parseCoord(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeAsn(rawAsn) {
  if (rawAsn === null || rawAsn === undefined || rawAsn === '') return { asn: '', asnNumber: null };
  const match = String(rawAsn).match(/(\d+)/);
  if (!match) return { asn: '', asnNumber: null };
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0 || num === 64512) return { asn: '', asnNumber: null };
  return { asn: 'AS' + num, asnNumber: num };
}

function formatOffsetSeconds(seconds) {
  if (!Number.isFinite(seconds)) return '';
  const sign = seconds >= 0 ? '+' : '-';
  const abs = Math.abs(Math.round(seconds));
  const h = String(Math.floor(abs / 3600)).padStart(2, '0');
  const m = String(Math.floor((abs % 3600) / 60)).padStart(2, '0');
  return 'UTC' + sign + h + ':' + m;
}

function buildLocationText(country, region, city) {
  const parts = [];
  for (const part of [country, region, city]) {
    if (!part) continue;
    if (parts.some(prev => prev.toLowerCase() === part.toLowerCase())) continue;
    parts.push(part);
  }
  return parts.join(' · ');
}

// Normalize responses from ipwho.is, freeipapi, ip.sb, and geojs into a unified GeoInfo object.
export function normalizeGeoResponse(provider, raw) {
  if (!raw || typeof raw !== 'object') return null;

  let ip = '', countryCode = '', countryRaw = '', continentCode = '', continentRaw = '';
  let region = '', regionCode = '', city = '', postal = '';
  let latitude = null, longitude = null;
  let timezone = '', utcOffset = '';
  let asnInfo = { asn: '', asnNumber: null };
  let org = '', isp = '', domain = '';
  let isProxy = null;

  if (provider === 'ipwho.is') {
    if (raw.success === false) return null;
    ip = cleanText(raw.ip);
    countryCode = cleanText(raw.country_code).toUpperCase();
    countryRaw = cleanText(raw.country);
    continentCode = cleanText(raw.continent_code).toUpperCase();
    continentRaw = cleanText(raw.continent);
    region = cleanText(raw.region);
    regionCode = cleanText(raw.region_code);
    city = cleanText(raw.city);
    postal = cleanText(raw.postal);
    latitude = parseCoord(raw.latitude);
    longitude = parseCoord(raw.longitude);
    timezone = cleanText(raw.timezone?.id);
    utcOffset = raw.timezone?.utc ? 'UTC' + raw.timezone.utc : formatOffsetSeconds(raw.timezone?.offset);
    asnInfo = normalizeAsn(raw.connection?.asn);
    org = cleanText(raw.connection?.org);
    isp = cleanText(raw.connection?.isp);
    domain = cleanText(raw.connection?.domain);
  } else if (provider === 'freeipapi') {
    ip = cleanText(raw.ipAddress);
    countryCode = cleanText(raw.countryCode).toUpperCase();
    countryRaw = cleanText(raw.countryName);
    continentCode = cleanText(raw.continentCode).toUpperCase();
    continentRaw = cleanText(raw.continent);
    region = cleanText(raw.regionName);
    regionCode = cleanText(raw.regionCode);
    city = cleanText(raw.cityName);
    postal = cleanText(raw.zipCode);
    latitude = parseCoord(raw.latitude);
    longitude = parseCoord(raw.longitude);
    timezone = Array.isArray(raw.timeZones) && raw.timeZones.length === 1 ? cleanText(raw.timeZones[0]) : '';
    asnInfo = normalizeAsn(raw.asn);
    org = cleanText(raw.asnOrganization);
    isp = org;
    if (typeof raw.isProxy === 'boolean') isProxy = raw.isProxy;
  } else if (provider === 'ip.sb') {
    ip = cleanText(raw.ip);
    countryCode = cleanText(raw.country_code).toUpperCase();
    countryRaw = cleanText(raw.country);
    continentCode = cleanText(raw.continent_code).toUpperCase();
    region = cleanText(raw.region);
    regionCode = cleanText(raw.region_code);
    city = cleanText(raw.city);
    postal = cleanText(raw.postal_code);
    latitude = parseCoord(raw.latitude);
    longitude = parseCoord(raw.longitude);
    timezone = cleanText(raw.timezone);
    utcOffset = formatOffsetSeconds(raw.offset);
    asnInfo = normalizeAsn(raw.asn);
    org = cleanText(raw.asn_organization) || cleanText(raw.organization);
    isp = cleanText(raw.isp) || cleanText(raw.organization);
  } else if (provider === 'geojs') {
    ip = cleanText(raw.ip);
    countryCode = cleanText(raw.country_code).toUpperCase();
    countryRaw = cleanText(raw.country);
    continentCode = cleanText(raw.continent_code).toUpperCase();
    region = cleanText(raw.region);
    city = cleanText(raw.city);
    latitude = parseCoord(raw.latitude);
    longitude = parseCoord(raw.longitude);
    timezone = cleanText(raw.timezone);
    asnInfo = normalizeAsn(raw.asn);
    org = cleanText(raw.organization_name);
    if (!org && typeof raw.organization === 'string') {
      org = cleanText(raw.organization.replace(/^AS\d+\s*/i, ''));
    }
    isp = org;
  } else {
    return null;
  }

  const parsed = parseIpInput(ip);
  if (!parsed) return null;

  // Prefer localized zh-CN country name; if ipwho.is already returned zh-CN, keep it or Intl name.
  const hasCjk = /[\u4e00-\u9fff]/.test(countryRaw);
  const country = hasCjk ? countryRaw : (countryNameZh(countryCode, countryRaw) || countryRaw);
  const continent = /[\u4e00-\u9fff]/.test(continentRaw) ? continentRaw : continentNameZh(continentCode, continentRaw);
  const flag = countryCodeToFlag(countryCode);
  const locationText = buildLocationText(country, region, city);

  return {
    provider,
    ip: parsed.ip,
    version: parsed.version,
    countryCode,
    country,
    countryEn: hasCjk ? '' : countryRaw,
    continentCode,
    continent,
    region,
    regionCode,
    city,
    postal,
    locationText: locationText || '暂无地理位置数据',
    flag,
    latitude,
    longitude,
    timezone,
    utcOffset,
    asn: asnInfo.asn,
    asnNumber: asnInfo.asnNumber,
    org,
    isp,
    domain,
    isProxy,
    raw
  };
}

function stripTrailingDot(value) {
  return String(value ?? '').replace(/\.$/, '');
}

function cleanTxtRecord(data) {
  const s = String(data ?? '').trim();
  // DoH TXT values often come wrapped in quotes or multi-segment `"part1" "part2"`
  if (s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/"\s+"/g, '');
  }
  return s;
}

export function parseDohResponse(json, expectedType = '') {
  if (!json || typeof json !== 'object') {
    return { status: -1, rcode: 'ERROR', records: [], soaZone: '' };
  }
  const status = typeof json.Status === 'number' ? json.Status : 0;
  const rcode = DNS_RCODES[status] || ('RCODE_' + status);
  const records = [];
  const seen = new Set();

  for (const item of json.Answer || []) {
    const type = DNS_TYPE_CODES[item.type] || String(item.type || expectedType);
    const name = stripTrailingDot(item.name || '').toLowerCase();
    const ttl = typeof item.TTL === 'number' ? item.TTL : null;
    let value = String(item.data ?? '').trim();
    if (['CNAME', 'NS', 'PTR'].includes(type)) {
      value = stripTrailingDot(value).toLowerCase();
    } else if (type === 'MX') {
      const parts = value.split(/\s+/);
      if (parts.length >= 2) value = parts[0] + ' ' + stripTrailingDot(parts[1]).toLowerCase();
    } else if (type === 'TXT') {
      value = cleanTxtRecord(value);
    } else if (type === 'A' || type === 'AAAA') {
      const parsed = parseIpInput(value);
      if (parsed) value = parsed.ip;
    }
    const key = type + '|' + name + '|' + value;
    if (!value || seen.has(key)) continue;
    seen.add(key);
    records.push({ type, name, ttl, value });
  }

  let soaZone = '';
  for (const list of [json.Answer || [], json.Authority || []]) {
    const soa = list.find(item => item.type === 6 || item.type === 'SOA');
    if (soa?.name) {
      soaZone = stripTrailingDot(soa.name).toLowerCase();
      break;
    }
  }

  return { status, rcode, records, soaZone };
}

// Parse jCard (RFC 7095) vcardArray from an RDAP entity.
function parseVcard(vcardArray) {
  const result = { fn: '', org: '', email: '', tel: '', address: '', country: '' };
  if (!Array.isArray(vcardArray) || vcardArray[0] !== 'vcard' || !Array.isArray(vcardArray[1])) {
    return result;
  }
  for (const prop of vcardArray[1]) {
    if (!Array.isArray(prop) || prop.length < 4) continue;
    const key = String(prop[0] || '').toLowerCase();
    const params = prop[1] && typeof prop[1] === 'object' ? prop[1] : {};
    const val = prop[3];

    if (key === 'fn' && !result.fn) {
      result.fn = cleanText(Array.isArray(val) ? val.join(' ') : val);
    } else if (key === 'org' && !result.org) {
      result.org = cleanText(Array.isArray(val) ? val.filter(Boolean).join(', ') : val);
    } else if (key === 'email' && !result.email) {
      result.email = cleanText(val);
    } else if (key === 'tel' && !result.tel) {
      result.tel = cleanText(String(val || '').replace(/^tel:/i, ''));
    } else if (key === 'adr') {
      if (params.cc && !result.country) result.country = cleanText(params.cc).toUpperCase();
      if (params.label && !result.address) {
        result.address = cleanText(String(params.label).replace(/\s*\n\s*/g, ', '));
      } else if (Array.isArray(val)) {
        // jCard adr: [pobox, ext, street, locality, region, code, country]
        const parts = val.flat().map(cleanText).filter(Boolean);
        if (parts.length && !result.address) result.address = parts.join(', ');
        if (!result.country && val[6]) result.country = cleanText(val[6]);
      }
    }
  }
  return result;
}

export function describeEppStatus(code) {
  const raw = String(code || '').trim();
  const normalized = raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
  return {
    code: raw,
    label: EPP_STATUS_LABELS[normalized] || raw
  };
}

export function formatIsoDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = n => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function describeDomainAge(createdIso, now = Date.now()) {
  if (!createdIso) return '';
  const created = new Date(createdIso).getTime();
  if (Number.isNaN(created) || created > now) return '';
  const days = Math.floor((now - created) / 86400000);
  if (days < 30) return '已注册 ' + days + ' 天';
  const years = Math.floor(days / 365.25);
  const months = Math.floor((days - years * 365.25) / 30.44);
  if (years === 0) return '已注册 ' + months + ' 个月';
  return months > 0 ? '已注册 ' + years + ' 年 ' + months + ' 个月' : '已注册 ' + years + ' 年';
}

export function describeExpiry(expiresIso, now = Date.now()) {
  if (!expiresIso) return null;
  const expires = new Date(expiresIso).getTime();
  if (Number.isNaN(expires)) return null;
  const days = Math.ceil((expires - now) / 86400000);
  if (days < 0) {
    return { days, state: 'expired', text: '已过期 ' + Math.abs(days) + ' 天' };
  }
  if (days === 0) {
    return { days: 0, state: 'soon', text: '今日到期' };
  }
  if (days <= 30) {
    return { days, state: 'soon', text: '剩余 ' + days + ' 天（即将到期）' };
  }
  if (days >= 365) {
    const years = Math.floor(days / 365);
    const rem = days % 365;
    return { days, state: 'ok', text: '剩余 ' + years + ' 年' + (rem > 0 ? ' ' + rem + ' 天' : '') };
  }
  return { days, state: 'ok', text: '剩余 ' + days + ' 天' };
}

function collectEntities(entities, roleMap) {
  if (!Array.isArray(entities)) return;
  for (const entity of entities) {
    if (!entity || typeof entity !== 'object') continue;
    const roles = Array.isArray(entity.roles) ? entity.roles.map(r => String(r).toLowerCase()) : [];
    for (const role of roles) {
      if (!roleMap.has(role)) roleMap.set(role, entity);
    }
    if (Array.isArray(entity.entities)) collectEntities(entity.entities, roleMap);
  }
}

export function parseDomainRdap(data, source = 'RDAP', now = Date.now()) {
  if (!data || typeof data !== 'object') return null;

  const domain = stripTrailingDot(data.ldhName || data.unicodeName || '').toLowerCase();
  const unicodeName = stripTrailingDot(data.unicodeName || '');
  const handle = cleanText(data.handle);

  const events = {};
  for (const ev of data.events || []) {
    const action = String(ev?.eventAction || '').toLowerCase();
    if (!ev?.eventDate) continue;
    if (action === 'registration' && !events.created) events.created = ev.eventDate;
    else if (action === 'expiration' && !events.expires) events.expires = ev.eventDate;
    else if (action === 'last changed' && !events.updated) events.updated = ev.eventDate;
    else if (action === 'transfer' && !events.transferred) events.transferred = ev.eventDate;
    else if (action === 'last update of rdap database' && !events.rdapUpdated) events.rdapUpdated = ev.eventDate;
  }

  const roleMap = new Map();
  collectEntities(data.entities, roleMap);

  const registrarEntity = roleMap.get('registrar');
  const registrarVcard = parseVcard(registrarEntity?.vcardArray);
  const ianaIdObj = (registrarEntity?.publicIds || []).find(p => /iana/i.test(p?.type || ''));
  const registrarLink = (registrarEntity?.links || []).find(l => l?.href && /^https?:\/\//i.test(l.href));
  const registrar = {
    name: registrarVcard.fn || registrarVcard.org || cleanText(registrarEntity?.handle),
    ianaId: cleanText(ianaIdObj?.identifier),
    url: registrarLink?.href || ''
  };

  const abuseEntity = roleMap.get('abuse');
  const abuseVcard = parseVcard(abuseEntity?.vcardArray);
  const abuse = {
    email: abuseVcard.email,
    phone: abuseVcard.tel
  };

  const registrantEntity = roleMap.get('registrant');
  const registrantVcard = parseVcard(registrantEntity?.vcardArray);
  const redactedByList = Array.isArray(data.redacted) && data.redacted.length > 0;
  const registrantHasInfo = Boolean(registrantVcard.fn || registrantVcard.org || registrantVcard.email || registrantVcard.address || registrantVcard.country);
  const registrant = {
    name: registrantVcard.fn,
    org: registrantVcard.org,
    email: registrantVcard.email,
    country: registrantVcard.country,
    address: registrantVcard.address,
    redacted: !registrantHasInfo && (redactedByList || Boolean(registrantEntity) || Boolean(registrar.name))
  };

  const nameservers = Array.from(new Set(
    (data.nameservers || [])
      .map(ns => stripTrailingDot(ns?.ldhName || ns?.unicodeName || '').toLowerCase())
      .filter(Boolean)
  )).sort();

  const statuses = Array.from(new Set(
    (data.status || []).map(s => String(s || '').trim()).filter(Boolean)
  )).map(describeEppStatus);

  let dnssec = null;
  if (data.secureDNS && typeof data.secureDNS.delegationSigned === 'boolean') {
    dnssec = data.secureDNS.delegationSigned;
  }

  let relatedRdapUrl = '';
  for (const link of data.links || []) {
    if (link?.rel === 'related' && typeof link.href === 'string' && /^https:\/\//i.test(link.href)) {
      if (!link.type || /rdap|json/i.test(link.type)) {
        relatedRdapUrl = link.href;
        break;
      }
    }
  }

  return {
    protocol: 'RDAP',
    source,
    domain,
    unicodeName: unicodeName && unicodeName.toLowerCase() !== domain ? unicodeName : '',
    handle,
    registrar,
    abuse,
    registrant,
    dates: {
      created: events.created || '',
      updated: events.updated || '',
      expires: events.expires || '',
      transferred: events.transferred || '',
      rdapUpdated: events.rdapUpdated || ''
    },
    ageText: describeDomainAge(events.created, now),
    expiryInfo: describeExpiry(events.expires, now),
    statuses,
    nameservers,
    dnssec,
    relatedRdapUrl,
    raw: data
  };
}

export function mergeDomainRdap(primary, secondary, now = Date.now()) {
  if (!secondary) return primary;
  if (!primary) return secondary;
  const mergedDates = {
    created: primary.dates.created || secondary.dates.created,
    updated: primary.dates.updated || secondary.dates.updated,
    expires: primary.dates.expires || secondary.dates.expires,
    transferred: primary.dates.transferred || secondary.dates.transferred,
    rdapUpdated: primary.dates.rdapUpdated || secondary.dates.rdapUpdated
  };
  const regPrimary = primary.registrant;
  const regSecondary = secondary.registrant;
  const mergedRegistrant = {
    name: regPrimary.name || regSecondary.name,
    org: regPrimary.org || regSecondary.org,
    email: regPrimary.email || regSecondary.email,
    country: regPrimary.country || regSecondary.country,
    address: regPrimary.address || regSecondary.address,
    redacted: false
  };
  mergedRegistrant.redacted = !(mergedRegistrant.name || mergedRegistrant.org || mergedRegistrant.email || mergedRegistrant.address || mergedRegistrant.country)
    && (regPrimary.redacted || regSecondary.redacted);

  return {
    ...primary,
    handle: primary.handle || secondary.handle,
    registrar: {
      name: primary.registrar.name || secondary.registrar.name,
      ianaId: primary.registrar.ianaId || secondary.registrar.ianaId,
      url: primary.registrar.url || secondary.registrar.url
    },
    abuse: {
      email: primary.abuse.email || secondary.abuse.email,
      phone: primary.abuse.phone || secondary.abuse.phone
    },
    registrant: mergedRegistrant,
    dates: mergedDates,
    ageText: describeDomainAge(mergedDates.created, now),
    expiryInfo: describeExpiry(mergedDates.expires, now),
    statuses: primary.statuses.length ? primary.statuses : secondary.statuses,
    nameservers: primary.nameservers.length ? primary.nameservers : secondary.nameservers,
    dnssec: primary.dnssec !== null ? primary.dnssec : secondary.dnssec
  };
}

export function parseDomaineeWhois(payload, now = Date.now()) {
  if (!payload || payload.ok !== true || !payload.data) return null;
  const d = payload.data;
  const domain = stripTrailingDot(d.domain || '').toLowerCase();
  const nameservers = Array.from(new Set(
    (d.nameServers || d.nameservers || []).map(ns => stripTrailingDot(ns).toLowerCase()).filter(Boolean)
  )).sort();
  const statuses = Array.from(new Set(
    (d.status || []).map(s => String(s || '').trim()).filter(Boolean)
  )).map(describeEppStatus);

  const registrantName = cleanText(d.registrant?.name || d.registrantName);
  const registrantOrg = cleanText(d.registrant?.organization || d.registrantOrg);
  const registrantCountry = cleanText(d.registrant?.country || d.registrantCountry);
  const hasRegistrant = Boolean(registrantName || registrantOrg || registrantCountry);

  return {
    protocol: 'WHOIS / RDAP',
    source: 'domainee.dev',
    domain,
    unicodeName: '',
    handle: cleanText(d.handle || d.registryDomainId),
    registrar: {
      name: cleanText(d.registrar),
      ianaId: cleanText(d.registrarIanaId),
      url: cleanText(d.registrarUrl)
    },
    abuse: {
      email: cleanText(d.abuseEmail),
      phone: cleanText(d.abusePhone)
    },
    registrant: {
      name: registrantName,
      org: registrantOrg,
      email: cleanText(d.registrant?.email),
      country: registrantCountry,
      address: '',
      redacted: !hasRegistrant
    },
    dates: {
      created: cleanText(d.created),
      updated: cleanText(d.updated),
      expires: cleanText(d.expires),
      transferred: '',
      rdapUpdated: ''
    },
    ageText: describeDomainAge(d.created, now),
    expiryInfo: describeExpiry(d.expires, now),
    statuses,
    nameservers,
    dnssec: typeof d.dnssec === 'boolean' ? d.dnssec : null,
    relatedRdapUrl: '',
    raw: payload
  };
}

export function parseIpRdap(data) {
  if (!data || typeof data !== 'object') return null;

  const cidrs = [];
  for (const item of data.cidr0_cidrs || []) {
    const prefix = item?.v4prefix || item?.v6prefix;
    if (prefix !== undefined && item?.length !== undefined) {
      cidrs.push(prefix + '/' + item.length);
    }
  }
  const startAddress = cleanText(data.startAddress);
  const endAddress = cleanText(data.endAddress);
  const range = startAddress && endAddress ? startAddress + ' - ' + endAddress : '';

  const events = {};
  for (const ev of data.events || []) {
    const action = String(ev?.eventAction || '').toLowerCase();
    if (!ev?.eventDate) continue;
    if (action === 'registration' && !events.created) events.created = ev.eventDate;
    else if (action === 'last changed' && !events.updated) events.updated = ev.eventDate;
  }

  const roleMap = new Map();
  collectEntities(data.entities, roleMap);
  const registrantEntity = roleMap.get('registrant') || roleMap.get('administrative') || roleMap.get('technical');
  const regVcard = parseVcard(registrantEntity?.vcardArray);
  const abuseEntity = roleMap.get('abuse');
  const abuseVcard = parseVcard(abuseEntity?.vcardArray);

  const countryCode = cleanText(data.country).toUpperCase();

  return {
    name: cleanText(data.name),
    handle: cleanText(data.handle),
    parentHandle: cleanText(data.parentHandle),
    type: cleanText(data.type),
    ipVersion: cleanText(data.ipVersion),
    cidrs,
    range,
    countryCode,
    country: countryNameZh(countryCode, countryCode),
    org: regVcard.org || regVcard.fn || cleanText(registrantEntity?.handle),
    address: regVcard.address,
    abuseEmail: abuseVcard.email,
    abusePhone: abuseVcard.tel,
    status: (data.status || []).map(s => String(s || '').trim()).filter(Boolean),
    dates: {
      created: events.created || '',
      updated: events.updated || ''
    },
    raw: data
  };
}

export function findBootstrapRdapUrl(bootstrapJson, tld) {
  if (!bootstrapJson || !Array.isArray(bootstrapJson.services) || !tld) return '';
  const target = String(tld).toLowerCase().replace(/^\./, '');
  for (const entry of bootstrapJson.services) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [tlds, urls] = entry;
    if (!Array.isArray(tlds) || !Array.isArray(urls)) continue;
    if (tlds.some(item => String(item).toLowerCase() === target)) {
      const httpsUrl = urls.find(u => typeof u === 'string' && /^https:\/\//i.test(u));
      if (httpsUrl) return httpsUrl.endsWith('/') ? httpsUrl : httpsUrl + '/';
    }
  }
  return '';
}

export function formatLocalTime(timezone) {
  if (!timezone) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date());
  } catch {
    return '';
  }
}

export function openStreetMapUrl(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
  const latStr = lat.toFixed(4);
  const lonStr = lon.toFixed(4);
  return 'https://www.openstreetmap.org/?mlat=' + latStr + '&mlon=' + lonStr + '#map=11/' + latStr + '/' + lonStr;
}
