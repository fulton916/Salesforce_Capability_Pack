// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The comparison report: one builder that turns `reportModel` (compare-groups-logic.js) into elements, used for both
// printing (built into this page) and the saved web page file (built in a separate document, then written out as text).
// Org text is only ever set as a text node, never parsed as HTML, and the file writer escapes every text and attribute.

import { pageTexts } from "./compare-groups-kinds.js";

/**
 * The report's own look: white paper, dark text, the two side colours as in the light theme, plain tables.
 * It does not use the page's colour tokens, so the page's dark mode cannot reach it. No "greater than" or "ampersand"
 * characters here: the file puts this text in a style element as it is.
 */
export const REPORT_CSS = `
.report { font: 10.5pt/1.45 "Segoe UI", Arial, Helvetica, sans-serif; color: #1a1a1a; background: #fff; max-width: 200mm; margin: 0 auto; padding: 24px; text-align: left; }
.report * { box-sizing: border-box; }
.report h1 { font-size: 20pt; line-height: 1.2; margin: 0 0 4px; font-weight: 700; color: #1a1a1a; }
.report h2 { font-size: 14pt; margin: 22px 0 6px; padding-bottom: 4px; border-bottom: 2px solid #1a1a1a; font-weight: 700; color: #1a1a1a; break-after: avoid; }
.report h3 { font-size: 11.5pt; margin: 14px 0 4px; font-weight: 700; color: #1a1a1a; break-after: avoid; }
.report p { margin: 4px 0 8px; }
.report .r-made { color: #444; font-size: 9.5pt; margin: 0 0 12px; }
.report .r-sides { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0; }
.report .r-side { flex: 1 1 260px; min-width: 0; border: 1px solid #888; border-top-width: 4px; padding: 8px 12px; break-inside: avoid; }
.report .r-side.r-a { border-top-color: #3b5b8c; background: #edf0f5; }
.report .r-side.r-b { border-top-color: #8f5a00; background: #f6eddb; }
.report .r-side h2 { margin: 0 0 6px; padding: 0; border: 0; font-size: 12pt; overflow-wrap: anywhere; }
.report .r-badge { display: inline-block; min-width: 1.5em; text-align: center; padding: 0 4px; margin-right: 6px; font-weight: 700; color: #fff; border-radius: 3px; }
.report .r-badge.r-a { background: #3b5b8c; }
.report .r-badge.r-b { background: #8f5a00; }
.report dl { margin: 0; display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; font-size: 10pt; }
.report dt { color: #444; }
.report dd { margin: 0; overflow-wrap: anywhere; }
.report .r-warnbox { border: 2px solid #9b2c2c; background: #fbeceb; padding: 10px 14px; margin: 12px 0; break-inside: avoid; }
.report .r-warnbox h2 { margin: 0 0 6px; padding: 0; border: 0; color: #7a1f1f; font-size: 13pt; }
.report .r-warnbox ul { margin: 0; padding-left: 20px; }
.report .r-verdict { font-size: 13pt; font-weight: 700; margin: 8px 0 2px; }
.report .r-small { font-size: 9pt; color: #444; }
.report .r-blk { display: block; }
.report table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 9.5pt; margin: 6px 0 10px; }
.report thead { display: table-header-group; }
.report tr { break-inside: avoid; page-break-inside: avoid; }
.report th, .report td { text-align: left; vertical-align: top; padding: 4px 6px; border: 1px solid #999; overflow-wrap: anywhere; word-break: break-word; position: static; background: none; color: #1a1a1a; white-space: normal; font-variant-numeric: normal; box-shadow: none; }
.report th { background: #ececec; font-weight: 700; }
.report th.r-a { border-top: 4px solid #3b5b8c; }
.report th.r-b { border-top: 4px solid #8f5a00; }
.report td.r-a { background: #edf0f5; }
.report td.r-b { background: #f6eddb; }
.report td.r-a, .report td.r-b { font-weight: 600; }
.report td.r-parts { font-weight: 400; }
.report td b { font-weight: 700; }
.report .r-w-type { width: 14%; }
.report .r-w-name { width: 30%; }
.report .r-w-side { width: 17%; }
.report .r-w-diff { width: 22%; }
.report table.r-one .r-w-name { width: 34%; }
.report table.r-one .r-w-side { width: 33%; }
.report table.r-one .r-w-type { width: 18%; }
.report table.r-sum.r-one .r-w-name { width: 26%; }
.report table.r-sum.r-one .r-w-side { width: 74%; }
.report table.r-notype .r-w-name { width: 36%; }
.report table.r-notype .r-w-diff { width: 30%; }
.report table.r-sum .r-w-name { width: 22%; }
.report table.r-sum .r-w-side { width: 39%; }
.report td .r-api { display: block; font: 8pt/1.3 Consolas, "Courier New", monospace; color: #444; font-weight: 400; }
.report td .r-tag { display: inline-block; margin-left: 4px; padding: 0 4px; border: 1px solid #9b2c2c; color: #7a1f1f; font-size: 8pt; font-weight: 700; }
.report td .r-does { display: block; font-size: 8.5pt; color: #444; font-weight: 400; }
.report td.r-obj { background: #f4f4f4; font-weight: 700; break-after: avoid; }
.report td .r-n { display: block; font-weight: 700; font-size: 12pt; }
.report td .r-quiet { color: #444; }
.report td .r-from { display: block; font-size: 8.5pt; color: #444; font-weight: 400; }
.report td ul { margin: 2px 0 0; padding-left: 16px; }
.report td ul li { margin: 0 0 1px; }
.report td ul li.r-power { font-weight: 700; }
.report .r-more { color: #444; }
.report .r-none { color: #444; margin: 4px 0 8px; }
.report ul.r-risks { margin: 4px 0 8px; padding-left: 20px; }
.report ul.r-risks li { margin: 0 0 6px; }
.report ul.r-risks .r-objs { display: block; font-size: 9pt; color: #333; }
.report ul.r-plain { margin: 4px 0; padding-left: 20px; }
@media screen and (max-width: 700px) {
  .report { padding: 12px; }
  .report .r-scroll { overflow-x: auto; }
  .report .r-scroll table { min-width: 36em; }
}
@media print {
  @page { margin: 14mm; }
  .report { max-width: none; padding: 0; font-size: 10pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .report h2, .report h3, .report p.r-small { break-after: avoid; page-break-after: avoid; }
  .report p { break-inside: avoid; page-break-inside: avoid; }
}
`;

