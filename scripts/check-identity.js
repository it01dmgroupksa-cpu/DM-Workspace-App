#!/usr/bin/env node
/*
 * Staff identity check for this public repo, next to check-secrets.js. No dependencies.
 *
 *   node scripts/check-identity.js              scan every tracked file
 *   node scripts/check-identity.js --staged     scan what is about to be committed (pre-commit hook)
 *   node scripts/check-identity.js --range A B  scan lines added between commits A and B (CI)
 *   node scripts/check-identity.js --history    count what every commit on every branch ever added (a report;
 *                                               it never fails, and nothing in history is changed)
 *
 * It fails on what identifies staff or the company's own network:
 *   - email addresses (only reserved example domains and those in the allowlist may appear);
 *   - phone numbers: Saudi mobiles and landlines in any spelling, (05X) and (01X) included, the 920 and 800
 *     service numbers, and international numbers written with + or 00;
 *   - internal IP addresses (10.x, 172.16-31.x, 192.168.x, 100.64-127.x, 169.254.x, and the IPv6 unique local
 *     and link-local ranges, fc00 to fdff and fe80 to febf);
 *   - any other IPv4 address, such as the server's public one (name a server by its host name);
 *   - internal host names (.internal, .intranet, .corp, .lan, .local, .home.arpa; AWS ec2-/ip- names), in a
 *     URL or written as a value (after "host:", in quotes, before a port), but not a property in code.
 * Who may see a staff-only page is a flag the panel sends in Messenger's bootstrap (src/flags), not a list here.
 *
 * Values that are public on purpose go in scripts/identity-allowlist.txt. A single line can carry the
 * marker "identity-scan: allow". Findings print masked: CI logs of a public repo are public too.
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ALLOW_MARKER = 'identity-scan: allow';
const ALLOWLIST_FILE = path.join(__dirname, 'identity-allowlist.txt');
const MAX_FILE_BYTES = 2 * 1024 * 1024;
// The allowlist names intentional values, so it is not scanned itself.
const SKIP_FILES = /(^|\/)scripts\/identity-allowlist\.txt$/;

// Domains reserved for documentation and tests (RFC 2606 / 6761): never a real mailbox.
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/i;
// "icon@2x.png" and the like are file names, not addresses.
const FILE_SUFFIX = /\.(png|jpe?g|gif|webp|svg|pdf|json|js|jsx|ts|tsx|mjs|cjs|ttf|otf|wav|mp3|mp4|css|map|lottie|xml|html?)$/i;

const EMAIL = /(?<![\w.%+-])[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;
// Where a phone number may start: not inside a word, a longer number or a code (INV-0551234567, SO/0551234567,
// #0551234567), but after a space, a quote, "=" or "tel:", so PHONE=0551234567, ?phone=0551234567 and
// tel:0551234567 count, and after "wa.me/" (WhatsApp links).
const PHONE_START = String.raw`(?<![\w+.#])(?:(?<=wa\.me/)|(?<![\w/][/-]))`;
// No digit right after it, also not after a dash (0551234567-12 is a code).
const PHONE_END = String.raw`(?![\w-]?\d)`;
const phoneRule = body => new RegExp(`${PHONE_START}${body}${PHONE_END}`, 'g');
// +966 55 123 4567, +44 20 7946 0958, 00971501234567: 8 to 15 digits after the + or 00.
const INTERNATIONAL = phoneRule(String.raw`(?:\+|00(?=[1-9]))\d(?:[ ().-]{0,2}\d){7,14}`);
// 0551234567, 055 123 4567, (055) 123 4567, 966551234567: Saudi mobiles.
const SAUDI_MOBILE = phoneRule(String.raw`(?:(?:966|0)[ -]?5\d|\(0?5\d\))(?:[ -]?\d){7}`);
// 011 234 5678, (011) 234 5678, 966 11 234 5678: Saudi landlines (area codes 011 to 014, 016 and 017).
const SAUDI_LANDLINE = phoneRule(String.raw`(?:(?:966|0)[ -]?1[1-467]|\(0?1[1-467]\))(?:[ -]?\d){7}`);
// 920000890, 9200 00890: unified numbers; 800 124 4444: toll-free numbers.
const SAUDI_SERVICE = phoneRule(String.raw`(?:920(?:[ -]?\d){6}|800(?:[ -]?\d){7})`);
// Not a phone number: the digits written out in order (a character set, a test string).
const DIGIT_RUN = /^0?123456789$/;
const IPV4 = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\.?\d)(?![\w])/g;
// What makes four numbers a version, not an address, when it comes right before them: a version range
// (">= 6.1.7.5", "<= 2.0.0.1", "~> 1.2.3.4", "^1.2.3.4", "~1.2.3.4", or "< 7.1.0.0" with a space), the word
// version ("version: '1.2.3.4'", "appVersion = 1.2.3.4", "APP_VERSION=1.2.3.4") or a "v" right before them
// ("v1.2.3.4"). A bare "=" or "==" is not: SERVER_IP=…, const UCM_IP = '…' and ip == '…' are addresses.
const VERSION_BEFORE =
  /(?:(?:[<>]=|~>|[~^])\s*['"]?|(?:^|['"\s])[<>]\s+['"]?|version['"]?\s*[:=]?\s*['"]?|(?:^|[^a-z])v)$/i;
// IPv6 unique local (fc00 to fdff) and link-local (fe80 to febf) addresses, written in full (8 groups) or with
// "::", with or without a zone (%wlan0).
const IPV6_INTERNAL =
  /(?<![\w:.])(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f])(?:(?::[0-9a-f]{1,4}){7}|(?::[0-9a-f]{1,4}){0,5}::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?)(?:%[\w.-]+)?(?![\w:])/gi;
// The top-level names of private networks.
const INTERNAL_TLD = '(?:local|internal|intranet|corp|lan|home\\.arpa)';
const HOST_RULES = [
  { rule: 'server host name', re: /\bec2-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b/gi },
  { rule: 'internal host name', re: /\bip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b/gi },
  { rule: 'internal host name', re: /\b[\w-]+(?:\.[\w-]+)*\.compute(?:-\d)?\.internal\b/gi },
  // In a URL or after a user name.
  { rule: 'internal host name', re: new RegExp(`(?<=//|@)(?:[a-z0-9-]+\\.)+${INTERNAL_TLD}(?![\\w.-])`, 'gi') },
  // Written as a value (after "host:" or "HOST=", in quotes, with a port): only at the end of the line or before
  // a quote, a port or a path, so a property in code (iface.internal, storage.local) is left alone.
  {
    rule: 'internal host name',
    re: new RegExp(`(?<![\\w.$-])(?:[a-z0-9-]+\\.)+${INTERNAL_TLD}(?=\\s*$|['"\`]|:\\d|/)`, 'gi'),
  },
];

// Arabic-Indic and Persian digits count as digits: ٠٥٥١٢٣٤٥٦٧ is a phone number too.
const asciiDigits = text =>
  text.replace(/[٠-٩۰-۹]/g, d => String((d.charCodeAt(0) - 0x660) % 0x90 % 10));

// A phone number by its digits alone, without the country code or the leading 0: every spelling of the
// same number compares equal.
function phoneKey(value) {
  let d = asciiDigits(String(value)).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('966')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return d;
}

/* ---------- the allowlist ---------- */
// One value per line; "#" starts a comment; compared without case.
//   name@domain  one address        @domain  every address at that domain (and its subdomains)
//   a phone number, in any spelling (compared by its digits)        an IP address or host name
function parseAllowlist(text) {
  const out = { emails: new Set(), domains: [], phones: new Set(), values: new Set() };
  for (const raw of String(text || '').split('\n')) {
    const entry = raw.replace(/#.*/, '').trim().toLowerCase();
    if (!entry) continue;
    if (entry.startsWith('@')) out.domains.push(entry.slice(1));
    else if (entry.includes('@')) out.emails.add(entry);
    else if (/^[+\d][\d ().-]{6,}$/.test(asciiDigits(entry)) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(entry))
      out.phones.add(phoneKey(entry));
    else out.values.add(entry);
  }
  return out;
}
let allowlist = null;
function loadAllowlist() {
  if (!allowlist) {
    let text = '';
    try {
      text = fs.readFileSync(ALLOWLIST_FILE, 'utf8');
    } catch {}
    allowlist = parseAllowlist(text);
  }
  return allowlist;
}

function emailAllowed(address, list) {
  const a = address.toLowerCase();
  const domain = a.slice(a.lastIndexOf('@') + 1);
  if (RESERVED_DOMAIN.test(domain) || list.emails.has(a)) return true;
  return list.domains.some(d => domain === d || domain.endsWith(`.${d}`));
}

function ipRule(octets) {
  const [a, b, c] = octets;
  if (octets.some(o => o > 255)) return null;
  if (a === 0 || a === 127 || a >= 224 || (a === 255 && b === 255)) return null; // any, loopback, multicast, masks
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113))
    return null; // documentation ranges (RFC 5737)
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254))
    return 'internal IP address';
  return 'IP address';
}

