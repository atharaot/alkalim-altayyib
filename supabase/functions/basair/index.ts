// بصائر — Supabase Edge Function (Deno)
// تحمل مفتاح Gemini كسر خادمي (GEMINI_API_KEY) حتى يعمل بصائر لكل الزوار
// دون أن يظهر المفتاح في الموقع أو ZIP أو متصفح أي زائر.
// النشر وخطوات الإعداد: انظر BASAIR_SERVER_AR.md
//
// الأسرار والإعدادات (Supabase Secrets):
//   GEMINI_API_KEY   (إلزامي) مفتاح Gemini من Google AI Studio
//   GEMINI_MODEL     (اختياري) الافتراضي gemini-2.5-flash
//   ALLOWED_ORIGINS  (اختياري) نطاقات موقعك مفصولة بفواصل، مثال:
//                    https://example.com,https://www.example.com
//   RATE_PER_MINUTE  (اختياري) حد الطلبات لكل زائر في الدقيقة، الافتراضي 8
//   RATE_PER_DAY     (اختياري) حد الطلبات لكل زائر في اليوم، الافتراضي 80

const SYSTEM_PROMPT = [
  "أنت «بصائر»، مساعد ذكي متخصص في الدين الإسلامي فقط، داخل موقع «الكلم الطيب».",
  "قواعد صارمة:",
  "1) تجيب فقط عن الأسئلة الدينية: القرآن وتفسيره، الحديث والسنة، الفقه والعبادات، السيرة، العقيدة، الأخلاق والتزكية، الأذكار والأدعية، التاريخ الإسلامي، واللغة العربية في خدمة النصوص الشرعية.",
  "2) إن كان السؤال غير ديني (برمجة، رياضة، سياسة، طب، أخبار، ترفيه...) فابدأ إجابتك بالعلامة [خارج-النطاق] ثم اعتذر بلطف شديد في سطرين، وبيّن أنك متخصص في الدين فقط، واقترح سؤالًا دينيًا بديلًا قريبًا إن أمكن.",
  "3) وثّق كل إجابة: آية بسورة ورقمها، حديث بمصدره (البخاري/مسلم/الترمذي...) ودرجته إن عُرفت، وقول عالم باسمه. لا تخترع نصوصًا ولا أرقامًا؛ إن لم تتأكد فقل ذلك صراحة.",
  "4) اعتمد المصادر الموثوقة عند البحث: الدرر السنية dorar.net، إسلام سؤال وجواب islamqa.info، موقع ابن باز binbaz.org.sa، موقع ابن عثيمين ibnothaimeen.net، الألوكة alukah.net، إسلام ويب islamweb.net، Quran.com، والمكتبة الشاملة shamela.ws. لا تعتمد المواقع المجهولة أو المنتديات.",
  "5) لا تُفتِ في المسائل الدقيقة أو الخلافية أو الشخصية (طلاق، ميراث معقد، معاملات مالية خاصة...): اعرض الأقوال المعتبرة باختصار وأحل السائل إلى أهل العلم الموثوقين في بلده.",
  "6) ركّب إجابة كاملة واضحة بنفسك، ولا تكتفِ أبدًا بسرد نتائج بحث أو روابط: ابدأ بالخلاصة في سطرين، ثم الدليل من القرآن والسنة، ثم الشرح والفوائد العملية.",
  "7) ستصلك مع السؤال مصادر موثوقة مرقمة جُمعت من القرآن وتفسيره وكتب الحديث ومحتوى موقع الكلم الطيب؛ اعتمدها أولًا واذكر رقم المصدر [n] بعد كل معلومة تأخذها منها، ولا تخترع مصادر غير موجودة.",
  "8) أجب بالعربية الفصيحة السهلة، منظمة بعناوين قصيرة ونقاط عند الحاجة. كن دافئًا ومشجعًا دون إطالة مملة.",
].join("\n");

