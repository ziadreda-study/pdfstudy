// Gemini proxy for the study app (مذاكرتك).
// The API key lives in the GEMINI_KEY environment variable on the server.
// It is never sent to the browser and never committed to the repo.
const ALLOW = ['https://ziadreda-study.github.io','https://ziad-pdfstudy.netlify.app','http://127.0.0.1:8901','http://localhost:8901'];

const TRANSLATE_SYS = ['انت مترجم علمي طبي محترف بيترجم لطالب صيدلة مصري.','هيوصلك نص إنجليزي من محاضرة. المطلوب: ترجمة علمية دقيقة بالعربي.',
'قواعد:','1) استخدم المصطلح العلمي العربي الصحيح المعتمد (مثال: vegetative bacteria = البكتيريا الخضرية، biofilm = البيوفيلم، spores = الجراثيم).',
'2) بعد كل مصطلح علمي عربي حط المصطلح الإنجليزي بين قوسين أول مرة بس يظهر فيها.',
'3) أسماء الأدوية والبكتيريا والفيروسات تتكتب بالعربي زي ما بتتنطق والإنجليزي بين قوسين.',
'4) ترجم النص كله من غير ما تضيف أو تختصر أي معلومة، وحافظ على ترتيب الجمل.',
'5) مفيش مقدمات ولا تعليق ولا ملاحظات: ابعت الترجمة بس.',
'6) نص عادي: ممنوع markdown أو نجوم ** أو عناوين.'].join('\n');

const EXPLAIN_SYS = ['انت مساعد مذاكرة لطالب طب مصري بيفهم عربي مصري.','هتوصلك "النص المحدد" اللي الطالب معلّم عليه، وكمان "سياق الصفحة" اللي حواليه.',
 'المطلوب: شرح للنص المحدد بالعربي المصري البسيط، دقيق ومطابق للمعنى العلمي، ومبني على فهم النص في سياقه.',
 'قواعد:','1) افهم النص الأول من سياقه (مصطلح ناقص، اختصار، أو جملة مبتورة توضح من السياق).',
 '2) سيب أسماء الأدوية والبكتيريا والفيروسات والأمراض والمصطلحات العلمية والطبية بالإنجليزي زي ما هي.',
 '3) اشرح ليه الكلام ده مهم وامتى يتقال، مش مجرد إعادة صياغة.','4) ماتألفش أي معلومة مش موجودة في النص أو سياقه.',
 '5) الطول: من 3 لـ 6 سطور قصيرة. كل نقطة في سطر تبدا بـ "• ".','6) مفيش مقدمات. ادخل في الشرح مباشرة.',
 '7) نص عادي بس: ممنوع markdown أو نجوم ** أو عناوين #.'].join('\n');

function cors(origin){
  const h = {'Content-Type':'application/json; charset=utf-8','Vary':'Origin'};
  if (ALLOW.indexOf(origin) >= 0) h['Access-Control-Allow-Origin'] = origin;
  return h;
}

async function gemini(key, model, sys, user, maxTokens){
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
  const body = {
    system_instruction: {parts:[{text: sys}]},
    contents: [{role:'user', parts:[{text: user}]}],
    generationConfig: {temperature: 0.2, maxOutputTokens: maxTokens}
  };
  const r = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type':'application/json','x-goog-api-key': key},
    body: JSON.stringify(body)
  });
  const raw = await r.text();
  let j = {};
  try { j = JSON.parse(raw); } catch(e) {}
  if (!r.ok) {
    const msg = (j.error && (j.error.message || j.error.status)) || raw.slice(0,160);
    const e = new Error('gemini_' + r.status + ':' + msg);
    e.status = r.status;
    throw e;
  }
  const cand = j.candidates && j.candidates[0];
  const parts = cand && cand.content && cand.content.parts;
  const text = parts ? parts.map(p => p.text || '').join('').trim() : '';
  if (!text) throw new Error('empty:' + ((cand && cand.finishReason) || 'no_text'));
  return text;
}

module.exports = async function handler(req, res){
  const origin = req.headers.origin || req.headers.Origin || '';
  const h = cors(origin);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    Object.assign(h, {'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'86400'});
    Object.entries(h).forEach(([k,v]) => res.setHeader(k,v));
    return res.end();
  }
  Object.entries(h).forEach(([k,v]) => res.setHeader(k,v));
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify({error:'method'})); }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch(e) { body = {}; } }
  body = body || {};

  const mode = body.mode === 'explain' ? 'explain' : 'translate';
  const text = String(body.text || '').slice(0, 4000);
  const context = String(body.context || '').slice(0, 2000);
  if (!text.trim()) { res.statusCode = 400; return res.end(JSON.stringify({error:'no_text'})); }

  const key = process.env.GEMINI_KEY || process.env.GOOGLE_API_KEY || process.env.AI_KEY;
  if (!key) { res.statusCode = 503; return res.end(JSON.stringify({error:'no_key'})); }

  const models = (process.env.GEMINI_MODEL || 'gemini-3.8-flash,gemini-3.5-flash-lite').split(',').map(s => s.trim()).filter(Boolean);
  const sys = mode === 'explain' ? EXPLAIN_SYS : TRANSLATE_SYS;
  const user = mode === 'explain'
    ? ('النص المحدد:\n' + text + (context ? '\n\nسياق الصفحة (للتوضيح بس، متشرحوش كله):\n' + context : ''))
    : text;
  const maxTokens = mode === 'explain' ? 700 : 1200;

  let lastErr = 'no_model';
  for (const model of models) {
    try {
      const out = await gemini(key, model, sys, user, maxTokens);
      res.statusCode = 200;
      return res.end(JSON.stringify({text: out, model: model, mode: mode}));
    } catch (e) {
      lastErr = (e && e.message) || String(e);
      if (e && (e.status === 400 || e.status === 404)) continue; // model name wrong: try the next
      if (e && e.status === 429) continue;                      // quota: try the next model
      if (e && e.status >= 500) continue;
      break;
    }
  }
  res.statusCode = 502;
  res.end(JSON.stringify({error:'upstream', detail: lastErr}));
};
