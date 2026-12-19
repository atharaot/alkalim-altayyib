// بصائر — Supabase Edge Function (Deno) — الإصدار 6
// تحمل مفتاح Gemini كسر خادمي (GEMINI_API_KEY) حتى يعمل بصائر لكل الزوار
// دون أن يظهر المفتاح في الموقع أو ZIP أو متصفح أي زائر.
// تستدعي Gemini Interactions API الحالي (POST /v1/interactions)؛
// الواجهة القديمة generateContent لم تعد تعمل مع النماذج الحديثة.
// النشر وخطوات الإعداد: انظر BASAIR_SERVER_AR.md
//
// الأسرار والإعدادات (Supabase Secrets):
//   GEMINI_API_KEY   (إلزامي) مفتاح Gemini من Google AI Studio
//   GEMINI_MODEL     (اختياري) نموذج يُجرَّب أولًا إن ضُبط؛ وبدونه تبدأ
//                    السلسلة بأسرع نموذج مجاني gemini-4-hydrogen ثم
//                    gemini-3.5-flash-lite (حصته المجانية أعلى) ثم
//                    gemini-3.6-flash. عند حد الحصة ينتقل فورًا للتالي.
//   ENABLE_SEARCH    (اختياري) بحث جوجل المدمج متوقف افتراضيًا: حصته
//                    المجانية صفر، وكانت محاولته أولًا تؤخر كل رد عشرات
//                    الثواني قبل السقوط لبلا بحث. فعّله فقط بوضع القيمة 1
//                    إن صارت لبحث جوجل حصة على مفتاحك؛ وحينها أي خطأ في
//                    محاولة البحث يسقط لمحاولة بلا بحث بنفس النموذج.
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
  "9) الإيجاز افتراضيًا لسرعة الرد: خلاصة في سطرين، ثم الدليل الموثق، ثم فائدة عملية، في فقرات قصيرة. لا تُطل ولا تكرر ما لم يطلب السائل التفصيل صراحة.",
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
// بالسؤال ليُركّب Gemini إجابة موثقة بها سريعًا دون انتظار بحث جوجل.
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

/** ردود فورية محلية للتحيات والكلام القصير جدًا: لا نموذج ولا بحث،
 *  فيصل الرد في لحظته بدل انتظار توليد النموذج على كلمة «هلا». */