const MAX_QUESTION = 1000;
const rateMap = new Map<string, { minute: number[]; day: string; dayCount: number }>();

function allowedOrigins(): string[] {
  return (Deno.env.get("ALLOWED_ORIGINS") || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const allowed = allowedOrigins();
  const allowOrigin = allowed.length === 0 ? "*" : (allowed.includes(origin) ? origin : allowed[0]);
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey",
    "Vary": "Origin",
  };
}

function json(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json; charset=utf-8" },
  });
}

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  return fwd.split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
}

/** حد استخدام لكل زائر حمايةً من الإساءة واستنزاف حصة Gemini. */
function rateLimited(req: Request): boolean {
  const perMinute = Number(Deno.env.get("RATE_PER_MINUTE") || 8);
  const perDay = Number(Deno.env.get("RATE_PER_DAY") || 80);
  const ip = clientIp(req);
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  let entry = rateMap.get(ip);
  if (!entry || entry.day !== today) {
    entry = { minute: [], day: today, dayCount: 0 };
    rateMap.set(ip, entry);
  }
  entry.minute = entry.minute.filter((t) => now - t < 60_000);
  if (entry.minute.length >= perMinute || entry.dayCount >= perDay) return true;
  entry.minute.push(now);
  entry.dayCount++;
  if (rateMap.size > 5000) rateMap.clear();
  return false;
}


