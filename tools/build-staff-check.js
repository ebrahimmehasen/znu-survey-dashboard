#!/usr/bin/env node
/*
 * مطابقة جداول التدريس مع الاستبيانات: لكل برنامج PDF (على قالب الجامعة) فيه كل عضو في جدول التدريس
 * وهل هو موجود في استبيان رضا الطلاب ولا لأ، وتقييمه لو موجود، والأعضاء اللي في الاستبيان ومش في الجدول.
 *
 * الاستخدام:  node tools/build-staff-check.js <ملف الجداول.json> [فولدر الإخراج]
 * شكل ملف الجداول: { programs: { <program id>: { note, aliases?: { <اسم الجدول>: [<اسمه في الاستبيان>, ...] },
 *                                                levels: { <form id>: [[اللقب, الاسم, المقرر?], ...] } } } }
 * (ملف الجداول فيه أسماء، فمكانه فولدر reports/ اللي مش بيترفع)
 */
const fs = require("fs");
const path = require("path");
const R = require("./build-reports.js");
const { CFG, loadAnalysis, levelSummary, mean, pct, esc, f2, fp, TERM, header, page, CSS } = R;

const rosterPath = process.argv[2];
if (!rosterPath) { console.error("الاستخدام: node tools/build-staff-check.js <ملف الجداول.json> [فولدر الإخراج]"); process.exit(1); }
const ROSTER = JSON.parse(fs.readFileSync(rosterPath, "utf8"));
const outDir = path.resolve(process.argv[3] || path.join(path.dirname(rosterPath), "staff-check"));

