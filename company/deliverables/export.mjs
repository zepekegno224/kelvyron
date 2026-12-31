// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Publication export of a deliverable: a self-contained HTML document laid out for print (title page,
// organization, logo, accent color, page numbers), and a PDF printed from it by a local Chrome or
// Chromium in headless mode. The export leaves out what is internal to KELVYRON (task, run and
// mission ids, the agent and provider that produced it, the draft status, the generated-content
// note); the deliverable itself, its provenance and the audit are unchanged. docs/startup-mode.md,
// "Exporting a deliverable".
//
// No dependency: the Markdown subset the models write (headings, paragraphs, lists, tables, quotes,
// code, emphasis, http(s) links) is converted here. Every piece of text is escaped; nothing in the
// content is interpreted as HTML, and the page loads nothing (CSP default-src 'none').
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { confinedPath, confinedWrite, readRegularFile } from '../../runtime/core/util/fs.mjs';
import { KelvyronError } from '../../runtime/core/util/errors.mjs';
import { sha256 } from '../../runtime/core/util/ids.mjs';
import { LANGUAGES, languageOf } from '../../runtime/core/util/writing.mjs';

export { LANGUAGES, languageOf };

const LEVELS = ['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING', 'ESTIMATE', 'ASSUMPTION', 'HYPOTHESIS', 'RECOMMENDATION', 'UNKNOWN'];
export const EVIDENCE_MODES = Object.freeze(['annex', 'inline', 'none']);

const LABELS = {
  en: { version: 'Version', date: 'Date', summary: 'Summary', draft: 'Working draft, not approved', annex: 'Annex: evidence and open points', findings: 'Findings and evidence level', statement: 'Statement', level: 'Evidence level',
    confidence: 'Confidence', limitations: 'Limitations', assumptions: 'Assumptions', recommendations: 'Recommendations', openQuestions: 'Open questions', researchPlan: 'Research still to do',
    technologies: 'Technology choices', reason: 'Reason', setAside: 'Set aside', mustFix: 'To fix before use',
    levels: { VERIFIED_FACT: 'Verified fact', SOURCE_SUPPORTED_FINDING: 'Supported by a source', ESTIMATE: 'Estimate', ASSUMPTION: 'Assumption', HYPOTHESIS: 'Hypothesis', RECOMMENDATION: 'Recommendation', UNKNOWN: 'Unknown' },
    confidenceValues: { low: 'low', medium: 'medium', high: 'high' } },
  fr: { version: 'Version', date: 'Date', summary: 'Synthèse', draft: 'Version de travail, non approuvée', annex: 'Annexe : niveaux de preuve et points ouverts', findings: 'Constats et niveau de preuve', statement: 'Constat', level: 'Niveau de preuve',
    confidence: 'Confiance', limitations: 'Limites', assumptions: 'Hypothèses retenues', recommendations: 'Recommandations', openQuestions: 'Questions ouvertes', researchPlan: 'Recherches restant à faire',
    technologies: 'Choix techniques', reason: 'Raison', setAside: 'Écartés', mustFix: 'À corriger avant utilisation',
    levels: { VERIFIED_FACT: 'Fait vérifié', SOURCE_SUPPORTED_FINDING: 'Appuyé par une source', ESTIMATE: 'Estimation', ASSUMPTION: 'Supposition', HYPOTHESIS: 'Hypothèse', RECOMMENDATION: 'Recommandation', UNKNOWN: 'Inconnu' },
    confidenceValues: { low: 'faible', medium: 'moyenne', high: 'élevée' } },
};
export const labelsFor = (language) => LABELS[LANGUAGES.includes(language) ? language : 'en'];

export const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Inline Markdown: code spans, bold, italic, http(s) links. The text is escaped first. */
export function inline(text) {
  const parts = String(text ?? '').split(/(`[^`\n]+`)/g);
  return parts.map((p) => {
    if (/^`[^`\n]+`$/.test(p)) return `<code>${escapeHtml(p.slice(1, -1))}</code>`;
    let h = escapeHtml(p);
    h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => `<a href="${url}">${label}</a>`);
    h = h.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
    h = h.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^_\w])_([^_\n]+?)_(?!\w)/g, '$1<em>$2</em>');
    return h;
  }).join('');
}

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;

