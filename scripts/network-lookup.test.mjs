import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifySpecialIp,
  countryCodeToFlag,
  describeDomainAge,
  describeEppStatus,
  describeExpiry,
  extractApexDomain,
  findBootstrapRdapUrl,
  ipToReversePtr,
  mergeDomainRdap,
  normalizeGeoResponse,
  openStreetMapUrl,
  parseDohResponse,
  parseDomainInput,
  parseDomainRdap,
  parseDomaineeWhois,
  parseIpInput,
  parseIpRdap
} from '../sites/network/lookup-utils.js';

test('IPv4 与 IPv6 输入解析、去端口/网址及严格校验', () => {
  assert.deepEqual(parseIpInput('8.8.8.8')?.ip, '8.8.8.8');
  assert.equal(parseIpInput('https://1.1.1.1:443/dns-query')?.ip, '1.1.1.1');
  assert.equal(parseIpInput('223.5.5.5:53')?.ip, '223.5.5.5');
  assert.equal(parseIpInput('[2001:4860:4860:0000:0000:0000:0000:8888]:443')?.ip, '2001:4860:4860::8888');
  assert.equal(parseIpInput('fe80::1%eth0')?.ip, 'fe80::1');
  assert.equal(parseIpInput('::ffff:192.0.2.1')?.version, 6);

  for (const invalid of ['', '01.2.3.4', '256.1.1.1', '1.2.3', 'github.com', '2001:::1', 'gggg::1']) {
    assert.equal(parseIpInput(invalid), null, 'should reject: ' + invalid);
  }
});

test('特殊/私有 IP 本地分类覆盖常见 IPv4 与 IPv6 保留段', () => {
  assert.equal(classifySpecialIp('127.0.0.1')?.cidr, '127.0.0.0/8');
  assert.equal(classifySpecialIp('192.168.10.5')?.cidr, '192.168.0.0/16');
  assert.equal(classifySpecialIp('10.20.30.40')?.cidr, '10.0.0.0/8');
  assert.equal(classifySpecialIp('172.20.0.1')?.cidr, '172.16.0.0/12');
  assert.equal(classifySpecialIp('100.64.1.2')?.cidr, '100.64.0.0/10');
  assert.equal(classifySpecialIp('::1')?.cidr, '::1/128');
  assert.equal(classifySpecialIp('fe80::abc')?.cidr, 'fe80::/10');
  assert.equal(classifySpecialIp('fd12:3456::1')?.cidr, 'fc00::/7');
  assert.equal(classifySpecialIp('8.8.8.8'), null);
  assert.equal(classifySpecialIp('2606:4700:4700::1111'), null);
});

test('IPv4 与 IPv6 反向解析 PTR 域名生成', () => {
  assert.equal(ipToReversePtr('8.8.4.4'), '4.4.8.8.in-addr.arpa');
  assert.equal(
    ipToReversePtr('2001:4860:4860::8888'),
    '8.8.8.8.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.6.8.4.0.6.8.4.1.0.0.2.ip6.arpa'
  );
});

test('域名清洗、IDN Punycode 转换与主域名提取', () => {
  const sub = parseDomainInput('https://Tools.HeXiangUp.com:443/sites/network/#ip');
  assert.equal(sub.ascii, 'tools.hexiangup.com');
  assert.equal(sub.apex, 'hexiangup.com');
  assert.equal(sub.tld, 'com');

  const uk = parseDomainInput('www.news.bbc.co.uk.');
  assert.equal(uk.ascii, 'www.news.bbc.co.uk');
  assert.equal(uk.apex, 'bbc.co.uk');

  const cn = parseDomainInput('www.tsinghua.edu.cn');
  assert.equal(cn.apex, 'tsinghua.edu.cn');

  const idn = parseDomainInput('中国.cn');
  assert.equal(idn.ascii, 'xn--fiqs8s.cn');
  assert.equal(idn.isIdn, true);
  assert.equal(idn.display, '中国.cn');

  assert.equal(extractApexDomain('a.b.custom.example', 'custom.example'), 'custom.example');
  assert.equal(parseDomainInput('8.8.8.8'), null);
  assert.equal(parseDomainInput('localhost'), null);
  assert.equal(parseDomainInput('-bad.example.com'), null);
});