/** A tiny element builder over the document it is given: text is always a text node, `null` children are skipped. */
function maker(doc) {
  return (tag, attrs = {}, ...children) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false || v === "") continue;
      // Class names get an "r-" front so the page's own styles (and a person's) never reach into the report.
      n.setAttribute(k, v === true ? "" : k === "class" ? String(v).split(/\s+/).filter(Boolean).map((t) => (t === "report" ? t : `r-${t}`)).join(" ") : String(v));
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      n.appendChild(typeof c === "object" ? c : doc.createTextNode(String(c)));
    }
    return n;
  };
}

const num = (n) => n.toLocaleString("en-US");

/** The kind-dependent sentences of a report model (a model made before kinds existed says group). */
const textsOf = (model) => model.texts || pageTexts("group");

/** The report as one element (an `article`), built from `reportModel` data in the given document. */
export function buildReport(doc, model) {
  const h = maker(doc);
  const T = textsOf(model);
  const side = (s) => h("div", { class: `side ${s.side}` },
    h("h2", {}, h("span", { class: `badge ${s.side}` }, s.letter), s.name),
    h("dl", {},
      h("dt", {}, "API name"), h("dd", {}, s.apiName || "Not recorded"),
      h("dt", {}, "Org"), h("dd", {}, s.org, s.orgKind ? ` (${s.orgKind.toLowerCase()})` : ""),
      h("dt", {}, "Read on"), h("dd", {}, s.readAt, s.fromFile ? ". Loaded from a saved file." : ""),
      h("dt", {}, "Users"), h("dd", {}, s.users),
      (s.facts || []).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]),
      s.status ? [h("dt", {}, "Status"), h("dd", {}, s.status)] : null));

  const warn = model.warnings.length
    ? h("div", { class: "warnbox", role: "alert" }, h("h2", {}, "These results may be incomplete"), h("ul", {}, model.warnings.map((w) => h("li", {}, w))))
    : null;

  const head = (cols) => h("thead", {}, h("tr", {}, cols.map((c) => h("th", { scope: "col", class: `w-${c.kind}${c.side ? ` ${c.side}` : ""}` },
    c.side ? h("span", { class: `badge ${c.side}` }, c.side.toUpperCase()) : null, c.label))));

  // ---- what each group has extra ----
  const cell = (c, s) => {
    if (!c.count) return h("td", { class: "none-cell" }, h("span", { class: "quiet" }, c.empty));
    return h("td", { class: s },
      h("span", { class: "n" }, c.headline),
      h("ul", {}, c.items.map((i) => h("li", { class: i.powerful ? "power" : "" }, i.text))),
      c.more ? h("span", { class: "more" }, `and ${num(c.more)} more`) : null);
  };
  const sumRows = model.summary.map((a) => h("tr", {},
    h("th", { scope: "row" },
      a.title,
      h("span", { class: "small blk" }, `${a.totals} in total`),
      a.same ? h("span", { class: "small blk" }, "Same in both") : null,
      a.neither ? h("span", { class: "small blk" }, `${num(a.neither)} set up differently`) : null,
      a.counted ? null : h("span", { class: "small blk" }, "Not counted in the sentence above.")),
    cell(a.a, a.removed ? "" : "a"), cell(a.b, a.removed ? "" : "b")));
  const sumTable = h("div", { class: "scroll" }, h("table", { class: "sum" },
    h("thead", {}, h("tr", {},
      h("th", { scope: "col", class: "w-name" }, "Area"),
      h("th", { scope: "col", class: "w-side a" }, h("span", { class: "badge a" }, "A"), model.names.a),
      h("th", { scope: "col", class: "w-side b" }, h("span", { class: "badge b" }, "B"), model.names.b))),
    h("tbody", {}, sumRows)));

  // ---- powerful access ----
  const powerBlocks = model.powerful.groups.filter((g) => g.items.length).map((g) => h("div", {},
    h("h3", {}, h("span", { class: `badge ${g.side}` }, g.side.toUpperCase()), `Only ${g.name} has:`),
    h("ul", { class: "risks" }, g.items.map((i) => h("li", {},
      h("b", {}, `${i.name}:`), " ", i.does,
      i.objects && i.objects.length > 3 ? h("span", { class: "objs" }, `All ${num(i.objects.length)}: ${i.objects.join(", ")}`) : null)))));

  // ---- all differences ----
  const areaEls = model.areas.map((area) => {
    const parts = area.parts.map((part) => {
      const cols = part.columns;
      const typed = cols.some((c) => c.kind === "type");
      const bodies = part.groups.map((g) => h("tbody", {},
        g.title ? h("tr", {}, h("td", { class: "obj", colspan: cols.length }, g.title)) : null,
        g.rows.map((r) => h("tr", {},
          typed ? h("td", {}, r.type || "") : null,
          h("td", {}, r.name, r.tag ? h("span", { class: "tag" }, r.tag) : null, r.note ? h("span", { class: "does" }, r.note) : null, r.api ? h("span", { class: "api" }, r.api) : null),
          r.cells.map((c) => c.parts
            ? h("td", { class: `${c.tint} parts` }, c.parts.map((p) => (p.bold ? h("b", {}, p.text) : p.text)))
            : h("td", { class: c.tint }, c.text, c.from ? h("span", { class: "from" }, c.from) : null)),
          h("td", {}, r.diff.map((d, i) => h("div", {}, d)))))));
      return [
        part.title ? h("h3", {}, `${part.title} (${num(part.count)})`) : null,
        part.intro ? h("p", { class: "small" }, part.intro) : null,
        h("div", { class: "scroll" }, h("table", { class: typed ? "" : "notype" }, head(cols), bodies)),
      ];
    });
    return h("section", {},
      h("h2", {}, `${area.title} (${num(area.count)} ${area.count === 1 ? "difference" : "differences"})`),
      area.count ? parts : h("p", { class: "none" }, "No differences."));
  });

  return h("article", { class: "report", lang: "en" },
    h("h1", {}, model.title),
    h("p", { class: "made" }, `${model.names.a} and ${model.names.b}. Report made ${model.madeAt}.`),
    warn,
    h("div", { class: "sides" }, model.sides.map(side)),
    h("p", { class: "verdict" }, model.verdict.text),
    model.verdict.detail ? h("p", { class: "small" }, model.verdict.detail) : null,
    h("h2", {}, T.extraTitle),
    sumTable,
    h("h2", {}, T.riskTitle),
    powerBlocks,
    model.powerful.quiet ? h("p", { class: "none" }, model.powerful.quiet) : null,
    h("h2", {}, `All differences (${num(model.differences)})`),
    areaEls,
    model.notes.length ? [h("h2", {}, "Notes"), h("ul", { class: "plain" }, model.notes.map((n) => h("li", {}, n)))] : null,
    h("h2", {}, "How to read this"),
    h("ul", { class: "plain" }, model.howTo.map((t) => h("li", {}, t))));
}