/* ---------- مطابقة الأسماء ---------- */
const TITLES = /^(?:طبيب[ةه]?|معيد[ةه]?|أ\.?\s*د\.?\s*م|ا\.?\s*د\.?\s*م|أ\.?\s*م\.?\s*د|ا\.?\s*م\.?\s*د|أ\.?\s*د|ا\.?\s*د|م\.?\s*م|د|م|أ|ا|ط)\s*[\/.]\s*/;
function tokens(name) {
  let s = String(name || "").replace(TITLES, "")
    .replace(/[ً-ْـ]/g, "")
    .replace(/[یى]/g, "ي").replace(/ک/g, "ك").replace(/[ھۀ]/g, "ه")
    .replace(/[إأآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/[^ء-ي\s]/g, " ")
    .replace(/(^|\s)عبد\s+ال/g, "$1عبدال").replace(/(^|\s)ابو\s+/g, "$1ابو").replace(/(^|\s)ال\s+/g, "$1ال");
  const t = s.split(/\s+/).filter(Boolean);
  // ألقاب مكتوبة من غير "/" (زي "أ.م.د أحمد") بتطلع حروف لوحدها في الأول
  while (t.length && /^(ا|م|د|ط|مم|اد|امد|ادم|طبيب|طبيبه|معيد|معيده)$/.test(t[0])) t.shift();
  return t;
}
// فرق حرف واحد (زكي/ذكي، عبدالغني/عبدالمغني) أو جزء من الاسم (نصر/نصرالدين)
function near(x, y) {
  if (x === y) return true;
  x = x.replace(/^ال(?=..)/, ""); y = y.replace(/^ال(?=..)/, ""); // غمري / الغمري
  if (x === y) return true;
  if (x.length < 3 || y.length < 3) return false;
  if (x.startsWith(y) || y.startsWith(x)) return Math.min(x.length, y.length) >= 3;
  if (Math.abs(x.length - y.length) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (x.length > y.length) i++; else if (y.length > x.length) j++; else { i++; j++; }
  }
  return diff + (x.length - i) + (y.length - j) <= 1;
}
// كام اسم من اسم الجدول موجود في اسم الاستبيان (بالترتيب مش شرط)، ولازم الاسم الأول يتطابق
function score(a, b) {
  // الاسم الأول لازم يتطابق (محمد/محمود مختلفين رغم إن الفرق حرف واحد)،
  // بس ممكن يختلف في ألف أو ياء جوه الاسم: راندا/رندا، شيرين/شرين
  const first = (w) => w.replace(/^ال/, "").replace(/(?<=.)[اي]/g, "");
  if (!a.length || !b.length || first(a[0]) !== first(b[0])) return 0;
  const pool = [...b];
  let hit = 0, exact = 0;
  for (const t of a) {
    let i = pool.indexOf(t);
    if (i >= 0) exact++; else i = pool.findIndex((p) => near(t, p));
    if (i >= 0) { hit++; pool.splice(i, 1); }
  }
  const short = Math.min(a.length, b.length);
  if (hit >= 2 && hit >= Math.min(short, 3)) return hit + exact * 0.01 + (hit === a.length ? 0.5 : 0);
  return 0;
}

/* ---------- الصفحات ---------- */
const TITLE = "تقرير مطابقة أعضاء هيئة التدريس والهيئة المعاونة بجداول التدريس مع استبيانات قياس رضا الطلاب";
const titleBlock = `<div class="title"><h1>${TITLE}</h1><h2>${TERM}</h2></div>`;
const ROLE_OF = (t) => (/^(أ\.?م\.?د|أ\.?د|د)$/.test(t) ? "هيئة تدريس" : /^(م|م\.م|أ)$/.test(t) ? "هيئة معاونة" : "—");

function levelPage(fac, prog, lv) {
  const rows = lv.rows;
  const found = rows.filter((r) => r.here).length, other = rows.filter((r) => !r.here && r.elsewhere).length;
  const missing = rows.length - found - other;
  const dense = rows.length + lv.extra.length > 22 ? " dense" : "";
  return page(`
    ${titleBlock}
    <p class="lead">${esc(fac.nameAr)} – برنامج ${esc(prog.nameAr)} – ${esc(lv.form.level)}:</p>
    <p>عدد أعضاء هيئة التدريس والهيئة المعاونة في جدول التدريس: <b>${rows.length}</b>، منهم <b>${found}</b> موجود في استبيان المستوى،
      ${other ? `و<b>${other}</b> موجود في استبيان مستوى آخر بنفس البرنامج، ` : ""}و<b>${missing}</b> غير موجود في الاستبيانات.
      وشارك في استبيان المستوى <b>${lv.responses}</b> طالب.</p>
    <table class="grid"><thead><tr><th class="no">م</th><th>الاسم (حسب الجدول)</th><th class="num">الصفة</th><th>المقرر</th><th class="num">في الاستبيان</th><th class="num">عدد الطلاب</th><th class="num">التقييم من 5</th><th class="num">نسبة الرضا</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr${r.here || r.elsewhere ? "" : ' class="miss"'}><td class="no">${i + 1}</td>
      <td class="name">${esc((r.title ? r.title + "/ " : "") + r.name)}${r.match && tokens(r.match.title).join(" ") !== tokens(r.name).join(" ") ? `<div class="alias">في الاستبيان: ${esc(r.match.title || r.match.name)}</div>` : ""}</td>
      <td class="num">${r.match ? (r.match.role === "doctor" ? "هيئة تدريس" : "هيئة معاونة") : ROLE_OF(r.title)}</td><td class="course"><div>${esc(r.course || "—")}</div></td>
      <td class="num b">${r.here ? "موجود" : r.elsewhere ? `موجود في ${esc(r.elsewhere.level)}` : "غير موجود"}</td>
      <td class="num">${r.match ? r.match.students : "—"}</td><td class="num">${r.match ? f2(mean(r.match.stats)) : "—"}</td><td class="num">${r.match ? fp(pct(r.match.stats)) : "—"}</td></tr>`).join("")}
    </tbody></table>
    ${lv.extra.length ? `<p class="lead">أعضاء في استبيان المستوى وغير موجودين في جدول التدريس (${lv.extra.length}):</p>
    <table class="grid"><thead><tr><th class="no">م</th><th>الاسم (حسب الاستبيان)</th><th>المقرر</th><th class="num">عدد الطلاب</th><th class="num">التقييم من 5</th><th class="num">نسبة الرضا</th></tr></thead><tbody>
    ${lv.extra.map((m, i) => `<tr><td class="no">${i + 1}</td><td class="name">${esc(m.title)}</td><td class="course"><div>${esc(m.courses.join("، ") || "—")}</div></td>
      <td class="num">${m.students}</td><td class="num">${f2(mean(m.stats))}</td><td class="num">${fp(pct(m.stats))}</td></tr>`).join("")}
    </tbody></table>` : ""}
    <p class="note">المطابقة بالاسم بعد توحيد طريقة الكتابة (الهمزات، ة/ه، ى/ي، "عبد ال")، ولازم الاسم الأول وجزء تاني على الأقل يتطابقوا.
      الصفوف المظللة = أعضاء في الجدول ومش موجودين في أي استبيان للبرنامج. التقييم من 5 = متوسط درجات الطلاب، ونسبة الرضا = التقييم ÷ 5 × 100.</p>
  `, "lvl" + dense);
}

function summaryPage(fac, prog, levels, note) {
  const all = levels.flatMap((l) => l.rows);
  const uniq = new Map(); all.forEach((r) => { const k = tokens(r.name).join(" "); const u = uniq.get(k) || { found: false }; u.found = u.found || !!(r.here || r.elsewhere); uniq.set(k, u); });
  const n = uniq.size, f = [...uniq.values()].filter((u) => u.found).length;
  return page(`
    ${titleBlock}
    <p>في إطار متابعة استبيانات قياس رضا الطلاب عن أداء أعضاء هيئة التدريس والهيئة المعاونة ببرنامج <b>${esc(prog.nameAr)}</b> بـ<b>${esc(fac.nameAr)}</b>،
      تمت مطابقة أسماء القائمين بالتدريس في جداول الفصل الدراسي الأول مع الأعضاء المُقيَّمين في الاستبيانات، وجاءت النتائج كالتالي:</p>
    <p class="lead">ملخص البرنامج</p>
    <p>عدد الأعضاء في جداول التدريس (بدون تكرار): <b>${n}</b>، منهم <b>${f}</b> موجود في الاستبيانات (<b>${n ? ((f / n) * 100).toFixed(1) : 0}%</b>)، و<b>${n - f}</b> غير موجود.</p>
    <table class="grid"><thead><tr><th>المستوى</th><th class="num">في الجدول</th><th class="num">موجود في استبيان المستوى</th><th class="num">موجود في مستوى آخر</th><th class="num">غير موجود</th><th class="num">في الاستبيان ومش في الجدول</th><th class="num">طلاب الاستبيان</th></tr></thead><tbody>
    ${levels.map((l) => { const h = l.rows.filter((r) => r.here).length, o = l.rows.filter((r) => !r.here && r.elsewhere).length;
      return `<tr><td class="name">${esc(l.form.level)}</td><td class="num">${l.rows.length}</td><td class="num">${h}</td><td class="num">${o}</td><td class="num b">${l.rows.length - h - o}</td><td class="num">${l.extra.length}</td><td class="num">${l.responses}</td></tr>`; }).join("")}
    </tbody></table>
    ${(() => { const miss = levels.flatMap((l) => l.rows.filter((r) => !r.here && !r.elsewhere).map((r) => ({ ...r, level: l.form.level })));
      return miss.length ? `<p class="lead">الأعضاء غير الموجودين في أي استبيان للبرنامج (${miss.length}):</p>
      <table class="grid"><thead><tr><th class="no">م</th><th>الاسم</th><th class="num">الصفة</th><th>المستوى</th><th>المقرر</th></tr></thead><tbody>
      ${miss.map((r, i) => `<tr><td class="no">${i + 1}</td><td class="name">${esc((r.title ? r.title + "/ " : "") + r.name)}</td><td class="num">${ROLE_OF(r.title)}</td><td>${esc(r.level)}</td><td class="course"><div>${esc(r.course || "—")}</div></td></tr>`).join("")}
      </tbody></table>` : `<p class="lead">كل أعضاء جداول التدريس موجودين في الاستبيانات.</p>`; })()}
    <p class="note">مصدر أسماء جداول التدريس: ${esc(note || "")}</p>
    <p class="note">تاريخ استخراج البيانات: ${new Date().toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" })}</p>
  `, "sum");
}

const EXTRA_CSS = `
table.grid tr.miss td { background: #dcdcdc; font-weight: 700; }
.alias { font-size: 7.5pt; font-weight: 400; color: #333; }
.sum table.grid { font-size: 10pt; } .sum table.grid th, .sum table.grid td { padding: .5mm 1.5mm; }
`;

(async () => {
  const browser = R.findBrowser();
  fs.mkdirSync(path.join(outDir, "html"), { recursive: true });
  for (const [progId, P] of Object.entries(ROSTER.programs)) {
    const fac = CFG.faculties.find((f) => f.programs.some((p) => p.id === progId));
    const prog = fac.programs.find((p) => p.id === progId);
    const forms = CFG.forms.filter((f) => f.programs.includes(progId) && (f.sheetUrl || f.dataUrl)).sort((a, b) => a.order - b.order);
    const sums = new Map();
    await Promise.all(forms.map(async (f) => sums.set(f.id, levelSummary(f, await loadAnalysis(f)))));
    // كل الأعضاء في استبيانات البرنامج
    const pool = forms.flatMap((f) => [...sums.get(f.id).doctors, ...sums.get(f.id).tas].map((m) => ({ ...m, formId: f.id, level: f.level, tok: tokens(m.title) })));

    const levels = [];
    for (const form of forms) {
      const list = P.levels[form.id];
      if (!list) continue;
      const S = sums.get(form.id);
      const used = new Set();
      const rows = list.map(([title, name, course]) => {
        // أسماء بديلة اتأكدنا منها (زي "هناء ضيف" = "هناء عبد المطلب")، من "aliases" في ملف الجداول
        const names = [name, ...((P.aliases || {})[name] || [])].map(tokens);
        const sc = (m) => Math.max(...names.map((tk) => score(tk, m.tok)));
        let best = null, bestScore = 0;
        for (const m of pool) {
          const s = sc(m) + (m.formId === form.id ? 0.25 : 0);
          if (s > bestScore) { best = m; bestScore = s; }
        }
        const r = { title, name, course };
        if (best && bestScore >= 2) {
          // لو العضو موجود في استبيان نفس المستوى، ناخده من هناك
          const sameLevel = pool.filter((m) => m.formId === form.id && sc(m) >= 2).sort((a, b) => sc(b) - sc(a))[0];
          const m = sameLevel || best;
          r.match = m;
          if (m.formId === form.id) { r.here = true; used.add(m); } else r.elsewhere = m;
        }
        return r;
      });
      const extra = [...S.doctors, ...S.tas].filter((m) => ![...used].some((u) => u.title === m.title && u.role === m.role));
      levels.push({ form, rows, extra, responses: S.responses });
    }
    if (!levels.length) continue;
    const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>مطابقة الجداول - ${esc(prog.nameAr)}</title>
      <style>${CSS}${EXTRA_CSS}</style></head><body>${header}
      ${summaryPage(fac, prog, levels, P.note)}${levels.map((l) => levelPage(fac, prog, l)).join("")}</body></html>`;
    const htmlPath = path.join(outDir, "html", `${fac.id}-${progId}.html`);
    const pdfPath = path.join(outDir, `مطابقة الجداول - ${fac.nameAr} - ${prog.nameAr}.pdf`);
    fs.writeFileSync(htmlPath, html);
    R.printPdf(browser, htmlPath, pdfPath);
    const rows = levels.flatMap((l) => l.rows);
    console.log(`✔ ${path.basename(pdfPath)} — ${rows.length} صف: ${rows.filter((r) => r.here).length} في المستوى، ${rows.filter((r) => !r.here && r.elsewhere).length} في مستوى آخر، ${rows.filter((r) => !r.here && !r.elsewhere).length} غير موجود`);
    for (const l of levels) for (const r of l.rows) if (!r.here) console.log(`    ${l.form.id}: ${r.name} → ${r.elsewhere ? "في " + r.elsewhere.level + " (" + r.elsewhere.title + ")" : "غير موجود"}`);
  }
})().catch((e) => { console.error("❌", e.stack || e.message); process.exit(1); });