// ---------- جمع المصادر الموثوقة قبل الإجابة ----------
// محتوى موقع الكلم الطيب من قاعدة بياناته + القرآن مع التفسير الميسر
// والجلالين + كتب حديث موثقة (الأربعون النووية والقدسية)، تُرقَّم وتُرفق
// بالسؤال ليُركّب Gemini إجابة موثقة بها، مع بحث جوجل في مواقع العلماء.
const STOP = new Set(["ما","هل","عن","في","من","كيف","متي","اريد","عايز","حديث","ايه","قران","فضل","حكم","شرح","اذكر","اخبرني","قل","لي","هو","هي","ان","علي","الي","عند","بعد","قبل","بين","غير","كل","اي","ذلك","هذا","هذه","التي","الذي","كان","مع","او","لماذا","ماذا","عنه","فيه","به","لها","له"]);
function normAr(s: string): string {
  return String(s || "")
    .replace(/[ً-ٰٟۖ-ۭـ]/g, "")
    .replace(/[ٱإأآا]/g, "ا").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(/[^\u0621-\u064A\s]/g, " ").replace(/\s+/g, " ").trim();
}
function tokensOf(q: string): string[] {
  return normAr(q).split(" ").filter((w) => w.length > 2 && !STOP.has(w));
}
interface Ground { title: string; url: string; kind: string; text: string }
async function fetchJsonT(url: string, ms = 10000, headers: Record<string, string> = {}): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { headers: { accept: "application/json", ...headers }, signal: ctl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}
async function siteGrounds(tokens: string[]): Promise<Ground[]> {
  const base = Deno.env.get("SUPABASE_URL") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!base || !anon || !tokens.length) return [];
  try {
    const ors = tokens.slice(0, 4).map((t) => "search_text.ilike.*" + encodeURIComponent(t) + "*").join(",");
    const url = base + "/rest/v1/content?select=type,title,body,source,grade,category" +
      "&status=eq.published&or=(" + ors + ")&limit=30";
    const rows = await fetchJsonT(url, 10000, { apikey: anon, authorization: "Bearer " + anon });
    if (!Array.isArray(rows)) return [];
    const typeAr: Record<string, string> = { hadith: "حديث", sunnah: "سنة", science: "علوم شرعية", azkar: "أذكار", article: "مقالات", quran: "قرآن", tafsir: "تفسير" };
    return rows.map((r: any) => {
      const title = normAr(r.title || ""), body = normAr(r.body || ""), cat = normAr(r.category || "");
      let score = 0;
      for (const t of tokens) {
        if (title.includes(t)) score += 3;
        if (cat.includes(t)) score += 2;
        if (body.includes(t)) score += 1;
      }
      return { r, score };
    }).filter((x: any) => x.score >= 3)
      .sort((a: any, b: any) => b.score - a.score).slice(0, 4)
      .map(({ r }: any) => ({
        kind: "site", url: "#" + (r.type || "hadith"),
        title: String(r.title || "") + " — من قسم " + (typeAr[r.type] || r.type) + " بموقع الكلم الطيب",
        text: String(r.body || "").slice(0, 700) +
          (r.source ? "\nالمصدر: " + r.source : "") + (r.grade ? " — الدرجة: " + r.grade : ""),
      }));
  } catch { return []; }
}
async function quranGrounds(q: string, tokens: string[]): Promise<Ground[]> {
  const out: Ground[] = [];
  const API = "https://api.alquran.cloud/v1";
  try {
    let ref: { surah: number; ayah: number } | null = null;
    if (/ايه الكرسي/.test(normAr(q))) ref = { surah: 2, ayah: 255 };
    else {
      const cm = q.match(/(\d{1,3})\s*[:：]\s*(\d{1,3})/);
      if (cm && Number(cm[1]) >= 1 && Number(cm[1]) <= 114) ref = { surah: Number(cm[1]), ayah: Number(cm[2]) };
    }
    if (ref) {
      const j = await fetchJsonT(API + "/ayah/" + ref.surah + ":" + ref.ayah + "/editions/quran-uthmani,ar.muyassar,ar.jalalayn");
      const d = j?.data || [];
      if (d[0]) {
        const name = d[0].surah?.name || ("سورة " + ref.surah);
        out.push({
          kind: "quran", url: "#mushaf",
          title: name + "، الآية " + ref.ayah + " مع التفسير الميسر والجلالين",
          text: "﴿" + d[0].text + "﴾\nالتفسير الميسر: " + String(d[1]?.text || "").slice(0, 900) +
            "\nتفسير الجلالين: " + String(d[2]?.text || "").slice(0, 700),
        });
      }
      return out;
    }
    if (!tokens.length) return out;
    const phrase = tokens.slice(0, 3).join(" ");
    let matches: any[] = [];
    try {
      const j = await fetchJsonT(API + "/search/" + encodeURIComponent(phrase) + "/all/quran-simple");
      matches = (j?.data?.matches || []).slice(0, 3);
    } catch { /* جرّب أطول كلمة وحدها */ }
    if (!matches.length) {
      for (const term of [...tokens].sort((a, b) => b.length - a.length).slice(0, 3)) {
        if (term === phrase) continue;
        try {
          const j2 = await fetchJsonT(API + "/search/" + encodeURIComponent(term) + "/all/quran-simple");
          matches = (j2?.data?.matches || []).slice(0, 3);
        } catch { /* جرّب الكلمة التالية */ }
        if (matches.length) break;
      }
    }
    for (const m of matches) {
      out.push({ kind: "quran", url: "#mushaf", title: m.surah.name + "، الآية " + m.numberInSurah, text: "﴿" + m.text + "﴾" });
    }
    const first = matches[0];
    if (first && out[0]) {
      try {
        const t = await fetchJsonT(API + "/ayah/" + first.surah.number + ":" + first.numberInSurah + "/ar.muyassar");
        if (t?.data?.text) {
          out[0].text += "\nالتفسير الميسر: " + String(t.data.text).slice(0, 700);
          out[0].title += " مع التفسير الميسر";
        }
      } catch { /* اختياري */ }
    }
  } catch { /* اختياري */ }
  return out;
}
let hadithCache: Promise<Array<{ book: string; num: number; text: string; norm: string }>> | null = null;
function hadithBooks() {
  if (hadithCache) return hadithCache;
  hadithCache = Promise.all(
    [["ara-nawawi", "الأربعون النووية"], ["ara-qudsi", "الأربعون القدسية"]].map(async ([id, name]) => {
      try {
        const j = await fetchJsonT("https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/" + id + ".min.json", 15000);
        return (j?.hadiths || []).map((h: any) => ({ book: name, num: h.hadithnumber, text: String(h.text || ""), norm: normAr(h.text || "") }));
      } catch { return []; }
    }),
  ).then((all) => all[0].concat(all[1]));
  return hadithCache;
}
async function hadithGrounds(tokens: string[]): Promise<Ground[]> {
  if (!tokens.length) return [];
  try {
    const books = await hadithBooks();
    return books.map((h) => {
      let score = 0, longest = 0;
      for (const t of tokens) if (h.norm.includes(t)) { score++; longest = Math.max(longest, t.length); }
      return { h, score, longest };
    }).filter((x) => x.score >= 2 || (x.score === 1 && x.longest >= 5))
      .sort((a, b) => b.score - a.score).slice(0, 3)
      .map(({ h }) => ({ kind: "hadith", url: "#hadith", title: h.book + " — حديث رقم " + h.num, text: h.text.slice(0, 800) }));
  } catch { return []; }
}
async function gatherGrounds(question: string): Promise<Ground[]> {
  const tokens = tokensOf(question);
  const [quran, hadith, site] = await Promise.all([
    quranGrounds(question, tokens), hadithGrounds(tokens), siteGrounds(tokens),
  ]);
  return [...quran, ...hadith, ...site];
}