function quickReply(input: string): string | null {
  let n = normAr(input).replace(/(.)\1{2,}/g, "$1$1").replace(/\s+/g, " ").trim();
  n = n.replace(/^(يا\s+)?بصاير\s+/, "").replace(/\s+(يا\s+)?بصاير$/, "").trim();
  if (!n || n.split(" ").length > 7) return null;
  const invite = "اسألني عن آية وتفسيرها، أو حديث، أو ذكر، أو مسألة فقهية، وسأجيبك من مصادر موثوقة مع ذكر المصدر بإذن الله.";
  if (/^(السلام عليكم|سلام عليكم|السلام عليكم ورحمه الله|السلام عليكم ورحمه الله وبركاته|وعليكم السلام|وعليكم السلام ورحمه الله وبركاته)$/.test(n))
    return `وعليكم السلام ورحمة الله وبركاته، أهلًا بك في الكلم الطيب 🌿\n${invite}`;
  if (/^(هلا|هلا والله|يا هلا|اهلا|اهلا وسهلا|اهلين|مرحبا|مرحبا بك|هاي|هلو|سلام|صباح الخير|مساء الخير|صباح النور|مساء النور)$/.test(n))
    return `هلا وغلا، أهلًا بك في الكلم الطيب 🌿 أنا بصائر، مساعدك الديني.\n${invite}`;
  if (/^(كيف حالك|كيفك|اخبارك|عامل ايه|ازيك|شلونك|كيف الحال|طمني عنك)$/.test(n))
    return `الحمد لله، بخير ونعمة، وأسعد بخدمتك دائمًا 🌿\n${invite}`;
  if (/^(شكرا|شكرا لك|شكرا جزيلا|جزاك الله خيرا|جزاك الله خير|بارك الله فيك|تسلم|مشكور|الف شكر)$/.test(n))
    return "العفو، وجزاك الله خيرًا على حسن ظنك 🌿 سعيد أني نفعك، واسألني متى شئت.";
  if (/^(مع السلامه|الي اللقاء|باي|وداعا|تصبح علي خير|تصبحون علي خير|في امان الله)$/.test(n))
    return "في أمان الله وحفظه 🌿 أستودعك الله الذي لا تضيع ودائعه، وعد إليّ متى شئت.";
  if (/^(من انت|انت مين|ما اسمك|اسمك ايه|عرف بنفسك|ماذا تفعل|ماذا تستطيع|كيف تساعدني|ما هي قدراتك|ايه اللي تقدر تعمله)$/.test(n))
    return `أنا «بصائر»، مساعد الكلم الطيب الذكي، متخصص في الدين الإسلامي فقط.\n${invite}\nوليس هذا فقط: في الموقع مصحف وتسميع صوتي واختبارات حفظ وأذان تلقائي وأذكار بعدّاد.`;
  if (/^(امين|امين يا رب|ما شاء الله|سبحان الله|الحمد لله|الله اكبر|استغفر الله|لا اله الا الله|صلي الله عليه وسلم|عليه الصلاه والسلام)$/.test(n))
    return `تقبّل الله منا ومنك 🌿\n${invite}`;
  if (/^(تمام|حسنا|طيب|ماشي|اوك|اوكي|نعم|ايوه|اه|حاضر|جميل|رائع|ممتاز|احسنت)$/.test(n))
    return `سعيد أن الأمر ناسبك 🌿\n${invite}`;
  return null;
}

/** سؤال بسيط قصير: مصادر أقل وإخراج أقصر ليبدأ الرد أسرع. */
function isSimpleQuestion(input: string): boolean {
  const n = normAr(input);
  if (/(حكم|حلال|حرام|طلاق|ميراث|فتوي|يجوز|خلاف|مذهب|معامله|ربا)/.test(n)) return false;
  return n.split(" ").filter(Boolean).length <= 6 || input.trim().length <= 45;
}