/* ---------- masking ---------- */
function mask(rule, value) {
  const v = String(value);
  if (rule === 'email address') {
    const at = v.lastIndexOf('@');
    return `${v.slice(0, 1)}***${v.slice(at)}`;
  }
  if (rule === 'phone number') {
    const d = asciiDigits(v).replace(/[^\d+]/g, '');
    return `${d.slice(0, 4)}…${d.slice(-2)}`;
  }
  if (rule.endsWith('IP address')) return v.includes(':') ? `${v.split(':')[0]}::x` : `${v.split('.')[0]}.x.x.x`;
  return v.replace(/(?<=[-.])\d+/g, 'x');
}

/* ---------- one line ---------- */
function scanLine(filePath, line, list = loadAllowlist()) {
  if (line.includes(ALLOW_MARKER)) return [];
  if (SKIP_FILES.test(String(filePath).replace(/\\/g, '/'))) return [];
  const text = asciiDigits(line);
  const found = [];
  const seen = new Set();
  const add = (rule, value, at) => {
    const key = `${rule}\n${at}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ rule, value, preview: mask(rule, value) });
  };

  for (const m of text.matchAll(EMAIL)) {
    if (FILE_SUFFIX.test(m[1])) continue;
    if (!emailAllowed(m[0], list)) add('email address', m[0], m.index);
  }

  // Integrity hashes (base64) can hold + and long digit runs: no phone numbers there.
  if (!/\b(sha\d+-|integrity)/.test(text)) {
    const phones = [];
    for (const re of [INTERNATIONAL, SAUDI_MOBILE, SAUDI_LANDLINE, SAUDI_SERVICE])
      for (const m of text.matchAll(re)) {
        const end = m.index + m[0].length;
        if (phones.some(p => m.index < p.end && end > p.start)) continue; // the same number, matched twice
        if (DIGIT_RUN.test(m[0].replace(/\D/g, ''))) continue;
        phones.push({ start: m.index, end });
        if (!list.phones.has(phoneKey(m[0]))) add('phone number', m[0].trim(), m.index);
      }
  }

  for (const m of text.matchAll(IPV4)) {
    if (VERSION_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index))) continue;
    const rule = ipRule(m.slice(1, 5).map(Number));
    if (rule && !list.values.has(m[0])) add(rule, m[0], m.index);
  }
  for (const m of text.matchAll(IPV6_INTERNAL))
    if (!list.values.has(m[0].toLowerCase())) add('internal IP address', m[0], m.index);

  for (const h of HOST_RULES)
    for (const m of text.matchAll(h.re)) if (!list.values.has(m[0].toLowerCase())) add(h.rule, m[0], m.index);

  return found.map(({ rule, preview, value }) => ({ rule, preview, value }));
}

/* ---------- git ---------- */
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
}

// Every added line of a unified diff (-U0), as { commit, file, line, text }. "\x01<sha>" lines (git log's
// --format below) start a new commit.
function addedLines(diffText) {
  const out = [];
  let commit = null;
  let file = null;
  let lineNo = 0;
  for (const raw of diffText.split('\n')) {
    if (raw.startsWith('\x01')) {
      commit = raw.slice(1).trim();
      file = null;
      continue;
    }
    if (raw.startsWith('+++ ')) {
      file = raw === '+++ /dev/null' ? null : raw.slice(4).replace(/^b\//, '');
      continue;
    }
    const hunk = raw.match(/^@@+ -\d+(?:,\d+)? (?:-\d+(?:,\d+)? )*\+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (file && raw.startsWith('+') && !raw.startsWith('+++')) {
      out.push({ commit, file, line: lineNo, text: raw.slice(1) });
      lineNo += 1;
    }
  }
  return out;
}

function scanDiff(diffArgs) {
  const findings = [];
  for (const a of addedLines(git(diffArgs)))
    for (const f of scanLine(a.file, a.text)) findings.push({ file: a.file, line: a.line, ...f });
  return findings;
}

function scanTracked() {
  const findings = [];
  for (const file of git(['ls-files', '-z']).split('\0').filter(Boolean)) {
    let buf;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      buf = fs.readFileSync(file);
    } catch {
      continue; // deleted in the working tree, or a submodule
    }
    if (buf.includes(0)) continue; // binary
    buf
      .toString('utf8')
      .split('\n')
      .forEach((text, i) => {
        for (const f of scanLine(file, text)) findings.push({ file, line: i + 1, ...f });
      });
  }
  return findings;
}

// What every commit on every branch added, counted: how much of it is already public.
function historyReport() {
  const lines = addedLines(git(['log', '--all', '-p', '-U0', '--no-color', '--no-ext-diff', '--format=%x01%H']));
  const byRule = new Map();
  for (const a of lines)
    for (const f of scanLine(a.file, a.text)) {
      const r = byRule.get(f.rule) || { lines: 0, values: new Set(), commits: new Set(), files: new Set() };
      r.lines += 1;
      r.values.add(f.rule === 'phone number' ? phoneKey(f.value) : f.value.toLowerCase());
      r.commits.add(a.commit);
      r.files.add(a.file);
      byRule.set(f.rule, r);
    }
  if (!byRule.size) {
    console.log('Identity check (history): nothing found in any commit.');
    return 0;
  }
  console.log('Identity check (history): lines added by past commits, on every branch. Report only.');
  for (const [rule, r] of byRule)
    console.log(`  ${rule}: ${r.lines} line(s), ${r.values.size} distinct value(s), ${r.commits.size} commit(s), ${r.files.size} file(s)`);
  return 0;
}

function main(argv) {
  let findings;
  if (argv[0] === '--history') return historyReport();
  if (argv[0] === '--staged') findings = scanDiff(['diff', '--cached', '-U0', '--no-color', '--no-ext-diff']);
  else if (argv[0] === '--range') {
    const [from, to] = [argv[1], argv[2] || 'HEAD'];
    if (!from) throw new Error('--range needs a start commit');
    findings = scanDiff(['diff', '-U0', '--no-color', '--no-ext-diff', from, to]);
  } else findings = scanTracked();

  if (findings.length === 0) {
    console.log('Identity check: nothing found.');
    return 0;
  }
  console.error(`Identity check: ${findings.length} problem(s). Nothing was committed or pushed by this check.\n`);
  for (const f of findings) console.error(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.rule}  ${f.preview}`);
  console.error(
    '\nThis repo is PUBLIC: no staff email addresses, phone numbers, internal IPs or host names.' +
      '\nWho sees a staff-only page is a feature flag the panel sends (src/flags); tests use made-up values (@dm.sa, example.com).' +
      `\nA value that is public on purpose goes in scripts/identity-allowlist.txt, or add "${ALLOW_MARKER}" to its line.`,
  );
  return 1;
}

module.exports = { scanLine, parseAllowlist, phoneKey, mask, addedLines, ipRule };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`Identity check failed to run: ${err.message}`);
    process.exitCode = 2;
  }
}