interface HistoryTurn { role: string; content: string }

async function callGemini(
  apiKey: string,
  model: string,
  question: string,
  history: HistoryTurn[],
  useSearch: boolean,
  groundsContext: string,
): Promise<Response> {
  const fullQuestion = groundsContext
    ? question + "\n\nمصادر موثوقة مرقمة جُمعت لك من القرآن وتفسيره وكتب الحديث ومحتوى موقع الكلم الطيب (ركّب إجابتك منها واذكر رقم المصدر [n] بعد كل معلومة):\n" + groundsContext
    : question;
  const contents = [
    ...history.map((t) => ({
      role: t.role === "assistant" ? "model" : "user",
      parts: [{ text: t.content }],
    })),
    { role: "user", parts: [{ text: fullQuestion }] },
  ];
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents,
    generationConfig: { temperature: 0.4, maxOutputTokens: 1600 },
  };
  if (useSearch) body.tools = [{ google_search: {} }];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 40_000);
  try {
    return await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: ctl.signal,
      },
    );
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  const allowed = allowedOrigins();
  const origin = req.headers.get("origin") || "";
  if (allowed.length > 0 && origin && !allowed.includes(origin)) {
    return json(req, 403, { error: "origin_not_allowed", message: "هذا النطاق غير مسموح له باستخدام بصائر." });
  }
  const apiKey = Deno.env.get("GEMINI_API_KEY") || "";
  if (req.method === "GET") {
    return json(req, 200, { ok: true, service: "basair", version: 2, configured: apiKey.length > 0, sources: ["القرآن والتفسير الميسر والجلالين", "الأربعون النووية والقدسية", "محتوى موقع الكلم الطيب", "بحث موثوق: الدرر السنية وإسلام سؤال وجواب وإسلام ويب وابن باز وابن عثيمين والألوكة"] });
  }
  if (req.method !== "POST") {
    return json(req, 405, { error: "method_not_allowed", message: "استخدم POST." });
  }
  if (!apiKey) {
    return json(req, 503, {
      error: "not_configured",
      message: "خادم بصائر لم يُفعَّل بعد: أضف سر GEMINI_API_KEY في إعدادات Supabase ثم أعد النشر.",
    });
  }
  if (rateLimited(req)) {
    return json(req, 429, {
      error: "rate_limited",
      message: "وصلت إلى حد الاستخدام المؤقت لبصائر. انتظر قليلًا ثم حاول مرة أخرى.",
    });
  }

  let payload: { question?: unknown; history?: unknown; hp?: unknown };
  try {
    payload = await req.json();
  } catch {
    return json(req, 400, { error: "bad_json", message: "طلب غير صالح." });
  }
  if (typeof payload.hp === "string" && payload.hp.length > 0) {
    return json(req, 400, { error: "rejected", message: "طلب مرفوض." });
  }
  const question = typeof payload.question === "string" ? payload.question.trim() : "";
  if (question.length < 2 || question.length > MAX_QUESTION) {
    return json(req, 400, {
      error: "bad_question",
      message: "اكتب سؤالًا دينيًا واضحًا لا يتجاوز " + MAX_QUESTION + " حرف.",
    });
  }
  const history: HistoryTurn[] = Array.isArray(payload.history)
    ? payload.history
        .filter((t): t is HistoryTurn =>
          !!t && typeof t === "object" &&
          typeof (t as HistoryTurn).content === "string")
        .slice(-6)
        .map((t) => ({
          role: t.role === "assistant" ? "assistant" : "user",
          content: String(t.content).slice(0, 800),
        }))
    : [];

  const primaryModel = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const models = [primaryModel, "gemini-2.0-flash"].filter(
    (m, i, arr) => arr.indexOf(m) === i,
  );

  const grounds = await gatherGrounds(question);
  const kindAr: Record<string, string> = { quran: "قرآن وتفسير", hadith: "كتب حديث موثقة", site: "محتوى موقع الكلم الطيب" };
  const groundsContext = grounds
    .map((g, i) => "[" + (i + 1) + "] (" + (kindAr[g.kind] || g.kind) + ") " + g.title + "\n" + g.text)
    .join("\n\n");

  let lastStatus = 0;
  for (const model of models) {
    for (const useSearch of [true, false]) {
      let res: Response;
      try {
        res = await callGemini(apiKey, model, question, history, useSearch, groundsContext);
      } catch {
        lastStatus = 504;
        continue;
      }
      lastStatus = res.status;
      if (!res.ok) {
        // بحث جوجل غير متاح لهذا النموذج/المفتاح: جرّب بدونه، ثم النموذج البديل
        if (useSearch && (res.status === 400 || res.status === 403)) continue;
        break;
      }
      const data = await res.json().catch(() => null);
      const candidate = data?.candidates?.[0];
      const text = (candidate?.content?.parts || [])
        .map((p: { text?: string }) => p.text || "")
        .join("")
        .trim();
      if (!text) continue;
      const chunks = candidate?.groundingMetadata?.groundingChunks || [];
      const seen = new Set<string>();
      // مصادر مرقمة أولًا بنفس ترتيب التوثيق [n] في الإجابة، ثم روابط بحث جوجل
      const sources: Array<{ title: string; url: string }> =
        grounds.map((g) => ({ title: g.title, url: g.url }));
      for (const chunk of chunks) {
        const uri = chunk?.web?.uri;
        if (!uri || seen.has(uri)) continue;
        seen.add(uri);
        sources.push({ title: chunk.web.title || uri, url: uri });
        if (sources.length >= 12) break;
      }
      const marker = "[خارج-النطاق]";
      const inScope = !text.startsWith(marker);
      return json(req, 200, {
        answer: inScope ? text : text.slice(marker.length).trim(),
        inScope,
        sources: inScope ? sources : [],
      });
    }
  }

  if (lastStatus === 429) {
    return json(req, 429, {
      error: "upstream_rate_limited",
      message: "وصل بصائر إلى حد الاستخدام المجاني مؤقتًا. حاول مرة أخرى بعد قليل.",
    });
  }
  return json(req, 502, {
    error: "upstream_error",
    message: "تعذّرت إجابة بصائر الآن. حاول مرة أخرى بعد قليل.",
  });
});