interface Ground { title: string; url: string; kind: string; text: string }
async function fetchJsonT(url: string, ms = 7000, headers: Record<string, string> = {}): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { headers: { accept: "application/json", ...headers }, signal: ctl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}
async function siteGrounds(tokens: string[], simple = false): Promise<Ground[]> {
  const base = Deno.env.get("SUPABASE_URL") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!base || !anon || !tokens.length) return [];
  try {
    const ors = tokens.slice(0, 4).map((t) => "search_text.ilike.*" + encodeURIComponent(t) + "*").join(",");
    const url = base + "/rest/v1/content?select=type,title,body,source,grade,category" +
      "&status=eq.published&or=(" + ors + ")&limit=20";
    const rows = await fetchJsonT(url, 2800, { apikey: anon, authorization: "Bearer " + anon });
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
      .sort((a: any, b: any) => b.score - a.score).slice(0, 2)
      .map(({ r }: any) => ({
        kind: "site", url: "#" + (r.type || "hadith"),
        title: String(r.title || "") + " — من قسم " + (typeAr[r.type] || r.type) + " بموقع الكلم الطيب",
        text: String(r.body || "").slice(0, simple ? 220 : 300) +
          (r.source ? "\nالمصدر: " + r.source : "") + (r.grade ? " — الدرجة: " + r.grade : ""),
      }));
  } catch { return []; }
}
async function quranGrounds(q: string, tokens: string[], simple = false): Promise<Ground[]> {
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
      const j = await fetchJsonT(API + "/ayah/" + ref.surah + ":" + ref.ayah + "/editions/quran-uthmani,ar.muyassar,ar.jalalayn", 2800);
      const d = j?.data || [];
      if (d[0]) {
        const name = d[0].surah?.name || ("سورة " + ref.surah);
        out.push({
          kind: "quran", url: "#mushaf",
          title: name + "، الآية " + ref.ayah + " مع التفسير الميسر والجلالين",
          text: "﴿" + d[0].text + "﴾\nالتفسير الميسر: " + String(d[1]?.text || "").slice(0, simple ? 300 : 400) +
            "\nتفسير الجلالين: " + String(d[2]?.text || "").slice(0, simple ? 200 : 300),
        });
      }
      return out;
    }
    if (!tokens.length) return out;
    const phrase = tokens.slice(0, 3).join(" ");
    let matches: any[] = [];
    try {
      const j = await fetchJsonT(API + "/search/" + encodeURIComponent(phrase) + "/all/quran-simple", 2800);
      matches = (j?.data?.matches || []).slice(0, 2);
    } catch { /* جرّب أطول كلمة وحدها */ }
    if (!matches.length) {
      for (const term of [...tokens].sort((a, b) => b.length - a.length).slice(0, simple ? 1 : 2)) {
        if (term === phrase) continue;
        try {
          const j2 = await fetchJsonT(API + "/search/" + encodeURIComponent(term) + "/all/quran-simple", 2800);
          matches = (j2?.data?.matches || []).slice(0, 2);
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
        const t = await fetchJsonT(API + "/ayah/" + first.surah.number + ":" + first.numberInSurah + "/ar.muyassar", 2800);
        if (t?.data?.text) {
          out[0].text += "\nالتفسير الميسر: " + String(t.data.text).slice(0, simple ? 220 : 300);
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
        const j = await fetchJsonT("https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/" + id + ".min.json", 4000);
        return (j?.hadiths || []).map((h: any) => ({ book: name, num: h.hadithnumber, text: String(h.text || ""), norm: normAr(h.text || "") }));
      } catch { return []; }
    }),
  ).then((all) => all[0].concat(all[1]));
  return hadithCache;
}
async function hadithGrounds(tokens: string[], simple = false): Promise<Ground[]> {
  if (!tokens.length) return [];
  try {
    const books = await hadithBooks();
    return books.map((h) => {
      let score = 0, longest = 0;
      for (const t of tokens) if (h.norm.includes(t)) { score++; longest = Math.max(longest, t.length); }
      return { h, score, longest };
    }).filter((x) => x.score >= 2 || (x.score === 1 && x.longest >= 5))
      .sort((a, b) => b.score - a.score).slice(0, 2)
      .map(({ h }) => ({ kind: "hadith", url: "#hadith", title: h.book + " — حديث رقم " + h.num, text: h.text.slice(0, simple ? 260 : 350) }));
  } catch { return []; }
}
async function gatherGrounds(question: string, simple = false): Promise<Ground[]> {
  const tokens = tokensOf(question);
  // كل المصادر بالتوازي وبمهلة قصيرة: مصدر بطيء يُتخطى ولا يؤخر بدء الرد
  const deadline = (p: Promise<Ground[]>) => Promise.race([
    p.catch(() => [] as Ground[]),
    new Promise<Ground[]>((resolve) => setTimeout(() => resolve([]), 3000)),
  ]);
  const [quran, hadith, site] = await Promise.all([
    deadline(quranGrounds(question, tokens, simple)),
    deadline(hadithGrounds(tokens, simple)),
    deadline(siteGrounds(tokens, simple)),
  ]);
  return [...quran, ...hadith, ...site].slice(0, simple ? 5 : 6);
}

interface HistoryTurn { role: string; content: string }

interface GeminiAttempt { useSearch: boolean; fullConfig: boolean }