test('多源 GeoIP 响应标准化与中文地名、国旗生成', () => {
  assert.equal(countryCodeToFlag('US'), '🇺🇸');
  assert.equal(countryCodeToFlag('CN'), '🇨🇳');

  const fromIpWho = normalizeGeoResponse('ipwho.is', {
    ip: '8.8.8.8',
    success: true,
    continent: '北美洲',
    continent_code: 'NA',
    country: '美国',
    country_code: 'US',
    region: '加利福尼亚州',
    region_code: 'CA',
    city: '山景城',
    latitude: 37.3860517,
    longitude: -122.0838511,
    postal: '94039',
    connection: { asn: 15169, org: 'Google LLC', isp: 'Google LLC', domain: 'google.com' },
    timezone: { id: 'America/Los_Angeles', utc: '-08:00', offset: -28800 }
  });
  assert.equal(fromIpWho.locationText, '美国 · 加利福尼亚州 · 山景城');
  assert.equal(fromIpWho.asn, 'AS15169');
  assert.equal(fromIpWho.flag, '🇺🇸');
  assert.match(openStreetMapUrl(fromIpWho.latitude, fromIpWho.longitude), /^https:\/\/www\.openstreetmap\.org\/\?mlat=37\.3861&mlon=-122\.0839/);

  const fromFreeIp = normalizeGeoResponse('freeipapi', {
    ipVersion: 4,
    ipAddress: '1.1.1.1',
    latitude: -33.8688,
    longitude: 151.209,
    countryName: 'Australia',
    countryCode: 'AU',
    cityName: 'Sydney',
    regionName: 'New South Wales',
    continentCode: 'OC',
    asn: '13335',
    asnOrganization: 'Cloudflare, Inc.',
    isProxy: false
  });
  assert.equal(fromFreeIp.ip, '1.1.1.1');
  assert.equal(fromFreeIp.asn, 'AS13335');
  assert.equal(fromFreeIp.isProxy, false);
  assert.equal(fromFreeIp.continent, '大洋洲');

  const fromFreeIpAmericas = normalizeGeoResponse('freeipapi', {
    ipVersion: 4,
    ipAddress: '8.8.8.8',
    countryName: 'United States',
    countryCode: 'US',
    continent: 'Americas',
    continentCode: 'AM'
  });
  assert.equal(fromFreeIpAmericas.continent, '美洲');

  const fromIpSb = normalizeGeoResponse('ip.sb', {
    ip: '121.8.215.106',
    country: 'China',
    country_code: 'CN',
    region: 'Guangdong',
    city: 'Guangzhou',
    asn: 4134,
    asn_organization: 'Chinanet',
    isp: 'China Telecom',
    timezone: 'Asia/Shanghai',
    offset: 28800,
    latitude: 23.1181,
    longitude: 113.2539
  });
  assert.equal(fromIpSb.asn, 'AS4134');
  assert.equal(fromIpSb.utcOffset, 'UTC+08:00');
  assert.equal(fromIpSb.isp, 'China Telecom');

  const fromGeoJs = normalizeGeoResponse('geojs', {
    ip: '8.8.8.8',
    country: 'United States',
    country_code: 'US',
    continent_code: 'NA',
    latitude: '37.751',
    longitude: '-97.822',
    asn: 15169,
    organization_name: 'Google LLC'
  });
  assert.equal(fromGeoJs.asn, 'AS15169');
  assert.equal(fromGeoJs.latitude, 37.751);
  assert.equal(normalizeGeoResponse('ipwho.is', { success: false, message: 'Rate limit' }), null);
});

test('DoH JSON 响应解析与记录规范化', () => {
  const parsed = parseDohResponse({
    Status: 0,
    Answer: [
      { name: 'tools.hexiangup.com.', type: 5, TTL: 300, data: 'shawnhe1024.github.io.' },
      { name: 'shawnhe1024.github.io.', type: 1, TTL: 3600, data: '185.199.108.153' },
      { name: 'shawnhe1024.github.io.', type: 1, TTL: 3600, data: '185.199.108.153' },
      { name: 'hexiangup.com.', type: 15, TTL: 600, data: '10 mx.example.com.' },
      { name: 'hexiangup.com.', type: 16, TTL: 600, data: '"v=spf1 " "include:example.com ~all"' }
    ],
    Authority: [
      { name: 'hexiangup.com.', type: 6, TTL: 600, data: 'ns1.example.com. hostmaster.example.com. 1 2 3 4 5' }
    ]
  });
  assert.equal(parsed.records.length, 4);
  assert.equal(parsed.records[0].value, 'shawnhe1024.github.io');
  assert.equal(parsed.records[2].value, '10 mx.example.com');
  assert.equal(parsed.records[3].value, 'v=spf1 include:example.com ~all');
  assert.equal(parsed.soaZone, 'hexiangup.com');
});

