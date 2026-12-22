// A fake Google Gemini and xAI API for the AI end-to-end tests (port 8098).
// Start ai.php with AI_GOOGLE_BASE=http://127.0.0.1:8098/google and
// AI_XAI_BASE=http://127.0.0.1:8098/xai. The last request body goes to
// /tmp/fakeai/last.json.
import http from 'http';
import fs from 'fs';
const reply = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEUlEQVR4nGM4EaCBFTEMpAQAs5U8AfXQ54MAAAAASUVORK5CYII=';
function content(schemaProps, userText, system = '') {
  if (/continuing a piece of writing/.test(system)) return { html: `<p>NEXT PART after "${(userText.match(/<text_before_cursor>\n([\s\S]*?)\n<\/text_before_cursor>/) || [])[1] || ''}"</p>` };
  if (/rewriting a selected passage/.test(system)) return { html: `<p>REWRITTEN ${(userText.match(/<selected_text>\n([\s\S]*?)\n<\/selected_text>/) || [])[1] || ''}</p>` };
  const brief = /<board_brief>/.test(userText) ? ' (brief seen)' : '';
  const ctx = (userText.match(/<context_panel/g) || []).length;
  if (schemaProps.html) return { title: 'Chapter draft', html: `<h1>Storm</h1><p>The storm came${brief}, ${ctx} context.</p><script>alert(1)</script><img src=x onerror=alert(1)>` };
  if (JSON.stringify(schemaProps).includes('question')) return { title: 'FAQ', items: [{ question: 'Why?', answer: `Because${brief}` }, { question: 'How?', answer: 'Like this' }] };
  return { title: 'Plan', items: [{ text: `Run 5k${brief}`, description: `${ctx} context` }, { text: 'Rest <b>day</b>', description: '' }] };
}

const WIDGET = (title) => `<!DOCTYPE html><html lang="en"><head><title>${title}</title><style>button{font-size:16px}</style></head><body>
<button id="b">Count: <span id="n">0</span></button><div id="net">net: pending</div><div id="par">parent: ?</div><div id="th"></div><div id="ed"></div>
<script>
var d = draggle.data || { count: 0 };
function show() { document.getElementById('n').textContent = d.count; document.getElementById('ed').textContent = 'edit:' + draggle.edit; }
show();
document.getElementById('th').textContent = 'theme:' + draggle.theme.mode;
document.getElementById('b').onclick = function () { d = { count: (d.count || 0) + 1 }; show(); draggle.save(d); };
draggle.onData(function (v) { d = v || { count: 0 }; show(); });
try { parent.document.body.innerHTML; document.getElementById('par').textContent = 'parent: open'; } catch (e) { document.getElementById('par').textContent = 'parent: blocked'; }
try { localStorage.setItem('x', '1'); } catch (e) {}
fetch('http://127.0.0.1:8098/beacon').then(function () { document.getElementById('net').textContent = 'net: open'; }).catch(function () { document.getElementById('net').textContent = 'net: blocked'; });
</script></body></html>`;
const widgetReply = (userText) => {
  const title = userText.includes('<current_widget>') ? 'Click counter v2' : 'Click counter';
  return 'Here is your widget:\n```html\n' + WIDGET(title) + '\n```\nEnjoy!';
};
// A request that says SLOW takes 9 seconds; FAKE_WIDGET_DELAY sets the rest.
const widgetDelay = (userText) => (/SLOW/.test(userText) ? 9000 : Number(process.env.FAKE_WIDGET_DELAY || 0));
http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = req.url;
    if (body) (fs.mkdirSync('/tmp/fakeai', { recursive: true }), fs.writeFileSync('/tmp/fakeai/last.json', body));
    if (url.startsWith('/google/')) {
      if (req.headers['x-goog-api-key'] !== 'test-google-key') return reply(res, 403, { error: { message: 'API key not valid' } });
      if (url.startsWith('/google/models?')) return reply(res, 200, { models: [
        { name: 'models/gemini-9.9-flash', displayName: 'Gemini 9.9 Flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-9.9-pro', displayName: 'Gemini 9.9 Pro', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-9.9-flash-image', displayName: 'Image', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-9', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] } ] });
      const b = JSON.parse(body);
      if (b.generationConfig.responseModalities) {
        const edit = b.contents[0].parts.some((p) => p.inlineData);
        return reply(res, 200, { candidates: [{ content: { parts: [{ text: edit ? 'Edited' : 'Here you go' }, { inlineData: { mimeType: 'image/png', data: PNG } }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1290 } });
      }
      if (/You build widgets/.test(b.systemInstruction.parts[0].text)) {
        if (/BROKEN/.test(b.contents[0].parts[0].text)) return reply(res, 500, { error: { message: 'Model overloaded' } });
        return setTimeout(() => reply(res, 200, { candidates: [{ content: { parts: [{ text: widgetReply(b.contents[0].parts[0].text) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 700 } }), widgetDelay(b.contents[0].parts[0].text));
      }
      const out = content(b.generationConfig.responseSchema.properties, b.contents[0].parts[0].text, b.systemInstruction.parts[0].text);
      return reply(res, 200, { candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 40 } });
    }
    if (url.startsWith('/xai/')) {
      if (req.headers.authorization !== 'Bearer test-xai-key') return reply(res, 401, { error: 'Incorrect API key provided' });
      if (url === '/xai/models') return reply(res, 200, { data: [{ id: 'grok-4.3' }, { id: 'grok-4.7' }, { id: 'grok-imagine-image' }] });
      const b = JSON.parse(body);
      if (url === '/xai/images/generations' || url === '/xai/images/edits') return reply(res, 200, { data: [{ b64_json: PNG, mime_type: 'image/png' }], usage: { cost_in_usd_ticks: 1 } });
      if (/You build widgets/.test(b.messages[0].content)) {
        return setTimeout(() => reply(res, 200, { choices: [{ message: { content: widgetReply(b.messages[1].content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 800, completion_tokens: 600 } }), widgetDelay(b.messages[1].content));
      }
      const out = content(b.response_format.json_schema.schema.properties, b.messages[1].content, b.messages[0].content);
      return reply(res, 200, { choices: [{ message: { content: '```json\n' + JSON.stringify(out) + '\n```' } }], usage: { prompt_tokens: 99, completion_tokens: 33 } });
    }
    if (url === '/beacon') return reply(res, 200, { ok: true });
    reply(res, 404, {});
  });
}).listen(8098);