/** Block Markdown to HTML (the subset models write). */
export function markdownToHtml(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para.length = 0; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush(); const body = []; i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { body.push(lines[i]); i += 1; }
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`); i += 1; continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) { flush(); const n = h[1].length; out.push(`<h${n}>${inline(h[2])}</h${n}>`); i += 1; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); i += 1; continue; }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(line); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(cells(lines[i])); i += 1; }
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_c, k) => `<td>${inline(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush(); const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { body.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
      out.push(`<blockquote>${markdownToHtml(body.join('\n'))}</blockquote>`); continue;
    }
    if (LIST.test(line)) {
      flush();
      const items = [];
      while (i < lines.length && (LIST.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const m = LIST.exec(lines[i]);
        if (m) items.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3] });
        else items[items.length - 1].text += ` ${lines[i].trim()}`;
        i += 1;
      }
      out.push(renderList(items, 0, items.length));
      continue;
    }
    if (!line.trim()) { flush(); i += 1; continue; }
    para.push(line.trim()); i += 1;
  }
  flush();
  return out.join('\n');
}
function renderList(items, from, to) {
  const base = items[from].indent;
  const tag = items[from].ordered ? 'ol' : 'ul';
  const html = [`<${tag}>`];
  let k = from;
  while (k < to) {
    let end = k + 1;
    while (end < to && items[end].indent > base) end += 1;
    html.push(`<li>${inline(items[k].text)}${end > k + 1 ? renderList(items, k + 1, end) : ''}</li>`);
    k = end;
  }
  html.push(`</${tag}>`);
  return html.join('');
}

/**
 * Takes the evidence labels the models write inside the text out of it, when the evidence goes to
 * the annex or is left out: "**RECOMMENDATION: Goal:**" keeps "**Goal:**", a heading or sentence
 * suffix "(HYPOTHESIS)" is removed, and a bare "**UNKNOWN**" becomes the plain word ("unknown",
 * "inconnu") so that the sentence keeps its meaning. In a table, a cell that holds only a label (an
 * evidence column, seen live: "| 150 EUR | ASSUMPTION |") shows it in the document language; the
 * rest of a table, and code blocks, are left as written.
 */
