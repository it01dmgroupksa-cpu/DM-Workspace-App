#!/usr/bin/env node
/*
 * Secret check for this public repo. No dependencies.
 *
 *   node scripts/check-secrets.js            scan every tracked file
 *   node scripts/check-secrets.js --staged   scan what is about to be committed (pre-commit hook)
 *   node scripts/check-secrets.js --range A B   scan lines added between commits A and B (CI)
 *
 * A finding prints the file, line and rule, with the value masked, and exits 1.
 * A line that is a deliberate false positive can carry the marker "secret-scan: allow".
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');

const ALLOW_MARKER = 'secret-scan: allow';
const MAX_FILE_BYTES = 2 * 1024 * 1024;

// Files that must never be committed, whatever they contain.
const BLOCKED_FILES = [
  { rule: 'env file', re: /(^|\/)\.env(\.[^/]+)?$/, except: /(^|\/)\.env\.example$/ },
  { rule: 'signing key or certificate', re: /\.(jks|p8|p12|pfx|pem|key|mobileprovision|provisionprofile)$/i },
  { rule: 'Android keystore', re: /\.keystore$/i, except: /(^|\/)debug\.keystore$/ },
  { rule: 'credentials file', re: /(^|\/)(credentials|service-account[^/]*)\.json$/i },
  { rule: 'Durar env file', re: /(^|\/)(erpapi|ucm)\.env$/i },
  { rule: 'SSH private key', re: /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/ },
];

// Firebase client config carries a Google API key by design (it ships inside every APK).
const FIREBASE_CONFIG = /(^|\/)(google-services\.json|GoogleService-Info\.plist)$/;

const PLACEHOLDER = /example|xxxx|your[_-]?|<[^>]*>|\$\{|process\.env|changeme|dummy|fake|placeholder|redacted|\*\*\*/i;

const LINE_RULES = [
  { rule: 'private key block', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
  { rule: 'age secret key', re: /AGE-SECRET-KEY-1[0-9A-Z]{20,}/ },
  { rule: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { rule: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/ },
  { rule: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { rule: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { rule: 'OpenAI key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/ },
  { rule: 'Stripe live key', re: /\b[rs]k_live_[0-9A-Za-z]{20,}/ },
  { rule: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/, allowIn: FIREBASE_CONFIG },
  { rule: 'ERPNext API token', re: /\btoken\s+[0-9a-f]{15}:[0-9a-f]{15}\b/i },
  { rule: 'Expo access token', re: /\bEXPO_TOKEN\s*[=:]\s*["']?[A-Za-z0-9_-]{20,}/ },
  {
    rule: 'hard-coded secret',
    re: /\b(?:api[_-]?secret|api[_-]?key|client[_-]?secret|secret[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|private[_-]?key|password|passwd)["']?\s*[:=]\s*["']([^"'\s]{16,})["']/i,
    valueGroup: 1,
  },
];

function mask(value) {
  const v = String(value);
  return v.length <= 8 ? '****' : `${v.slice(0, 4)}…(${v.length} chars)`;
}

function checkFileName(filePath) {
  const p = filePath.replace(/\\/g, '/');
  for (const b of BLOCKED_FILES) {
    if (b.re.test(p) && !(b.except && b.except.test(p))) return b.rule;
  }
  return null;
}

function scanLine(filePath, line) {
  if (line.includes(ALLOW_MARKER)) return [];
  const p = filePath.replace(/\\/g, '/');
  const found = [];
  for (const r of LINE_RULES) {
    if (r.allowIn && r.allowIn.test(p)) continue;
    const m = line.match(r.re);
    if (!m) continue;
    const value = r.valueGroup ? m[r.valueGroup] : m[0];
    if (r.valueGroup && PLACEHOLDER.test(value)) continue;
    found.push({ rule: r.rule, preview: mask(value) });
  }
  return found;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// Parse `git diff -U0` output into { file, line, text } for every added line.
function addedLines(diffText) {
  const out = [];
  let file = null;
  let lineNo = 0;
  for (const raw of diffText.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw === '+++ /dev/null' ? null : raw.slice(4).replace(/^b\//, '');
      continue;
    }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (file && raw.startsWith('+') && !raw.startsWith('+++')) {
      out.push({ file, line: lineNo, text: raw.slice(1) });
      lineNo += 1;
    }
  }
  return out;
}

function scanDiff(diffArgs, nameArgs) {
  const findings = [];
  const names = git(nameArgs).split('\n').filter(Boolean);
  for (const name of names) {
    const rule = checkFileName(name);
    if (rule) findings.push({ file: name, line: 0, rule, preview: 'file must not be committed' });
  }
  for (const a of addedLines(git(diffArgs))) {
    for (const f of scanLine(a.file, a.text)) findings.push({ file: a.file, line: a.line, ...f });
  }
  return findings;
}

function scanTracked() {
  const findings = [];
  const files = git(['ls-files', '-z']).split('\0').filter(Boolean);
  for (const file of files) {
    const rule = checkFileName(file);
    if (rule) findings.push({ file, line: 0, rule, preview: 'file must not be committed' });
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

function main(argv) {
  let findings;
  if (argv[0] === '--staged') {
    findings = scanDiff(
      ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff'],
      ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
    );
  } else if (argv[0] === '--range') {
    const [from, to] = [argv[1], argv[2] || 'HEAD'];
    if (!from) throw new Error('--range needs a start commit');
    findings = scanDiff(
      ['diff', '-U0', '--no-color', '--no-ext-diff', from, to],
      ['diff', '--name-only', '--diff-filter=ACMR', from, to],
    );
  } else {
    findings = scanTracked();
  }

  if (findings.length === 0) {
    console.log('Secret check: nothing found.');
    return 0;
  }
  console.error(`Secret check: ${findings.length} problem(s). Nothing was committed or pushed by this check.\n`);
  for (const f of findings) {
    console.error(`  ${f.file}${f.line ? `:${f.line}` : ''}  ${f.rule}  ${f.preview}`);
  }
  console.error(
    '\nThis repo is PUBLIC. Move the value to an EAS environment variable or a git-ignored file.' +
      `\nIf a line is a deliberate false positive, add the comment "${ALLOW_MARKER}" to it.` +
      '\nIf a real secret was already pushed, change it first: deleting it from git is not enough.',
  );
  return 1;
}

module.exports = { checkFileName, scanLine, addedLines, mask };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`Secret check failed to run: ${err.message}`);
    process.exitCode = 2;
  }
}