/**
 * The report of one group as one element (an `article`), built from `oneReportModel` data. It never says "difference", "extra",
 * "A" or "B": there is nothing to compare. Same safety as `buildReport`: text nodes only, no links, no org host, no Ids.
 */
export function buildOneReport(doc, model) {
  const h = maker(doc);
  const T = textsOf(model);
  const isGroup = !model.thing || model.thing === "group";
  const g = model.group;
  const warn = model.warnings.length
    ? h("div", { class: "warnbox", role: "alert" }, h("h2", {}, "These results may be incomplete"), h("ul", {}, model.warnings.map((w) => h("li", {}, w))))
    : null;
  const card = h("div", { class: "side" },
    h("h2", {}, g.name),
    g.description ? h("p", {}, g.description) : null,
    h("dl", {},
      h("dt", {}, "API name"), h("dd", {}, g.apiName || "Not recorded"),
      h("dt", {}, "Org"), h("dd", {}, g.org, g.orgKind ? ` (${g.orgKind.toLowerCase()})` : ""),
      h("dt", {}, "Read on"), h("dd", {}, g.readAt, g.fromFile ? ". Loaded from a saved file." : ""),
      h("dt", {}, "Users"), h("dd", {}, g.users),
      (g.facts || []).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]),
      g.status ? [h("dt", {}, "Status"), h("dd", {}, g.status)] : null,
      isGroup ? [h("dt", {}, "Permission sets"), h("dd", {}, g.sets.length ? g.sets.map((x) => (x.license ? `${x.label} (needs ${x.license} license)` : x.label)).join(", ") : "None")] : null,
      g.muting ? [h("dt", {}, "Muting permission set"), h("dd", {}, g.muting)] : null));

  const sumRows = model.summary.map((a) => h("tr", {},
    h("th", { scope: "row" }, a.title),
    a.count
      ? h("td", {}, h("span", { class: "n" }, num(a.count)), h("ul", {}, a.items.map((i) => h("li", { class: i.powerful ? "power" : "" }, i.text))), a.more ? h("span", { class: "more" }, `and ${num(a.more)} more`) : null)
      : h("td", { class: "none-cell" }, h("span", { class: "quiet" }, "None"))));
  const sumTable = h("div", { class: "scroll" }, h("table", { class: "sum one" },
    h("thead", {}, h("tr", {}, h("th", { scope: "col", class: "w-name" }, "Area"), h("th", { scope: "col", class: "w-side" }, T.oneGivesCol))),
    h("tbody", {}, sumRows)));

  const power = model.powerful.items.length
    ? h("ul", { class: "risks" }, model.powerful.items.map((i) => h("li", {},
      h("b", {}, `${i.name}:`), " ", i.does,
      i.objects && i.objects.length > 3 ? h("span", { class: "objs" }, `All ${num(i.objects.length)}: ${i.objects.join(", ")}`) : null)))
    : h("p", { class: "none" }, model.powerful.quiet);

  const LABELS = { type: "Type", name: "Name", allows: "What it allows", from: "Comes from" };
  const areaEls = model.areas.map((area) => {
    const parts = area.parts.map((part) => {
      const cols = part.columns;
      const first = { userPermissions: "Permission", customPermissions: "Custom permission", objectPermissions: "Object", fieldPermissions: "Field", tabs: "Tab" }[area.key];
      const labelOf = (c) => (c === "name" ? (area.key === "components" ? (part.title === "Removed by muting" ? "Name" : "Permission set") : first || "Name") : c === "allows" && part.title === "Removed by muting" ? "What muting takes away" : LABELS[c]);
      const groups = part.groups || [{ title: "", rows: part.rows }];
      const bodies = groups.map((g) => h("tbody", {},
        g.title ? h("tr", {}, h("td", { class: "obj", colspan: cols.length }, g.title)) : null,
        g.rows.map((r) => h("tr", {},
          cols.map((c) => (c === "type" ? h("td", {}, r.type || "")
            : c === "name" ? h("td", {}, r.name, r.tag ? h("span", { class: "tag" }, r.tag) : null, r.note ? h("span", { class: "does" }, r.note) : null, r.api ? h("span", { class: "api" }, r.api) : null)
              : c === "allows" ? h("td", {}, r.allows)
                : h("td", {}, r.from)))))));
      return [
        part.title ? h("h3", {}, `${part.title} (${num(part.count)})`) : null,
        part.intro ? h("p", { class: "small" }, part.intro) : null,
        h("div", { class: "scroll" }, h("table", { class: cols.includes("type") ? "one" : "notype one" },
          h("thead", {}, h("tr", {}, cols.map((c) => h("th", { scope: "col", class: `w-${c === "from" || c === "allows" ? "side" : c}` }, labelOf(c))))), bodies)),
      ];
    });
    return h("section", {},
      h("h2", {}, `${area.title} (${num(area.count)})`),
      area.count ? parts : h("p", { class: "none" }, "None."));
  });

  return h("article", { class: "report", lang: "en" },
    h("h1", {}, model.title),
    h("p", { class: "made" }, `${model.names.a}. Report made ${model.madeAt}.`),
    warn,
    h("div", { class: "sides" }, card),
    h("p", { class: "verdict" }, model.sentence),
    h("h2", {}, T.onePowerTitle),
    power,
    h("h2", {}, T.oneGivesTitle),
    sumTable,
    h("h2", {}, `Every item (${num(model.total)})`),
    areaEls,
    model.notes.length ? [h("h2", {}, "Notes"), h("ul", { class: "plain" }, model.notes.map((n) => h("li", {}, n)))] : null,
    h("h2", {}, "How to read this"),
    h("ul", { class: "plain" }, model.howTo.map((t) => h("li", {}, t))));
}

