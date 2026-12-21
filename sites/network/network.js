// Main controller for Network Tools: tab routing, IP lookup UI, Domain lookup UI, and cross-tool handoff.
import { openInHttp } from './http.js';
import {
  fetchDomainDns,
  fetchDomainWhois,
  fetchIpGeo,
  fetchIpPtr,
  fetchIpRdap
} from './lookup-api.js';
import {
  classifySpecialIp,
  countryCodeToFlag,
  countryNameZh,
  extractApexDomain,
  formatIsoDate,
  formatLocalTime,
  openStreetMapUrl,
  parseDomainInput,
  parseIpInput
} from './lookup-utils.js';

const $ = id => document.getElementById(id);

const TOOLS = {
  http: { panel: $('httpPanel'), title: 'HTTP 调试 · 网络工具' },
  ip: { panel: $('ipPanel'), title: 'IP 查询 · 网络工具' },
  domain: { panel: $('domainPanel'), title: '域名查询 · 网络工具' }
};

function parseHash() {
  const raw = location.hash.replace(/^#/, '');
  if (!raw) return { tool: 'http', query: '' };
  const [name, qs = ''] = raw.split('?');
  const tool = Object.hasOwn(TOOLS, name) ? name : 'http';
  const params = new URLSearchParams(qs);
  return { tool, query: (params.get('q') || '').trim() };
}

function setHash(tool, query = '') {
  const next = '#' + tool + (query ? '?q=' + encodeURIComponent(query) : '');
  if (location.hash !== next) history.replaceState(null, '', next);
}

function showTool(tool) {
  const isHttp = tool === 'http';
  for (const [key, item] of Object.entries(TOOLS)) {
    item.panel.hidden = key !== tool;
  }
  $('saved').hidden = !isHttp;
  $('httpControls').hidden = !isHttp;
  $('lookupNote').hidden = isHttp;

  for (const link of document.querySelectorAll('.tool-nav a')) {
    link.setAttribute('aria-current', link.dataset.tool === tool ? 'page' : 'false');
  }
  document.title = TOOLS[tool].title;
}

function navigateTo(tool, query = '', autoRun = false) {
  setHash(tool, query);
  showTool(tool);
  if (tool === 'ip' && query) {
    $('ipQuery').value = query;
    if (autoRun) runIpLookup(query);
  } else if (tool === 'domain' && query) {
    $('domainQuery').value = query;
    if (autoRun) runDomainLookup(query);
  }
}

async function copyText(text, button, statusEl = null) {
  if (!text) return;
  const original = button?.textContent;
  try {
    await navigator.clipboard.writeText(text);
    if (button) {
      button.textContent = '已复制';
      setTimeout(() => { if (button.textContent === '已复制') button.textContent = original; }, 1600);
    }
  } catch {
    if (statusEl) {
      statusEl.textContent = '浏览器未允许写入剪贴板，请手动复制。';
      statusEl.classList.add('error');
    } else if (button) {
      button.textContent = '请手动复制';
      setTimeout(() => { if (button.textContent === '请手动复制') button.textContent = original; }, 1800);
    }
  }
}

// Session-scoped recent queries (cleared when browser tab closes).
function loadRecent(key) {
  try {
    const list = JSON.parse(sessionStorage.getItem(key) || '[]');
    return Array.isArray(list) ? list.filter(v => typeof v === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}

function pushRecent(key, value) {
  const list = [value, ...loadRecent(key).filter(item => item !== value)].slice(0, 6);
  try { sessionStorage.setItem(key, JSON.stringify(list)); } catch { /* ignore */ }
  return list;
}

function renderRecent(listEl, wrapEl, items, onPick) {
  listEl.replaceChildren();
  wrapEl.hidden = !items.length;
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = item;
    btn.onclick = () => onPick(item);
    listEl.append(btn);
  }
}

function addKvRow(dl, label, content, { mono = false, muted = false } = {}) {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  if (mono) dd.classList.add('mono');
  if (muted) dd.classList.add('muted');
  if (typeof content === 'string') {
    dd.textContent = content;
  } else if (Array.isArray(content)) {
    dd.append(...content);
  } else if (content) {
    dd.append(content);
  }
  dl.append(dt, dd);
  return dd;
}

function makeTextSpan(text, className = '') {
  const span = document.createElement('span');
  if (className) span.className = className;
  span.textContent = text;
  return span;
}

function makeExternalLink(href, label) {
  if (!href || !/^https?:\/\//i.test(href)) return null;
  const a = document.createElement('a');
  a.className = 'inline-link';
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = label;
  return a;
}

function makeInlineAction(label, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'inline-btn';
  btn.textContent = label;
  btn.onclick = onClick;
  return btn;
}

// =====================================================================
// IP LOOKUP TOOL
// =====================================================================
let ipController = null;
let ipState = null;

function setIpBusy(busy) {
  $('ipSearch').hidden = busy;
  $('ipCancel').hidden = !busy;
  $('ipMyBtn').disabled = busy;
}

function setIpStatus(message, isError = false) {
  const el = $('ipStatus');
  el.textContent = message;
  el.classList.toggle('error', isError);
}

function setIpCrossAction(label = '', onClick = null) {
  const btn = $('ipCrossAction');
  btn.hidden = !label;
  btn.textContent = label;
  btn.onclick = onClick;
}

function buildIpSummaryText(state) {
  if (!state) return '';
  const lines = ['IP: ' + state.ip + ' (IPv' + state.version + ')'];
  if (state.special) {
    lines.push('类型: ' + state.special.label + ' (' + state.special.cidr + ', ' + state.special.rfc + ')');
    lines.push('说明: ' + state.special.detail);
    return lines.join('\n');
  }
  if (state.geo) {
    const g = state.geo;
    lines.push('归属地址: ' + [g.flag, g.locationText].filter(Boolean).join(' '));
    if (g.postal) lines.push('邮政编码: ' + g.postal);
    if (g.latitude !== null && g.longitude !== null) lines.push('经纬度: ' + g.latitude.toFixed(4) + ', ' + g.longitude.toFixed(4));
    if (g.timezone) lines.push('时区: ' + g.timezone + (g.utcOffset ? ' (' + g.utcOffset + ')' : ''));
    if (g.asn) lines.push('ASN: ' + g.asn);
    if (g.isp) lines.push('运营商: ' + g.isp);
    if (g.org && g.org !== g.isp) lines.push('所属组织: ' + g.org);
    if (g.domain) lines.push('关联域名: ' + g.domain);
  }
  if (state.ptrs?.length) lines.push('反向解析 (PTR): ' + state.ptrs.join(', '));
  if (state.rdap?.cidrs?.length) lines.push('分配网段: ' + state.rdap.cidrs.join(', '));
  if (state.rdap?.range) lines.push('地址范围: ' + state.rdap.range);
  return lines.join('\n');
}

function renderIpResult() {
  if (!ipState) return;
  $('ipEmpty').hidden = true;
  $('ipResult').hidden = false;

  const { ip, version, special, geo, ptrs, ptrLoading, rdap, rdapLoading } = ipState;
  $('ipHeroValue').textContent = ip;

  const vBadge = $('ipVersionBadge');
  vBadge.textContent = 'IPv' + version;
  vBadge.className = 'badge ' + (version === 6 ? 'badge-info' : '');

  const sBadge = $('ipScopeBadge');
  if (special) {
    sBadge.textContent = special.label;
    sBadge.className = 'badge badge-warn';
    $('ipHeroLocation').textContent = special.cidr + ' · ' + special.rfc;
    $('ipHeroOrg').textContent = '非公网路由地址，无需联网查询地理位置';
    $('ipSpecialBox').hidden = false;
    $('ipSpecialTitle').textContent = special.label + '（' + special.cidr + '）';
    $('ipSpecialDesc').textContent = special.detail;
    $('ipDetailGrid').hidden = true;
    $('ipRdapCard').hidden = true;
    $('ipRawDetails').hidden = true;
    return;
  }

  $('ipSpecialBox').hidden = true;
  $('ipDetailGrid').hidden = false;

  if (geo?.isProxy === true) {
    sBadge.textContent = '代理 / 托管节点';
    sBadge.className = 'badge badge-warn';
  } else {
    sBadge.textContent = '公网地址';
    sBadge.className = 'badge';
  }

  $('ipHeroLocation').textContent = geo ? [geo.flag, geo.locationText].filter(Boolean).join(' ') : '正在获取地理位置…';
  $('ipHeroOrg').textContent = geo
    ? [geo.asn, geo.isp || geo.org, geo.org && geo.isp && geo.org !== geo.isp ? geo.org : ''].filter(Boolean).join(' · ')
    : '';

  // Address details
  const geoList = $('ipGeoList');
  geoList.replaceChildren();
  $('ipGeoSource').textContent = geo ? '数据源：' + geo.provider : '';
  if (geo) {
    const countryLabel = [geo.flag, geo.country || '—', geo.countryCode ? '(' + geo.countryCode + ')' : ''].filter(Boolean).join(' ');
    addKvRow(geoList, '国家 / 地区', countryLabel);
    const regionLabel = [geo.region, geo.regionCode && geo.regionCode !== geo.region ? '(' + geo.regionCode + ')' : ''].filter(Boolean).join(' ') || '—';
    addKvRow(geoList, '省 / 州', regionLabel, { muted: regionLabel === '—' });
    addKvRow(geoList, '城市', geo.city || '—', { muted: !geo.city });
    addKvRow(geoList, '邮政编码', geo.postal || '—', { mono: Boolean(geo.postal), muted: !geo.postal });
    addKvRow(geoList, '所属大洲', geo.continent ? geo.continent + (geo.continentCode ? ' (' + geo.continentCode + ')' : '') : '—', { muted: !geo.continent });

    if (geo.latitude !== null && geo.longitude !== null) {
      const coordText = geo.latitude.toFixed(4) + ', ' + geo.longitude.toFixed(4);
      const mapLink = makeExternalLink(openStreetMapUrl(geo.latitude, geo.longitude), '在地图查看 ↗');
      addKvRow(geoList, '经纬度', [makeTextSpan(coordText, 'mono'), mapLink].filter(Boolean));
    } else {
      addKvRow(geoList, '经纬度', '—', { muted: true });
    }

    if (geo.timezone) {
      const localNow = formatLocalTime(geo.timezone);
      const tzText = geo.timezone + (geo.utcOffset ? ' (' + geo.utcOffset + ')' : '');
      const nodes = [makeTextSpan(tzText, 'mono')];
      if (localNow) nodes.push(makeTextSpan('当地 ' + localNow, 'muted'));
      addKvRow(geoList, '时区', nodes);
    } else {
      addKvRow(geoList, '时区', '—', { muted: true });
    }
  }

  // Network & ownership details
  const netList = $('ipNetList');
  netList.replaceChildren();
  $('ipPtrState').textContent = ptrLoading ? '正在查反向解析…' : (ptrs?.length ? '已解析 PTR' : '');
  addKvRow(netList, 'IP 版本', 'IPv' + version + '（公网可路由）');
  if (geo) {
    addKvRow(netList, 'ASN', geo.asn || '—', { mono: Boolean(geo.asn), muted: !geo.asn });
    addKvRow(netList, '运营商 (ISP)', geo.isp || '—', { muted: !geo.isp });
    addKvRow(netList, '所属组织', geo.org || '—', { muted: !geo.org });
    if (geo.domain) {
      const domainParsed = parseDomainInput(geo.domain);
      const items = [makeTextSpan(geo.domain, 'mono')];
      if (domainParsed) {
        items.push(makeInlineAction('查域名 →', () => navigateTo('domain', domainParsed.ascii, true)));
      }
      addKvRow(netList, '关联域名', items);
    } else {
      addKvRow(netList, '关联域名', '—', { muted: true });
    }
  }

  if (ptrLoading) {
    addKvRow(netList, '反向解析 (PTR)', '查询中…', { muted: true });
  } else if (ptrs?.length) {
    const nodes = [];
    for (const host of ptrs) {
      nodes.push(makeTextSpan(host, 'mono'));
      const parsedHost = parseDomainInput(host);
      if (parsedHost) {
        nodes.push(makeInlineAction('查域名 →', () => navigateTo('domain', parsedHost.ascii, true)));
      }
    }
    addKvRow(netList, '反向解析 (PTR)', nodes);
  } else {
    addKvRow(netList, '反向解析 (PTR)', '无 PTR 记录', { muted: true });
  }

  if (geo && geo.isProxy !== null) {
    addKvRow(netList, '节点属性', geo.isProxy ? '疑似代理 / VPN / 机房节点' : '常规节点');
  }

  // IP RDAP allocation card
  const rdapCard = $('ipRdapCard');
  const rdapList = $('ipRdapList');
  rdapList.replaceChildren();
  if (rdapLoading) {
    rdapCard.hidden = false;
    $('ipRdapState').textContent = '正在查询 rdap.org…';
    addKvRow(rdapList, '网段信息', '查询中…', { muted: true });
  } else if (rdap) {
    rdapCard.hidden = false;
    $('ipRdapState').textContent = rdap.handle || 'RDAP';
    addKvRow(rdapList, '分配网段 (CIDR)', rdap.cidrs.length ? rdap.cidrs.join(', ') : '—', { mono: Boolean(rdap.cidrs.length), muted: !rdap.cidrs.length });
    addKvRow(rdapList, '地址范围', rdap.range || '—', { mono: Boolean(rdap.range), muted: !rdap.range });
    addKvRow(rdapList, '网络名称', rdap.name || '—', { mono: Boolean(rdap.name), muted: !rdap.name });
    addKvRow(rdapList, '注册句柄', rdap.handle || '—', { mono: Boolean(rdap.handle), muted: !rdap.handle });
    if (rdap.countryCode) {
      addKvRow(rdapList, '登记国家 / 地区', [countryCodeToFlag(rdap.countryCode), rdap.country, '(' + rdap.countryCode + ')'].filter(Boolean).join(' '));
    }
    if (rdap.org) addKvRow(rdapList, '登记组织', rdap.org);
    if (rdap.address) addKvRow(rdapList, '登记地址', rdap.address);
    if (rdap.dates.created) addKvRow(rdapList, '分配日期', formatIsoDate(rdap.dates.created), { mono: true });
    if (rdap.dates.updated) addKvRow(rdapList, '最近更新', formatIsoDate(rdap.dates.updated), { mono: true });
    if (rdap.abuseEmail) addKvRow(rdapList, '滥用举报邮箱', rdap.abuseEmail, { mono: true });
  } else {
    rdapCard.hidden = true;
  }

  // Raw JSON output
  const rawPayload = {
    geo: geo?.raw ?? null,
    ptr: ptrs ?? [],
    rdap: rdap?.raw ?? null
  };
  $('ipRawDetails').hidden = !geo;
  $('ipRawOutput').textContent = JSON.stringify(rawPayload, null, 2);
}

async function runIpLookup(rawInput, { detectSelf = false } = {}) {
  if (ipController) ipController.abort();
  setIpCrossAction('');

  const input = String(rawInput ?? '').trim();
  let parsed = null;
  if (!detectSelf && input) {
    parsed = parseIpInput(input);
    if (!parsed) {
      const asDomain = parseDomainInput(input);
      if (asDomain) {
        setIpStatus('「' + asDomain.display + '」是域名，不是 IP 地址。', true);
        setIpCrossAction('前往域名查询「' + asDomain.display + '」→', () => navigateTo('domain', asDomain.display, true));
      } else {
        setIpStatus('请输入有效的 IPv4 或 IPv6 地址，或点击「查本机 IP」。', true);
      }
      return;
    }
  } else if (!detectSelf && !input) {
    detectSelf = true;
  }

  // Handle private/reserved IP locally without any external network call.
  if (parsed) {
    const special = classifySpecialIp(parsed);
    if (special) {
      $('ipQuery').value = parsed.ip;
      setHash('ip', parsed.ip);
      ipState = { ip: parsed.ip, version: parsed.version, special };
      renderIpResult();
      setIpStatus('已识别为特殊用途地址（本地判定，未发出外部请求）。');
      const recent = pushRecent('shawn-net-ip-recent', parsed.ip);
      renderRecent($('ipRecentList'), $('ipRecentWrap'), recent, pickIpSample);
      return;
    }
  }

  const controller = new AbortController();
  ipController = controller;
  setIpBusy(true);
  const start = performance.now();
  setIpStatus(detectSelf ? '正在检测本机公网 IP 与归属地址…' : '正在查询 ' + parsed.ip + ' 的归属地址、反向解析与网段信息…');

  try {
    const geo = await fetchIpGeo(detectSelf ? '' : parsed.ip, controller.signal);
    if (controller.signal.aborted) return;

    const targetIp = geo.ip;
    $('ipQuery').value = targetIp;
    setHash('ip', targetIp);
    const recent = pushRecent('shawn-net-ip-recent', targetIp);
    renderRecent($('ipRecentList'), $('ipRecentWrap'), recent, pickIpSample);

    ipState = {
      ip: targetIp,
      version: geo.version,
      special: null,
      geo,
      ptrs: [],
      ptrLoading: true,
      rdap: null,
      rdapLoading: true
    };
    renderIpResult();
    const geoMs = Math.round(performance.now() - start);
    setIpStatus('已获取归属地址（' + geo.provider + ' · ' + geoMs + ' ms），正在补充反向解析与 RDAP 网段…');

    const [ptrResult, rdapResult] = await Promise.allSettled([
      fetchIpPtr(targetIp, controller.signal),
      fetchIpRdap(targetIp, controller.signal)
    ]);
    if (controller.signal.aborted) return;

    ipState.ptrLoading = false;
    ipState.rdapLoading = false;
    ipState.ptrs = ptrResult.status === 'fulfilled' ? ptrResult.value : [];
    ipState.rdap = rdapResult.status === 'fulfilled' ? rdapResult.value : null;
    renderIpResult();

    const totalMs = Math.round(performance.now() - start);
    setIpStatus('查询完成 · 数据源 ' + geo.provider + ' · 耗时 ' + totalMs + ' ms');
  } catch (error) {
    if (controller.signal.aborted) {
      setIpStatus('已取消查询');
    } else {
      setIpStatus(error.message || 'IP 查询失败，请稍后重试。', true);
    }
  } finally {
    if (ipController === controller) {
      ipController = null;
      setIpBusy(false);
    }
  }
}

function pickIpSample(ip) {
  $('ipQuery').value = ip;
  runIpLookup(ip);
}

$('ipForm').onsubmit = event => {
  event.preventDefault();
  runIpLookup($('ipQuery').value);
};
$('ipCancel').onclick = () => ipController?.abort();
$('ipMyBtn').onclick = () => runIpLookup('', { detectSelf: true });
$('ipEmptyMyBtn').onclick = () => runIpLookup('', { detectSelf: true });
$('ipCopyAddr').onclick = () => copyText(ipState?.ip || '', $('ipCopyAddr'), $('ipStatus'));
$('ipCopySummary').onclick = () => copyText(buildIpSummaryText(ipState), $('ipCopySummary'), $('ipStatus'));
$('ipCopyRaw').onclick = event => {
  event.preventDefault();
  event.stopPropagation();
  copyText($('ipRawOutput').textContent, $('ipCopyRaw'), $('ipStatus'));
};
for (const btn of document.querySelectorAll('[data-ip-sample]')) {
  btn.onclick = () => pickIpSample(btn.dataset.ipSample);
}

// =====================================================================
// DOMAIN LOOKUP TOOL
// =====================================================================
let domainController = null;
let domainState = null;

function setDomainBusy(busy) {
  $('domainSearch').hidden = busy;
  $('domainCancel').hidden = !busy;
}

function setDomainStatus(message, isError = false) {
  const el = $('domainStatus');
  el.textContent = message;
  el.classList.toggle('error', isError);
}

function setDomainCrossAction(label = '', onClick = null) {
  const btn = $('domainCrossAction');
  btn.hidden = !label;
  btn.textContent = label;
  btn.onclick = onClick;
}

function buildDomainSummaryText(state) {
  if (!state) return '';
  const lines = ['域名: ' + state.display + (state.isIdn ? ' (' + state.ascii + ')' : '')];
  if (state.apex !== state.ascii) lines.push('主域名 (WHOIS): ' + state.apex);
  const w = state.whois;
  if (w && !w.notFound && !w.unsupported) {
    if (w.registrar?.name) lines.push('注册商: ' + w.registrar.name + (w.registrar.ianaId ? ' (IANA ' + w.registrar.ianaId + ')' : ''));
    if (w.dates?.created) lines.push('注册时间: ' + formatIsoDate(w.dates.created) + (w.ageText ? ' (' + w.ageText + ')' : ''));
    if (w.dates?.expires) lines.push('到期时间: ' + formatIsoDate(w.dates.expires) + (w.expiryInfo ? ' (' + w.expiryInfo.text + ')' : ''));
    if (w.nameservers?.length) lines.push('NS 服务器: ' + w.nameservers.join(', '));
  }
  if (state.ips?.length) {
    lines.push('解析 IP 与地址:');
    for (const item of state.ips) {
      const loc = item.geo ? [item.geo.flag, item.geo.locationText].filter(Boolean).join(' ') : (item.special?.label || '未获取地址');
      const org = item.geo ? [item.geo.asn, item.geo.isp || item.geo.org].filter(Boolean).join(' ') : '';
      lines.push('  - ' + item.ip + ' (IPv' + item.version + ') · ' + loc + (org ? ' · ' + org : ''));
    }
  }
  return lines.join('\n');
}

function renderDomainHero() {
  if (!domainState) return;
  $('domainEmpty').hidden = true;
  $('domainResult').hidden = false;

  $('domainHeroValue').textContent = domainState.display;
  const apexBadge = $('domainApexBadge');
  if (domainState.apex !== domainState.ascii) {
    apexBadge.hidden = false;
    apexBadge.textContent = 'WHOIS 主域名：' + domainState.apex;
  } else {
    apexBadge.hidden = true;
  }

  const badge = $('domainStatusBadge');
  const w = domainState.whois;
  if (domainState.whoisLoading) {
    badge.textContent = '查询中…';
    badge.className = 'badge badge-muted';
  } else if (w?.notFound) {
    badge.textContent = '未查到注册记录';
    badge.className = 'badge badge-warn';
  } else if (w?.unsupported) {
    badge.textContent = domainState.ips.length ? '已解析' : '无公开 RDAP';
    badge.className = 'badge badge-muted';
  } else if (w?.expiryInfo?.state === 'expired') {
    badge.textContent = '已过期';
    badge.className = 'badge badge-danger';
  } else if (w?.expiryInfo?.state === 'soon') {
    badge.textContent = '即将到期';
    badge.className = 'badge badge-warn';
  } else if (w) {
    badge.textContent = '已注册';
    badge.className = 'badge';
  } else {
    badge.textContent = '';
  }

  const metaParts = [];
  if (domainState.isIdn) metaParts.push('Punycode: ' + domainState.ascii);
  if (w && !w.notFound && !w.unsupported && w.registrar?.name) metaParts.push('注册商：' + w.registrar.name);
  if (w && !w.notFound && !w.unsupported && w.expiryInfo) metaParts.push(w.expiryInfo.text);
  if (!domainState.dnsLoading) {
    metaParts.push(domainState.ips.length ? '解析到 ' + domainState.ips.length + ' 个 IP' : '未解析到 A / AAAA 记录');
  }
  $('domainHeroMeta').textContent = metaParts.join(' · ');
}

function renderDomainWhois() {
  if (!domainState) return;
  const list = $('domainWhoisList');
  const notice = $('domainWhoisNotice');
  const noticeActions = $('domainWhoisNoticeActions');
  const eppWrap = $('domainEppWrap');
  const nsWrap = $('domainNsWrap');
  const rawDetails = $('domainRawDetails');

  list.replaceChildren();
  noticeActions.replaceChildren();
  eppWrap.hidden = true;
  nsWrap.hidden = true;
  rawDetails.hidden = true;

  if (domainState.whoisLoading) {
    notice.hidden = true;
    $('domainWhoisSource').textContent = '正在查询 RDAP / WHOIS…';
    addKvRow(list, '状态', '正在向注册局查询注册信息…', { muted: true });
    return;
  }

  const w = domainState.whois;
  if (!w || w.unsupported || w.notFound) {
    $('domainWhoisSource').textContent = w?.source || '';
    notice.hidden = false;
    notice.className = 'info-banner warn';
    if (w?.notFound) {
      $('domainWhoisNoticeTitle').textContent = '注册局未返回「' + domainState.apex + '」的注册记录';
      $('domainWhoisNoticeText').textContent = '该域名可能尚未注册、处于保留状态，或当前后缀的公开 RDAP 未收录此记录。下方仍展示实时 DNS 与 IP 归属结果。';
    } else {
      $('domainWhoisNoticeTitle').textContent = '暂未获取到「' + domainState.apex + '」的浏览器可直连 WHOIS / RDAP 数据';
      $('domainWhoisNoticeText').textContent = '部分国家后缀（如 .cn、.jp、.de 等）尚未开放支持浏览器跨域访问的公开 RDAP 接口。下方仍已解析 DNS 记录与 IP 归属地址，也可以在终端执行 whois 命令查询。';
    }
    const copyCmdBtn = makeInlineAction('复制 whois 命令', () => copyText('whois ' + domainState.apex, copyCmdBtn, $('domainStatus')));
    const icannLink = makeExternalLink('https://lookup.icann.org/en/lookup', '打开 ICANN Lookup ↗');
    noticeActions.append(copyCmdBtn);
    if (icannLink) noticeActions.append(icannLink);
    return;
  }

  notice.hidden = true;
  $('domainWhoisSource').textContent = w.protocol + ' · ' + w.source;

  addKvRow(list, '注册域名', w.domain || domainState.apex, { mono: true });
  if (w.handle) addKvRow(list, '域名 ID', w.handle, { mono: true });

  if (w.registrar.name) {
    const nodes = [makeTextSpan(w.registrar.name)];
    if (w.registrar.ianaId) nodes.push(makeTextSpan('IANA #' + w.registrar.ianaId, 'badge badge-muted'));
    const link = makeExternalLink(w.registrar.url, '官网 ↗');
    if (link) nodes.push(link);
    addKvRow(list, '注册商', nodes);
  } else {
    addKvRow(list, '注册商', '—', { muted: true });
  }

  if (w.dates.created) {
    const nodes = [makeTextSpan(formatIsoDate(w.dates.created), 'mono')];
    if (w.ageText) nodes.push(makeTextSpan(w.ageText, 'badge badge-muted'));
    addKvRow(list, '注册时间', nodes);
  } else {
    addKvRow(list, '注册时间', '—', { muted: true });
  }

  if (w.dates.expires) {
    const nodes = [makeTextSpan(formatIsoDate(w.dates.expires), 'mono')];
    if (w.expiryInfo) {
      const cls = w.expiryInfo.state === 'expired' ? 'badge badge-danger'
        : w.expiryInfo.state === 'soon' ? 'badge badge-warn'
        : 'badge';
      nodes.push(makeTextSpan(w.expiryInfo.text, cls));
    }
    addKvRow(list, '到期时间', nodes);
  } else {
    addKvRow(list, '到期时间', '—', { muted: true });
  }

  addKvRow(list, '最近更新', w.dates.updated ? formatIsoDate(w.dates.updated) : '—', { mono: Boolean(w.dates.updated), muted: !w.dates.updated });

  const dnssecLabel = w.dnssec === true ? '已启用签名' : w.dnssec === false ? '未启用' : '未知';
  addKvRow(list, 'DNSSEC', dnssecLabel, { muted: w.dnssec === null });

  const regParts = [w.registrant.name, w.registrant.org, w.registrant.country ? countryNameZh(w.registrant.country, w.registrant.country) : '', w.registrant.address].filter(Boolean);
  if (regParts.length) {
    addKvRow(list, '注册人 / 组织', regParts.join(' · '));
  } else if (w.registrant.redacted) {
    addKvRow(list, '注册人 / 组织', '已开启隐私保护 / 未公开', { muted: true });
  }

  if (w.abuse.email || w.abuse.phone) {
    addKvRow(list, '滥用举报联系', [w.abuse.email, w.abuse.phone].filter(Boolean).join(' · '), { mono: true });
  }

  if (w.statuses.length) {
    eppWrap.hidden = false;
    const eppList = $('domainEppList');
    eppList.replaceChildren();
    for (const st of w.statuses) {
      const item = document.createElement('span');
      item.className = 'tag-item';
      item.textContent = st.label;
      if (st.label !== st.code) {
        const code = document.createElement('code');
        code.textContent = st.code;
        item.append(code);
      }
      eppList.append(item);
    }
  }

  const nsServers = w.nameservers.length
    ? w.nameservers
    : (domainState.dns?.records || []).filter(r => r.type === 'NS').map(r => r.value);
  if (nsServers.length) {
    nsWrap.hidden = false;
    const nsList = $('domainNsList');
    nsList.replaceChildren();
    for (const ns of nsServers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ns-chip';
      btn.textContent = ns;
      btn.title = '点击复制域名服务器';
      btn.onclick = () => copyText(ns, btn, $('domainStatus'));
      nsList.append(btn);
    }
  }

  if (w.raw) {
    rawDetails.hidden = false;
    $('domainRawOutput').textContent = JSON.stringify(w.raw, null, 2);
  }
}

function renderDomainIps() {
  if (!domainState) return;
  const list = $('domainIpList');
  const cnameNote = $('domainCnameNote');
  const moreWrap = $('domainIpMoreWrap');
  list.replaceChildren();
  moreWrap.hidden = true;

  if (domainState.dnsLoading) {
    $('domainIpCount').textContent = '正在解析 DNS…';
    cnameNote.hidden = true;
    const p = document.createElement('p');
    p.className = 'empty-inline';
    p.textContent = '正在查询 A / AAAA 记录与 IP 归属地址…';
    list.append(p);
    return;
  }

  if (domainState.dnsError) {
    $('domainIpCount').textContent = '解析失败';
    cnameNote.hidden = true;
    const p = document.createElement('p');
    p.className = 'empty-inline error';
    p.textContent = domainState.dnsError;
    list.append(p);
    return;
  }

  const cnames = domainState.dns?.cname || [];
  if (cnames.length) {
    cnameNote.hidden = false;
    cnameNote.replaceChildren();
    cnameNote.append('别名解析（CNAME）：');
    const chain = cnames.map(c => c.name + ' → ' + c.value).join('；');
    const code = document.createElement('code');
    code.textContent = chain;
    cnameNote.append(code);
  } else {
    cnameNote.hidden = true;
  }

  const ips = domainState.ips;
  $('domainIpCount').textContent = ips.length ? '共 ' + ips.length + ' 个 IP' : '无 A / AAAA 记录';

  if (!ips.length) {
    const p = document.createElement('p');
    p.className = 'empty-inline';
    p.textContent = domainState.dns?.nxdomain
      ? '该主机名不存在 DNS 记录（NXDOMAIN）。'
      : '未解析到 IPv4 (A) 或 IPv6 (AAAA) 地址。';
    list.append(p);
    return;
  }

  for (const item of ips) {
    const row = document.createElement('div');
    row.className = 'ip-row-card';

    const colAddr = document.createElement('div');
    colAddr.className = 'ip-col-addr';
    const addrLine = document.createElement('div');
    addrLine.className = 'ip-addr-line';
    const vTag = document.createElement('span');
    vTag.className = 'badge ' + (item.version === 6 ? 'badge-info' : '');
    vTag.textContent = 'IPv' + item.version;
    const ipText = document.createElement('span');
    ipText.className = 'ip-addr-text';
    ipText.textContent = item.ip;
    addrLine.append(vTag, ipText);
    const ttlEl = document.createElement('small');
    ttlEl.textContent = item.ttl !== null ? 'TTL ' + item.ttl + ' s' : '—';
    colAddr.append(addrLine, ttlEl);

    const colLoc = document.createElement('div');
    colLoc.className = 'ip-col-loc';
    const locStrong = document.createElement('strong');
    const locSub = document.createElement('small');
    if (item.special) {
      locStrong.textContent = item.special.label + '（' + item.special.cidr + '）';
      locSub.textContent = item.special.rfc + ' · 非公网地址';
    } else if (item.geoLoading) {
      locStrong.textContent = '正在获取归属地址…';
      locSub.textContent = '';
    } else if (item.geo) {
      locStrong.textContent = [item.geo.flag, item.geo.locationText].filter(Boolean).join(' ');
      const subParts = [];
      if (item.geo.postal) subParts.push('邮编 ' + item.geo.postal);
      if (item.geo.timezone) subParts.push(item.geo.timezone);
      if (item.geo.latitude !== null && item.geo.longitude !== null) {
        subParts.push(item.geo.latitude.toFixed(3) + ', ' + item.geo.longitude.toFixed(3));
      }
      locSub.textContent = subParts.join(' · ');
      const mapLink = makeExternalLink(openStreetMapUrl(item.geo.latitude, item.geo.longitude), '地图 ↗');
      if (mapLink) {
        if (locSub.textContent) locSub.append(' · ');
        locSub.append(mapLink);
      }
    } else if (item.geoDeferred) {
      locStrong.textContent = '待查询地址信息';
      locSub.textContent = '点击下方按钮批量加载';
    } else {
      locStrong.textContent = '未能获取地址信息';
      locSub.textContent = item.geoError || '';
    }
    colLoc.append(locStrong, locSub);

    const colOrg = document.createElement('div');
    colOrg.className = 'ip-col-org';
    const orgLine = document.createElement('span');
    const asnLine = document.createElement('small');
    if (item.geo) {
      orgLine.textContent = item.geo.isp || item.geo.org || '—';
      asnLine.textContent = [item.geo.asn, item.geo.org && item.geo.isp && item.geo.org !== item.geo.isp ? item.geo.org : ''].filter(Boolean).join(' · ') || '数据源：' + item.geo.provider;
    } else if (item.special) {
      orgLine.textContent = '局域网 / 保留网段';
      asnLine.textContent = '';
    } else {
      orgLine.textContent = item.geoLoading ? '查询运营商…' : '—';
    }
    colOrg.append(orgLine, asnLine);

    const colActions = document.createElement('div');
    colActions.className = 'ip-col-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.onclick = () => copyText(item.ip, copyBtn, $('domainStatus'));
    const detailBtn = document.createElement('button');
    detailBtn.type = 'button';
    detailBtn.textContent = 'IP 详情 →';
    detailBtn.onclick = () => navigateTo('ip', item.ip, true);
    colActions.append(copyBtn, detailBtn);

    row.append(colAddr, colLoc, colOrg, colActions);
    list.append(row);
  }

  const remaining = ips.filter(item => item.geoDeferred).length;
  if (remaining > 0) {
    moreWrap.hidden = false;
    $('domainIpMoreBtn').textContent = '查询其余 ' + remaining + ' 个 IP 的地址信息';
  }
}

function renderDomainDns() {
  if (!domainState) return;
  const filtersEl = $('domainDnsFilters');
  const tbody = $('domainDnsBody');
  const emptyEl = $('domainDnsEmpty');
  const table = $('domainDnsTable');
  filtersEl.replaceChildren();
  tbody.replaceChildren();

  if (domainState.dnsLoading) {
    $('domainDnsSource').textContent = '查询中…';
    table.hidden = true;
    emptyEl.hidden = false;
    emptyEl.textContent = '正在获取全部 DNS 记录…';
    return;
  }

  if (domainState.dnsError) {
    $('domainDnsSource').textContent = '';
    table.hidden = true;
    emptyEl.hidden = false;
    emptyEl.textContent = domainState.dnsError;
    return;
  }

  const records = domainState.dns?.records || [];
  $('domainDnsSource').textContent = domainState.dns?.provider ? domainState.dns.provider + ' · 共 ' + records.length + ' 条' : '';

  if (!records.length) {
    table.hidden = true;
    emptyEl.hidden = false;
    emptyEl.textContent = '未查询到任何 DNS 记录。';
    return;
  }

  table.hidden = false;
  emptyEl.hidden = true;

  const counts = new Map();
  for (const r of records) counts.set(r.type, (counts.get(r.type) || 0) + 1);
  const typeOrder = ['A', 'AAAA', 'CNAME', 'NS', 'MX', 'TXT', 'SOA'];
  const types = [
    ...typeOrder.filter(t => counts.has(t)),
    ...[...counts.keys()].filter(t => !typeOrder.includes(t))
  ];
  if (domainState.dnsFilter !== 'ALL' && !counts.has(domainState.dnsFilter)) {
    domainState.dnsFilter = 'ALL';
  }

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'filter-btn';
  allBtn.textContent = '全部 (' + records.length + ')';
  allBtn.setAttribute('aria-pressed', domainState.dnsFilter === 'ALL');
  allBtn.onclick = () => { domainState.dnsFilter = 'ALL'; renderDomainDns(); };
  filtersEl.append(allBtn);

  for (const type of types) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-btn';
    btn.textContent = type + ' (' + counts.get(type) + ')';
    btn.setAttribute('aria-pressed', domainState.dnsFilter === type);
    btn.onclick = () => { domainState.dnsFilter = type; renderDomainDns(); };
    filtersEl.append(btn);
  }

  const filtered = domainState.dnsFilter === 'ALL'
    ? records
    : records.filter(r => r.type === domainState.dnsFilter);

  for (const rec of filtered) {
    const tr = document.createElement('tr');
    const tdType = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = 'badge ' + (rec.type === 'AAAA' ? 'badge-info' : rec.type === 'CNAME' ? 'badge-warn' : '');
    badge.textContent = rec.type;
    tdType.append(badge);

    const tdHost = document.createElement('td');
    tdHost.className = 'col-host';
    tdHost.textContent = rec.name;

    const tdTtl = document.createElement('td');
    tdTtl.className = 'col-ttl';
    tdTtl.textContent = rec.ttl !== null ? rec.ttl + ' s' : '—';

    const tdVal = document.createElement('td');
    tdVal.className = 'col-val';
    tdVal.textContent = rec.value;

    const tdAct = document.createElement('td');
    tdAct.className = 'col-act';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'plain';
    copyBtn.textContent = '复制';
    copyBtn.onclick = () => copyText(rec.value, copyBtn, $('domainStatus'));
    tdAct.append(copyBtn);

    tr.append(tdType, tdHost, tdTtl, tdVal, tdAct);
    tbody.append(tr);
  }
}

async function resolveDomainIpGeos(items, signal) {
  const queue = items.filter(item => !item.special && !item.geo);
  for (const item of queue) {
    item.geoDeferred = false;
    item.geoLoading = true;
  }
  renderDomainIps();

  // Fetch up to 3 GeoIP lookups concurrently to stay responsive and polite to free endpoints.
  let cursor = 0;
  async function worker() {
    while (cursor < queue.length) {
      if (signal?.aborted) return;
      const item = queue[cursor++];
      try {
        item.geo = await fetchIpGeo(item.ip, signal);
      } catch (error) {
        if (signal?.aborted) return;
        item.geoError = error.message || '查询失败';
      } finally {
        item.geoLoading = false;
        if (!signal?.aborted) renderDomainIps();
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}

async function runDomainLookup(rawInput) {
  if (domainController) domainController.abort();
  setDomainCrossAction('');

  const input = String(rawInput ?? '').trim();
  if (!input) {
    setDomainStatus('请输入要查询的域名或网址，例如 github.com。', true);
    return;
  }

  const asIp = parseIpInput(input);
  if (asIp) {
    setDomainStatus('「' + asIp.ip + '」是 IP 地址，不是域名。', true);
    setDomainCrossAction('前往 IP 查询「' + asIp.ip + '」→', () => navigateTo('ip', asIp.ip, true));
    return;
  }

  const parsed = parseDomainInput(input);
  if (!parsed) {
    setDomainStatus('域名格式不正确，请输入有效域名（例如 example.com 或 tools.hexiangup.com）。', true);
    return;
  }

  const controller = new AbortController();
  domainController = controller;
  setDomainBusy(true);
  const start = performance.now();

  $('domainQuery').value = parsed.display;
  setHash('domain', parsed.display);
  const recent = pushRecent('shawn-net-domain-recent', parsed.display);
  renderRecent($('domainRecentList'), $('domainRecentWrap'), recent, pickDomainSample);

  domainState = {
    ascii: parsed.ascii,
    display: parsed.display,
    isIdn: parsed.isIdn,
    apex: parsed.apex,
    tld: parsed.tld,
    whoisLoading: true,
    whois: null,
    dnsLoading: true,
    dnsError: '',
    dns: null,
    dnsFilter: 'ALL',
    ips: []
  };

  renderDomainHero();
  renderDomainWhois();
  renderDomainIps();
  renderDomainDns();
  setDomainStatus('正在并发查询 WHOIS 注册信息、DNS 解析与 IP 归属地址…');

  const whoisTask = fetchDomainWhois(parsed.apex, parsed.tld, controller.signal)
    .then(whois => {
      if (controller.signal.aborted) return;
      domainState.whois = whois;
      domainState.whoisLoading = false;
      renderDomainHero();
      renderDomainWhois();
    })
    .catch(error => {
      if (controller.signal.aborted) return;
      domainState.whois = { unsupported: true, domain: parsed.apex, tld: parsed.tld, error: error.message };
      domainState.whoisLoading = false;
      renderDomainHero();
      renderDomainWhois();
    });

  const dnsTask = fetchDomainDns(parsed.ascii, controller.signal)
    .then(async dns => {
      if (controller.signal.aborted) return;
      domainState.dns = dns;
      domainState.dnsLoading = false;

      const uniqueIps = new Map();
      for (const rec of [...dns.ipv4, ...dns.ipv6]) {
        if (!uniqueIps.has(rec.value)) {
          const parsedIp = parseIpInput(rec.value);
          if (!parsedIp) continue;
          uniqueIps.set(rec.value, {
            ip: parsedIp.ip,
            version: parsedIp.version,
            ttl: rec.ttl,
            special: classifySpecialIp(parsedIp),
            geo: null,
            geoLoading: false,
            geoDeferred: false,
            geoError: ''
          });
        }
      }
      domainState.ips = [...uniqueIps.values()];
      const autoLimit = 6;
      const autoBatch = [];
      let publicCount = 0;
      for (const item of domainState.ips) {
        if (item.special) continue;
        if (publicCount < autoLimit) {
          autoBatch.push(item);
          publicCount++;
        } else {
          item.geoDeferred = true;
        }
      }

      renderDomainHero();
      renderDomainWhois();
      renderDomainIps();
      renderDomainDns();

      // If SOA revealed a different apex than heuristic and WHOIS failed/404'd, retry WHOIS on SOA apex.
      const refinedApex = extractApexDomain(parsed.ascii, dns.soaZone);
      if (refinedApex !== domainState.apex) {
        await whoisTask;
        if (!controller.signal.aborted && (domainState.whois?.notFound || domainState.whois?.unsupported)) {
          domainState.apex = refinedApex;
          domainState.whoisLoading = true;
          renderDomainHero();
          renderDomainWhois();
          const retryWhois = await fetchDomainWhois(refinedApex, parsed.tld, controller.signal).catch(() => null);
          if (!controller.signal.aborted) {
            if (retryWhois) domainState.whois = retryWhois;
            domainState.whoisLoading = false;
            renderDomainHero();
            renderDomainWhois();
          }
        }
      }

      if (autoBatch.length && !controller.signal.aborted) {
        await resolveDomainIpGeos(autoBatch, controller.signal);
      }
    })
    .catch(error => {
      if (controller.signal.aborted) return;
      domainState.dnsLoading = false;
      domainState.dnsError = error.message || 'DNS 解析失败';
      renderDomainHero();
      renderDomainIps();
      renderDomainDns();
    });

  try {
    await Promise.all([whoisTask, dnsTask]);
    if (controller.signal.aborted) return;
    const ms = Math.round(performance.now() - start);
    const ipSummary = domainState.ips.length ? '解析到 ' + domainState.ips.length + ' 个 IP' : '未解析到 IP';
    const subNote = domainState.apex !== domainState.ascii ? ' · WHOIS 对应主域名 ' + domainState.apex : '';
    setDomainStatus('查询完成 · ' + ipSummary + subNote + ' · 耗时 ' + ms + ' ms');
  } catch {
    if (controller.signal.aborted) setDomainStatus('已取消查询');
  } finally {
    if (domainController === controller) {
      domainController = null;
      setDomainBusy(false);
    }
  }
}

function pickDomainSample(domain) {
  $('domainQuery').value = domain;
  runDomainLookup(domain);
}

$('domainForm').onsubmit = event => {
  event.preventDefault();
  runDomainLookup($('domainQuery').value);
};
$('domainCancel').onclick = () => domainController?.abort();
$('domainCopySummary').onclick = () => copyText(buildDomainSummaryText(domainState), $('domainCopySummary'), $('domainStatus'));
$('domainOpenHttp').onclick = async () => {
  if (!domainState) return;
  const targetUrl = 'https://' + domainState.ascii + '/';
  navigateTo('http');
  await openInHttp(targetUrl, domainState.display);
};
$('domainCopyRaw').onclick = event => {
  event.preventDefault();
  event.stopPropagation();
  copyText($('domainRawOutput').textContent, $('domainCopyRaw'), $('domainStatus'));
};
$('domainIpMoreBtn').onclick = () => {
  if (!domainState) return;
  const deferred = domainState.ips.filter(item => item.geoDeferred);
  if (!deferred.length) return;
  const controller = new AbortController();
  domainController = controller;
  resolveDomainIpGeos(deferred, controller.signal).finally(() => {
    if (domainController === controller) domainController = null;
  });
};
for (const btn of document.querySelectorAll('[data-domain-sample]')) {
  btn.onclick = () => pickDomainSample(btn.dataset.domainSample);
}

// =====================================================================
// INITIALIZATION & HASH ROUTING
// =====================================================================
renderRecent($('ipRecentList'), $('ipRecentWrap'), loadRecent('shawn-net-ip-recent'), pickIpSample);
renderRecent($('domainRecentList'), $('domainRecentWrap'), loadRecent('shawn-net-domain-recent'), pickDomainSample);

function syncFromHash() {
  const { tool, query } = parseHash();
  showTool(tool);
  if (tool === 'ip' && query) {
    $('ipQuery').value = query;
    if (!ipState || ipState.ip !== query) runIpLookup(query);
  } else if (tool === 'domain' && query) {
    $('domainQuery').value = query;
    if (!domainState || (domainState.display !== query && domainState.ascii !== query)) runDomainLookup(query);
  }
}

window.addEventListener('hashchange', syncFromHash);
syncFromHash();