export function stripLevelLabels(md, language = 'en') {
  const L = LEVELS.join('|');
  const word = labelsFor(language).levels;
  const dash = '[\u2014\u2013:-]';
  const fix = (text) => text
    .replace(new RegExp(`\\*\\*(?:${L})\\s*${dash}\\s*([^*\\n]+?)\\*\\*`, 'g'), '**$1**')
    .replace(new RegExp(`[ \\t]*\\((?:${L})\\)`, 'g'), '')
    .replace(new RegExp(`\\((?:${L})[;,]\\s*`, 'g'), '(')
    .replace(new RegExp(`\\*\\*(${L})\\*\\*`, 'g'), (_m, l) => word[l].toLowerCase());
  let fence = false;
  return String(md ?? '').split('\n').map((line) => {
    if (/^\s*```/.test(line)) { fence = !fence; return line; }
    if (fence) return line;
    if (/^\s*\|/.test(line)) return line.replace(new RegExp(`\\|([ \\t]*)(?:\\*\\*)?(${L})(?:\\*\\*)?(?=[ \\t]*\\|)`, 'g'), (_m, sp, l) => `|${sp}${word[l]}`);
    return fix(line);
  }).join('\n');
}

/** The writing rule applied to the published text: an em dash becomes a comma (or a hyphen in a range). */
export const noEmDash = (s) => String(s ?? '').replace(/(\d)\u2014(\d)/g, '$1-$2').replace(/[ \t]*\u2014[ \t]*/g, ', ').replace(/^, /gm, '');

const listSection = (title, items) => (items?.length ? `<h2>${escapeHtml(title)}</h2><ul>${items.map((x) => `<li>${inline(noEmDash(x))}</li>`).join('')}</ul>` : '');

/** The publication HTML of a deliverable version. */
export function renderExportHtml({ deliverable, content, settings = {}, date, logoDataUri = null, draft = false }) {
  const lang = LANGUAGES.includes(settings.language) ? settings.language : 'en';
  const t = labelsFor(lang);
  const evidence = EVIDENCE_MODES.includes(settings.evidence) ? settings.evidence : 'annex';
  const accent = /^#[0-9A-Fa-f]{6}$/.test(settings.accentColor ?? '') ? settings.accentColor : '#1F3A8A';
  const body = noEmDash(evidence === 'inline' ? content.content : stripLevelLabels(content.content, lang));
  const has = (re) => new RegExp(`^#{1,6}[^\\n]*\\b${re}\\b`, 'im').test(content.content ?? '');
  const summary = content.summary && !has('(summary|synth[eè]se)') ? `<h1>${escapeHtml(t.summary)}</h1><p>${inline(noEmDash(content.summary))}</p>` : '';
  const recommendations = has('(recommendations|recommandations)') ? '' : listSection(t.recommendations, content.recommendations);
  const mustFix = listSection(t.mustFix, content.mustFix);
  const technologies = has('(technology choices|choix techniques)') || !Array.isArray(content.technologies) ? '' : listSection(t.technologies, content.technologies.map((x) => `**${x.name}**: ${x.purpose} ${t.reason}: ${x.reason}${x.alternatives?.length ? ` ${t.setAside}: ${x.alternatives.join(', ')}.` : ''}`));
  let annex = '';
  if (evidence === 'annex') {
    const rows = (content.findings ?? []).map((f) => `<tr><td>${inline(noEmDash(f.statement))}</td><td>${escapeHtml(t.levels[f.level] ?? f.level)}</td><td>${escapeHtml(t.confidenceValues[f.confidence] ?? f.confidence ?? '')}</td><td>${inline(noEmDash(f.limitations ?? ''))}</td></tr>`).join('');
    annex = [
      `<section class="annex"><h1>${escapeHtml(t.annex)}</h1>`,
      rows ? `<h2>${escapeHtml(t.findings)}</h2><table><thead><tr><th>${escapeHtml(t.statement)}</th><th>${escapeHtml(t.level)}</th><th>${escapeHtml(t.confidence)}</th><th>${escapeHtml(t.limitations)}</th></tr></thead><tbody>${rows}</tbody></table>` : '',
      has('(assumptions|hypoth[eè]ses)') ? '' : listSection(t.assumptions, content.assumptions),
      has('(open questions|questions ouvertes)') ? '' : listSection(t.openQuestions, content.openQuestions),
      has('(research plan|plan de recherche)') ? '' : listSection(t.researchPlan, content.researchPlan),
      '</section>',
    ].join('');
  }
  const org = settings.organization ? `<p class="org">${escapeHtml(settings.organization)}</p>` : '';
  const logo = logoDataUri ? `<img class="logo" src="${logoDataUri}" alt="">` : '';
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(noEmDash(deliverable.name))}</title>
<style>
@page :first { @bottom-right { content: none; } }
@page { size: A4; margin: 22mm 18mm 20mm; @bottom-right { content: counter(page) " / " counter(pages); font: 9pt sans-serif; color: #666; } }
html { font: 10.5pt/1.5 "Inter", "Helvetica Neue", Arial, sans-serif; color: #1a1a1a; }
body { margin: 0; }
.cover { height: 230mm; display: flex; flex-direction: column; justify-content: center; page-break-after: always; border-left: 6px solid ${accent}; padding-left: 14mm; }
.cover h1 { font-size: 28pt; line-height: 1.15; margin: 0 0 6mm; color: ${accent}; border: 0; }
.cover .org { font-size: 13pt; font-weight: 600; margin: 0 0 2mm; }
.cover .meta { color: #555; margin: 0; }
.cover .draft { display: inline-block; align-self: flex-start; border: 1px solid #b45309; color: #b45309; padding: 1mm 3mm; margin: 0 0 4mm; font-weight: 600; }
.cover .logo { max-width: 60mm; max-height: 30mm; margin-bottom: 12mm; object-fit: contain; align-self: flex-start; }
h1 { font-size: 18pt; color: ${accent}; border-bottom: 1px solid #ddd; padding-bottom: 2mm; margin: 8mm 0 4mm; page-break-after: avoid; }
h2 { font-size: 13.5pt; color: ${accent}; margin: 7mm 0 3mm; page-break-after: avoid; }
h3, h4, h5, h6 { font-size: 11.5pt; margin: 5mm 0 2mm; page-break-after: avoid; }
p { margin: 0 0 3mm; } ul, ol { margin: 0 0 3mm; padding-left: 6mm; } li { margin: 0 0 1mm; }
table { width: 100%; border-collapse: collapse; margin: 2mm 0 5mm; font-size: 9.5pt; page-break-inside: auto; }
tr { page-break-inside: avoid; } th { background: ${accent}; color: #fff; text-align: left; } th, td { border: 1px solid #ccc; padding: 1.6mm 2mm; vertical-align: top; }
tbody tr:nth-child(even) td { background: #f6f7f9; }
blockquote { margin: 0 0 3mm; padding: 1mm 4mm; border-left: 3px solid ${accent}; color: #444; }
code { font: 9pt "JetBrains Mono", monospace; background: #f1f1f1; padding: 0 1mm; } pre { background: #f6f6f6; padding: 3mm; white-space: pre-wrap; }
a { color: ${accent}; } hr { border: 0; border-top: 1px solid #ddd; margin: 5mm 0; }
.annex { page-break-before: always; }
</style>
</head>
<body>
<section class="cover">${logo}${org}<h1>${escapeHtml(noEmDash(deliverable.name))}</h1>${draft ? `<p class="draft">${escapeHtml(t.draft)}</p>` : ''}<p class="meta">${escapeHtml(t.version)} ${escapeHtml(String(deliverable.version))} | ${escapeHtml(t.date)} ${escapeHtml(date)}</p></section>
<main>
${summary}${markdownToHtml(body)}${mustFix}${technologies}${recommendations}
</main>
${annex}
</body>
</html>
`;
}

// ---------------------------------------------------------------- export to a file

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const EXPORT_DEFAULTS = Object.freeze({ organization: null, logo: null, accentColor: '#1F3A8A', language: null, evidence: 'annex', requireApproval: true });
const CHROME_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];
const CHROME_MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** Export settings from deliverables.export, checked. The language defaults to the project language, then English. */
export function exportSettings(config) {
  const raw = config?.deliverables?.export ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new KelvyronError('VALIDATION', 'deliverables.export must be an object');
  const s = { ...EXPORT_DEFAULTS, ...raw };
  const bad = (key, want) => { throw new KelvyronError('VALIDATION', `deliverables.export.${key} must be ${want} (got ${JSON.stringify(s[key])})`); };
  if (s.organization !== null && (typeof s.organization !== 'string' || s.organization.length > 120)) bad('organization', 'a text of at most 120 characters');
  if (s.logo !== null && (typeof s.logo !== 'string' || !s.logo || s.logo.length > 300)) bad('logo', 'a path relative to the project root');
  if (typeof s.accentColor !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(s.accentColor)) bad('accentColor', 'a color written #RRGGBB');
  if (!EVIDENCE_MODES.includes(s.evidence)) bad('evidence', `one of ${EVIDENCE_MODES.join(', ')}`);
  if (typeof s.requireApproval !== 'boolean') bad('requireApproval', 'true or false');
  if (s.language === null) s.language = languageOf(config) ?? 'en';
  else if (!LANGUAGES.includes(s.language)) bad('language', `one of ${LANGUAGES.join(', ')}`);
  return s;
}

/**
 * Content of a deliverable version, read from the workspace JSON and checked against the hash the
 * protected state recorded when it was saved: the workspace is writable by agents, so a file
 * changed since then is refused instead of being published or approved.
 */
export function verifiedContent(paths, rec) {
  if (!SLUG_RE.test(String(rec?.slug)) || !Number.isInteger(rec?.version) || rec.version < 1) throw new KelvyronError('INTEGRITY', 'The deliverable record is invalid.');
  const rel = join('deliverables', rec.slug, `v${rec.version}.json`);
  if (rec.files?.json !== undefined && rec.files.json !== rel) throw new KelvyronError('INTEGRITY', 'The deliverable record names an unexpected file.');
  const r = readRegularFile(confinedPath(paths.base, rel), { noFollow: true, maxBytes: 16 * 1024 * 1024 });
  if (r.missing) throw new KelvyronError('NOT_FOUND', `The content of ${rec.name} v${rec.version} is missing (${paths.workspaceDir}/${rel}).`);
  if (!r.buf) throw new KelvyronError('INTEGRITY', `The content of ${rec.name} v${rec.version} is not a readable regular file.`);
  let doc; try { doc = JSON.parse(r.buf.toString('utf8')); } catch { throw new KelvyronError('INTEGRITY', `The content of ${rec.name} v${rec.version} is not valid JSON.`); }
  if (!doc || typeof doc.content !== 'object' || sha256(JSON.stringify(doc.content)) !== rec.contentHash) {
    throw new KelvyronError('INTEGRITY', `The content of ${rec.name} v${rec.version} changed after it was saved (hash mismatch); it is not exported or approved.`);
  }
  return doc.content;
}

/** The logo as a data URI: a PNG or JPEG file inside the project, at most 2 MiB, not reached through a link. */
export function logoDataUri(root, rel) {
  if (!rel) return null;
  const r = readRegularFile(confinedPath(root, rel), { noFollow: true, maxBytes: LOGO_MAX_BYTES });
  const where = `deliverables.export.logo (${rel})`;
  if (r.missing) throw new KelvyronError('VALIDATION', `${where}: file not found`);
  if (!r.buf) throw new KelvyronError('VALIDATION', `${where}: ${r.tooLarge ? 'larger than 2 MiB' : 'not a readable regular file'}`);
  const b = r.buf;
  const type = b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : null;
  if (!type) throw new KelvyronError('VALIDATION', `${where}: only PNG and JPEG images are accepted`);
  return `data:${type};base64,${b.toString('base64')}`;
}

/** Chrome or Chromium: KELVYRON_CHROME (absolute path), else the usual names on PATH. */
export function findChrome(env = process.env) {
  if (env.KELVYRON_CHROME) {
    if (!isAbsolute(env.KELVYRON_CHROME)) throw new KelvyronError('VALIDATION', 'KELVYRON_CHROME must be an absolute path');
    return existsSync(env.KELVYRON_CHROME) ? env.KELVYRON_CHROME : null;
  }
  for (const dir of String(env.PATH ?? '').split(delimiter).filter((d) => isAbsolute(d))) {
    for (const n of CHROME_NAMES) { const f = join(dir, n); try { if (statSync(f).isFile()) return f; } catch { /* absent */ } }
  }
  return process.platform === 'darwin' && existsSync(CHROME_MAC) ? CHROME_MAC : null;
}

/**
 * Prints an HTML document to PDF with Chrome in headless mode, in a temporary directory that also
 * holds Chrome's profile and HOME (the user's own profile is never used). The page loads nothing
 * (its CSP), and the printed file is checked to be a PDF before it is returned.
 */
export async function printPdf(chrome, html, { timeoutMs = 120000, env = process.env } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kelvyron-export-'));
  try {
    const page = join(dir, 'page.html'); const out = join(dir, 'out.pdf');
    writeFileSync(page, html);
    const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
      '--disable-sync', '--no-pdf-header-footer', `--user-data-dir=${join(dir, 'profile')}`, `--print-to-pdf=${out}`, pathToFileURL(page).href];
    const childEnv = { PATH: env.PATH ?? '', HOME: dir, TMPDIR: dir, LANG: env.LANG ?? 'C.UTF-8' };
    await new Promise((resolve, reject) => {
      execFile(chrome, args, { env: childEnv, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 }, (err) => {
        if (err && !existsSync(out)) reject(new KelvyronError('ERROR', `Chrome could not print the PDF${err.killed ? ` (stopped after ${Math.round(timeoutMs / 1000)} s)` : ''}.`));
        else resolve();
      });
    });
    const r = readRegularFile(out, { noFollow: true, maxBytes: 256 * 1024 * 1024 });
    if (!r.buf || r.buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new KelvyronError('ERROR', 'Chrome did not produce a PDF.');
    return r.buf;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const formatDate = (iso, lang) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', { dateStyle: 'long' }).format(d); };

/**
 * Writes the publication export of one deliverable version to <workspace>/exports/. A version that
 * is not APPROVED is refused while deliverables.export.requireApproval is true, unless `draft`
 * asks for a working copy, marked as such on its title page and in its file name. Without Chrome
 * or Chromium, a PDF request writes the HTML (it prints to PDF from any browser) and says so.
 */
export async function exportDeliverable({ paths, config, rec, format = 'pdf', draft = false, env = process.env, chrome } = {}) {
  if (!['pdf', 'html'].includes(format)) throw new KelvyronError('VALIDATION', 'format must be pdf or html');
  const settings = exportSettings(config);
  const approved = rec.status === 'APPROVED';
  if (!approved && settings.requireApproval && !draft) {
    throw new KelvyronError('CONFLICT', `${rec.name} v${rec.version} is not approved. Approve it first ("kelvyron deliverable approve ${rec.slug} --version ${rec.version}", in your own terminal), or export a working copy with --draft.`);
  }
  const marked = !approved && draft;
  const content = verifiedContent(paths, rec);
  const html = renderExportHtml({ deliverable: rec, content, settings, date: formatDate(rec.approvedAt ?? rec.createdAt, settings.language), logoDataUri: logoDataUri(paths.root, settings.logo), draft: marked });
  let fallback = null; let bytes = html; let ext = format;
  if (format === 'pdf') {
    const bin = chrome === undefined ? findChrome(env) : chrome;
    if (bin) bytes = await printPdf(bin, html, { env });
    else { ext = 'html'; fallback = 'No Chrome or Chromium was found (set KELVYRON_CHROME to its absolute path): the HTML was written instead; it prints to PDF from any browser.'; }
  }
  const rel = join('exports', `${rec.slug}-v${rec.version}${marked ? '-draft' : ''}.${ext}`);
  const file = confinedWrite(paths.base, rel, bytes, 0o644);
  // The hash is recorded in the protected state (DeliverableStore.recordExport): the web interface
  // serves the file only while it still matches, since the workspace is writable by agents.
  const digest = createHash('sha256').update(bytes).digest('hex');
  return { file, name: basename(rel), relative: join(paths.workspaceDir, rel), format: ext, fallback, approved, draft: marked, language: settings.language, bytes: Buffer.byteLength(bytes), sha256: digest };
}