test('RDAP 域名、IP 网段与 Domainee WHOIS 解析及合并', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const rdap = parseDomainRdap({
    ldhName: 'EXAMPLE.COM',
    handle: '2336799_DOMAIN_COM-VRSN',
    status: ['client delete prohibited', 'client transfer prohibited'],
    events: [
      { eventAction: 'registration', eventDate: '1995-08-14T04:00:00Z' },
      { eventAction: 'expiration', eventDate: '2027-01-05T04:00:00Z' },
      { eventAction: 'last changed', eventDate: '2026-08-14T07:01:34Z' }
    ],
    entities: [
      {
        roles: ['registrar'],
        publicIds: [{ type: 'IANA Registrar ID', identifier: '376' }],
        vcardArray: ['vcard', [['fn', {}, 'text', 'RESERVED-Internet Assigned Numbers Authority']]],
        entities: [
          {
            roles: ['abuse'],
            vcardArray: ['vcard', [['email', {}, 'text', 'abuse@example.org'], ['tel', {}, 'uri', 'tel:+1.5551234']]]
          }
        ]
      }
    ],
    nameservers: [{ ldhName: 'B.IANA-SERVERS.NET' }, { ldhName: 'A.IANA-SERVERS.NET' }],
    secureDNS: { delegationSigned: true },
    links: [{ rel: 'related', type: 'application/rdap+json', href: 'https://rdap.registrar.example/domain/example.com' }]
  }, 'rdap.verisign.com', now);

  assert.equal(rdap.domain, 'example.com');
  assert.equal(rdap.registrar.ianaId, '376');
  assert.equal(rdap.abuse.email, 'abuse@example.org');
  assert.equal(rdap.abuse.phone, '+1.5551234');
  assert.equal(rdap.dnssec, true);
  assert.deepEqual(rdap.nameservers, ['a.iana-servers.net', 'b.iana-servers.net']);
  assert.equal(rdap.expiryInfo.state, 'soon');
  assert.equal(rdap.statuses[0].label, '禁止删除（注册商锁）');
  assert.equal(describeEppStatus('clientTransferProhibited').label, '禁止转移（注册商锁）');
  assert.match(describeDomainAge('2020-01-01T00:00:00Z', now), /6 年/);
  assert.equal(describeExpiry('2026-12-01T00:00:00Z', now).state, 'expired');

  const merged = mergeDomainRdap(rdap, parseDomainRdap({
    ldhName: 'example.com',
    entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['org', {}, 'text', 'Example Org']]] }]
  }, 'rdap.registrar.example', now), now);
  assert.equal(merged.registrant.org, 'Example Org');
  assert.equal(merged.registrant.redacted, false);

  const fallback = parseDomaineeWhois({
    ok: true,
    data: {
      domain: 'domainee.dev',
      registrar: 'Namecheap, Inc.',
      status: ['clientTransferProhibited'],
      created: '2025-09-12T08:21:33.000Z',
      expires: '2027-09-12T08:21:33.000Z',
      nameServers: ['ns1.example.com']
    }
  }, now);
  assert.equal(fallback.registrar.name, 'Namecheap, Inc.');
  assert.equal(fallback.expiryInfo.state, 'ok');

  const ipRdap = parseIpRdap({
    name: 'GOOGLE',
    handle: 'NET-8-8-8-0-2',
    startAddress: '8.8.8.0',
    endAddress: '8.8.8.255',
    cidr0_cidrs: [{ v4prefix: '8.8.8.0', length: 24 }],
    country: 'US',
    entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', 'Google LLC']]] }]
  });
  assert.deepEqual(ipRdap.cidrs, ['8.8.8.0/24']);
  assert.equal(ipRdap.range, '8.8.8.0 - 8.8.8.255');
  assert.equal(ipRdap.org, 'Google LLC');

  const bootstrap = {
    services: [
      [['com', 'net'], ['https://rdap.verisign.com/com/v1/']],
      [['dev'], ['https://pubapi.registry.google/rdap/']]
    ]
  };
  assert.equal(findBootstrapRdapUrl(bootstrap, 'com'), 'https://rdap.verisign.com/com/v1/');
  assert.equal(findBootstrapRdapUrl(bootstrap, 'cn'), '');
});