/** استدعاء Gemini Interactions API الحالي (v1) بمفتاح الخادم فقط. */
async function callGemini(
  apiKey: string,
  model: string,
  question: string,
  history: HistoryTurn[],
  attempt: GeminiAttempt,
  groundsContext: string,
  opts: { stream?: boolean; maxTokens?: number } = {},
): Promise<Response> {
  const fullQuestion = groundsContext
    ? question + "\n\nمصادر موثوقة مرقمة جُمعت لك من القرآن وتفسيره وكتب الحديث ومحتوى موقع الكلم الطيب (ركّب إجابتك منها واذكر رقم المصدر [n] بعد كل معلومة):\n" + groundsContext
    : question;
  const input = [
    ...history.map((t) => ({
      type: t.role === "assistant" ? "model_output" : "user_input",
      content: [{ type: "text", text: t.content }],
    })),
    { type: "user_input", content: [{ type: "text", text: fullQuestion }] },
  ];
  const body: Record<string, unknown> = {
    model,
    input,
    system_instruction: SYSTEM_PROMPT,
    // لا نخزن المحادثة على خادم جوجل؛ التاريخ يصل مع كل طلب من الموقع.
    store: false,
    // بث تدريجي: يبدأ نص الرد في الظهور خلال ثوانٍ بدل انتظار اكتماله
    stream: opts.stream === true,
    generation_config: attempt.fullConfig
      ? { max_output_tokens: opts.maxTokens || 600, thinking_level: "minimal" }
      : { max_output_tokens: opts.maxTokens || 600 },
  };
  if (attempt.useSearch) body.tools = [{ type: "google_search" }];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45_000);
  try {
    return await fetch("https://generativelanguage.googleapis.com/v1/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** نص الإجابة وروابط بحث جوجل من خطوات model_output في رد Interactions. */
function parseInteraction(data: any): { text: string; citations: Array<{ title: string; url: string }> } {
  const citations: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  let text = "";
  for (const step of Array.isArray(data?.steps) ? data.steps : []) {
    if (step?.type !== "model_output") continue;
    for (const block of Array.isArray(step.content) ? step.content : []) {
      if (block?.type !== "text") continue;
      text += String(block.text || "");
      for (const ann of Array.isArray(block.annotations) ? block.annotations : []) {
        const url = typeof ann?.url === "string" ? ann.url : "";
        if (ann?.type !== "url_citation" || !url || seen.has(url)) continue;
        seen.add(url);
        citations.push({ title: String(ann.title || url), url });
      }
    }
  }
  if (!text.trim() && typeof data?.output_text === "string") text = data.output_text;
  return { text: text.trim(), citations };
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
  const configuredModel = (Deno.env.get("GEMINI_MODEL") || "")
    .trim().replace(/^models\//, "");
  // أسرع نموذج مجاني أولًا ليبدأ الرد خلال ثوانٍ، ثم lite الأعلى حصة،
  // ثم flash. نموذج السر إن ضُبط يتقدمهم. عند 429 انتقال فوري للتالي.
  const modelChain = [configuredModel, "gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.6-flash"]
    .filter((m, i, arr) => m && arr.indexOf(m) === i);
  const primaryModel = modelChain[0];
  // بحث جوجل متوقف افتراضيًا (حصة مجانية صفر وبطء شديد قبل الفشل)؛
  // يُفعَّل فقط بسر ENABLE_SEARCH=1 إن توفرت له حصة على المفتاح.
  const searchEnabled = (Deno.env.get("ENABLE_SEARCH") || "").trim() === "1";
  if (req.method === "GET") {
    return json(req, 200, { ok: true, service: "basair", version: 6, configured: apiKey.length > 0, model: primaryModel, models: modelChain, search: searchEnabled, stream: true, quick: true, api: "gemini-interactions-v1", sources: ["القرآن والتفسير الميسر والجلالين", "الأربعون النووية والقدسية", "محتوى موقع الكلم الطيب"] });
  }
  if (req.method !== "POST") {
    return json(req, 405, { error: "method_not_allowed", message: "استخدم POST." });
  }

  let payload: { question?: unknown; history?: unknown; hp?: unknown; stream?: unknown };
  try {
    payload = await req.json();
  } catch {
    return json(req, 400, { error: "bad_json", message: "طلب غير صالح." });
  }
  if (typeof payload.hp === "string" && payload.hp.length > 0) {
    return json(req, 400, { error: "rejected", message: "طلب مرفوض." });
  }
  const question = typeof payload.question === "string" ? payload.question.trim() : "";
  if (question.length < 1 || question.length > MAX_QUESTION) {
    return json(req, 400, {
      error: "bad_question",
      message: "اكتب سؤالًا دينيًا واضحًا لا يتجاوز " + MAX_QUESTION + " حرف.",
    });
  }
  // التحيات والكلام القصير جدًا: رد فوري محلي دون نموذج أو حد استخدام،
  // فلا ينتظر من قال «هلا» توليد النموذج أبدًا.
  const quick = quickReply(question);
  if (quick) {
    return json(req, 200, { answer: quick, inScope: true, sources: [], quick: true });
  }
  if (question.length < 2) {
    return json(req, 400, {
      error: "bad_question",
      message: "اكتب سؤالًا دينيًا واضحًا لا يتجاوز " + MAX_QUESTION + " حرف.",
    });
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
  const history: HistoryTurn[] = Array.isArray(payload.history)
    ? payload.history
        .filter((t): t is HistoryTurn =>
          !!t && typeof t === "object" &&
          typeof (t as HistoryTurn).content === "string")
        .slice(-4)
        .map((t) => ({
          role: t.role === "assistant" ? "assistant" : "user",
          content: String(t.content).slice(0, 400),
        }))
    : [];
  const simple = isSimpleQuestion(question);
  const maxTokens = simple ? 400 : 600;

  const grounds = await gatherGrounds(question, simple);
  const kindAr: Record<string, string> = { quran: "قرآن وتفسير", hadith: "كتب حديث موثقة", site: "محتوى موقع الكلم الطيب" };
  const groundsContext = grounds
    .map((g, i) => "[" + (i + 1) + "] (" + (kindAr[g.kind] || g.kind) + ") " + g.title + "\n" + g.text)
    .join("\n\n");
  const groundSources = grounds.map((g) => ({ title: g.title, url: g.url }));

  // محاولات لكل نموذج: بلا بحث مباشرة (حصته المجانية صفر)، وإعدادات
  // دنيا عند خطأ إعدادات فقط؛ عند 429 أو عطل خادم انتقال فوري للنموذج
  // التالي دون إضاعة وقت. البحث لا يُجرَّب إلا بسر ENABLE_SEARCH=1.
  const attempts: GeminiAttempt[] = searchEnabled
    ? [
        { useSearch: true, fullConfig: true },
        { useSearch: false, fullConfig: true },
        { useSearch: false, fullConfig: false },
      ]
    : [
        { useSearch: false, fullConfig: true },
        { useSearch: false, fullConfig: false },
      ];

  /* ===== بث تدريجي SSE: يبدأ نص الرد في الظهور خلال ثوانٍ ===== */
  if (payload.stream === true) {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (obj: unknown) => {
          try { controller.enqueue(enc.encode("data: " + JSON.stringify(obj) + "\n\n")); } catch { /* أغلق العميل */ }
        };
        try {
          send({ type: "sources", sources: groundSources });
          let lastStatus = 0;
          let sentAny = false;
          let finalText = "";
          let inScope = true;
          outer:
          for (const model of modelChain) {
            for (const attempt of attempts) {
              let res: Response;
              try {
                res = await callGemini(apiKey, model, question, history, attempt, groundsContext, { stream: true, maxTokens });
              } catch {
                lastStatus = 504;
                if (attempt.useSearch) continue;
                break; // عطل اتصال: النموذج التالي فورًا
              }
              lastStatus = res.status;
              if (!res.ok || !res.body) {
                await res.text().catch(() => "");
                if (attempt.useSearch) continue;
                if (res.status === 400 && attempt.fullConfig) continue; // إعدادات دنيا
                break; // 429/5xx: النموذج التالي فورًا
              }
              const reader = res.body.getReader();
              const decoder = new TextDecoder();
              let buf = "";
              let hold = "";
              let markerChecked = false;
              const marker = "[خارج-النطاق]";
              const emit = (text: string) => {
                if (!text) return;
                sentAny = true;
                finalText += text;
                send({ type: "delta", text });
              };
              const feed = (text: string) => {
                if (markerChecked) { emit(text); return; }
                hold += text;
                if (hold.length < marker.length + 2) return;
                markerChecked = true;
                if (hold.startsWith(marker)) {
                  inScope = false;
                  emit(hold.slice(marker.length).trimStart());
                } else emit(hold);
                hold = "";
              };
              try {
                for (;;) {
                  const chunk = await reader.read();
                  if (chunk.done) break;
                  buf += decoder.decode(chunk.value, { stream: true });
                  const lines = buf.split("\n");
                  buf = lines.pop() || "";
                  for (const line of lines) {
                    if (!line.startsWith("data:")) continue;
                    const data = line.slice(5).trim();
                    if (!data || data === "[DONE]") continue;
                    let ev: any = null;
                    try { ev = JSON.parse(data); } catch { continue; }
                    if (ev?.event_type === "step.delta" && ev?.delta?.type === "text" && ev?.delta?.text) {
                      feed(String(ev.delta.text));
                    }
                  }
                }
              } catch { /* انقطع البث: ما وصل يُعرض كما هو */ }
              if (!markerChecked && hold) {
                markerChecked = true;
                if (hold.startsWith(marker)) {
                  inScope = false;
                  emit(hold.slice(marker.length).trim());
                } else emit(hold);
                hold = "";
              }
              if (sentAny) break outer;
              // لم يصل نص: جرّب المحاولة/النموذج التالي
              if (!attempt.fullConfig) break;
            }
          }
          if (sentAny) {
            send({ type: "done", answer: finalText, inScope, sources: inScope ? groundSources : [] });
          } else if (lastStatus === 429) {
            send({ type: "error", error: "upstream_rate_limited", message: "وصل بصائر إلى حد الاستخدام المجاني مؤقتًا. حاول مرة أخرى بعد قليل." });
          } else {
            send({ type: "error", error: "upstream_error", upstream_status: lastStatus, message: "تعذّرت إجابة بصائر الآن. حاول مرة أخرى بعد قليل." });
          }
        } catch {
          send({ type: "error", error: "upstream_error", message: "تعذّرت إجابة بصائر الآن. حاول مرة أخرى بعد قليل." });
        } finally {
          try { controller.close(); } catch { /* مغلق */ }
        }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders(req),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
      },
    });
  }

  /* ===== رد JSON عادي (توافق مع أي عميل قديم) ===== */
  let lastStatus = 0;
  let lastUpstreamMessage = "";
  for (const model of modelChain) {
    for (const attempt of attempts) {
      let res: Response;
      try {
        res = await callGemini(apiKey, model, question, history, attempt, groundsContext, { maxTokens });
      } catch {
        lastStatus = 504;
        if (attempt.useSearch) continue;
        break;
      }
      lastStatus = res.status;
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        const upstream = errData?.error?.message || errData?.message || "";
        if (typeof upstream === "string" && upstream) {
          lastUpstreamMessage = upstream.replace(/\s+/g, " ").slice(0, 240);
        }
        if (attempt.useSearch) continue;
        if (res.status === 400 && attempt.fullConfig) continue;
        break; // 429/5xx: النموذج التالي فورًا
      }
      const data = await res.json().catch(() => null);
      const { text, citations } = parseInteraction(data);
      if (!text) {
        if (attempt.fullConfig) continue;
        break;
      }
      const sources = [...groundSources];
      for (const citation of citations) {
        if (sources.length >= 8) break;
        if (!sources.some((src) => src.url === citation.url)) sources.push(citation);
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
    upstream_status: lastStatus,
    upstream_message: lastUpstreamMessage,
    message: "تعذّرت إجابة بصائر الآن. حاول مرة أخرى بعد قليل.",
  });
});