// ---------- the saved web page file ----------

const VOID = new Set(["meta", "br", "hr", "img", "link", "input", "col"]);
const escText = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (t) => escText(t).replace(/"/g, "&quot;");

/** Write a built element (and everything under it) out as HTML text. Every text and attribute value is escaped. */
export function serializeNode(n) {
  if (n.nodeType === 3) return escText(n.data);
  const tag = n.localName;
  let out = `<${tag}`;
  for (const a of Array.from(n.attributes || [])) out += ` ${a.name}="${escAttr(a.value)}"`;
  out += ">";
  if (VOID.has(tag)) return out;
  // The one style element holds this file's own fixed stylesheet, which has no markup characters in it.
  const inner = Array.from(n.childNodes || []).map((c) => (tag === "style" && c.nodeType === 3 ? c.data : serializeNode(c))).join("");
  return `${out}${inner}</${tag}>`;
}

export const REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'";

/**
 * The whole report as one self-contained web page: inline styles, no script, no outside links or fonts.
 * `doc` is a separate document (the page passes `document.implementation.createHTMLDocument("")`), so nothing
 * touches the page on screen.
 */
export function reportFileText(doc, model) {
  const h = maker(doc);
  const html = h("html", { lang: "en" },
    h("head", {},
      h("meta", { charset: "utf-8" }),
      h("meta", { "http-equiv": "Content-Security-Policy", content: REPORT_CSP }),
      h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("meta", { name: "color-scheme", content: "light" }),
      h("title", {}, model.kind === "one" ? `${model.title}: ${model.names.a}` : `${model.title}: ${model.names.a} and ${model.names.b}`),
      h("style", {}, `html, body { margin: 0; background: #fff; color: #1a1a1a; color-scheme: light; }\n${REPORT_CSS}`)),
    h("body", {}, model.kind === "one" ? buildOneReport(doc, model) : buildReport(doc, model)));
  return `<!doctype html>\n${serializeNode(html)}\n`;
}
