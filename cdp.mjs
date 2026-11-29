// 极简 Chrome DevTools Protocol 客户端（零依赖，Node 18+）
// 用法: node cdp.mjs <port> <command> [args...] [--port N]
//   commands: list | scan | fill <answers.json> | probe | version
//   端口优先级: --port N > 位置参数 <port> > 环境变量 EDGELINK_PORT > 9222
import fs from 'node:fs';
import net from 'node:net';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

// 注意: PORT/CMD 必须在 main() 内部解析。
// 因为本模块既可直接运行也可被 import 后调用 main()，顶层解析会读到过期的 process.argv。
let PORT = '9222';
let CMD = 'list';
let FILTER = undefined;

function parseArgs() {
  const argv = process.argv.slice(2);
  let portFromFlag = null;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') {
      portFromFlag = argv[++i];
      continue;
    }
    if (a.startsWith('--port=')) {
      portFromFlag = a.slice('--port='.length);
      continue;
    }
    positional.push(a);
  }
  // 位置参数形式: <port> <command> [jsonOrFilter] [filter]
  let port = portFromFlag || process.env.EDGELINK_PORT || null;
  let cmd, rest;
  if (!port) {
    port = positional[0] || '9222';
    cmd = positional[1] || 'list';
    rest = positional.slice(2);
  } else {
    cmd = positional[0] || 'list';
    rest = positional.slice(1);
  }
  return { port: String(port), cmd, rest };
}

async function httpJson(path) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${PORT}${path}`);
  } catch (e) {
    if (e && (e.cause?.code === 'ECONNREFUSED' || String(e.message).includes('fetch failed'))) {
      throw new Error(
        `连不上调试端口 ${PORT}。\n` +
          `  原因: 没有以调试模式启动的 Edge 在监听这个端口。\n` +
          `  解决: 双击 run.cmd, 或手动执行\n` +
          `        & "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --remote-debugging-port=${PORT} --user-data-dir="{{REPO_DIR}}/edge-profile"`
      );
    }
    throw e;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
  return res.json();
}

// ---- 最小 WebSocket 客户端 ----
class WS {
  constructor(url) {
    const u = new URL(url);
    this.url = url;
    this.host = u.hostname;
    this.port = u.port || 80;
    this.path = u.pathname + (u.search || '');
    this.buf = Buffer.alloc(0);
    this.handlers = new Map();
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const sock = net.connect(this.port, this.host, () => {
        sock.write(
          `GET ${this.path} HTTP/1.1\r\n` +
            `Host: ${this.host}:${this.port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n` +
            `Origin: http://127.0.0.1\r\n` +
            `\r\n`
        );
      });
      this.sock = sock;
      let handshakeDone = false;
      let acc = Buffer.alloc(0);

      sock.on('data', (d) => {
        acc = Buffer.concat([acc, d]);
        if (!handshakeDone) {
          const i = acc.indexOf('\r\n\r\n');
          if (i < 0) return;
          const head = acc.subarray(0, i).toString('latin1');
          if (!/^HTTP\/1\.1 101/.test(head)) {
            return reject(new Error('WebSocket 握手失败: ' + head.split('\r\n')[0]));
          }
          handshakeDone = true;
          acc = acc.subarray(i + 4);
          this.buf = acc;
          resolve();
          this._drain();
        } else {
          this.buf = Buffer.concat([this.buf, d]);
          this._drain();
        }
      });
      sock.on('error', reject);
    });
  }

  _drain() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = Number(b.readBigUInt64BE(2));
        off = 10;
      }
      if (b.length < off + len) return;
      const payload = b.subarray(off, off + len);
      this.buf = b.subarray(off + len);
      if (op === 0x1) this._onText(payload.toString('utf8'));
      else if (op === 0x8) this.sock.end();
      else if (op === 0x9) this._frame(0xa, payload);
    }
  }

  _onText(txt) {
    let msg;
    try {
      msg = JSON.parse(txt);
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      this.events.push(msg);
    }
  }

  _frame(op, data) {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | op;
    const mask = crypto.randomBytes(4);
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
    this.sock.write(Buffer.concat([header, mask, masked]));
  }

  send(method, params = {}) {
    const id = this.nextId++;
    const text = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._frame(0x1, text);
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`超时: ${method}`));
        }
      }, 30000);
    });
  }

  close() {
    try {
      this.sock.end();
    } catch {}
  }
}

// ---- 工具函数 ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalExpr(ws, expression, awaitPromise = false) {
  const r = await ws.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    throw new Error('页面执行出错: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails));
  }
  return r.result.value;
}

const SCAN_FN = `(() => {
  const out = [];
  const seen = new Set();
  const looksLikeBox = (n) =>
    n.tagName === 'TEXTAREA' ||
    (n.tagName === 'INPUT' && ['text','password','search','email','tel','url',''].includes(String(n.type||'').toLowerCase())) ||
    n.isContentEditable;

  function walk(doc, prefix) {
    if (seen.has(doc)) return;
    seen.add(doc);
    let nodes;
    try { nodes = doc.querySelectorAll('textarea, input, [contenteditable="true"], iframe'); }
    catch (e) { return; }
    for (const n of nodes) {
      let r;
      try { r = n.getBoundingClientRect(); } catch (e) { continue; }
      const st = getComputedStyle(n);
      if (r.width < 2 || r.height < 2 || st.display === 'none' || st.visibility === 'hidden') continue;
      const tag = n.tagName.toLowerCase();
      out.push({
        frame: prefix,
        tag,
        type: tag === 'input' ? String(n.type || '').toLowerCase() : '',
        id: n.id || '',
        name: n.getAttribute('name') || '',
        cls: (n.className && String(n.className).slice(0, 50)) || '',
        placeholder: n.getAttribute('placeholder') || '',
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        w: Math.round(r.width),
        h: Math.round(r.height),
        isBox: looksLikeBox(n),
        value: tag === 'iframe' ? '' : String(n.value ?? n.innerText ?? '').slice(0, 40),
        src: tag === 'iframe' ? (n.getAttribute('src') || '').slice(0, 70) : '',
      });
      if (tag === 'iframe') {
        let idoc = null;
        try { idoc = n.contentDocument; } catch (e) { idoc = null; }
        if (idoc) walk(idoc, prefix + (prefix ? ' > ' : '') + 'iframe');
        else out.push({ frame: prefix, tag: '__crossorigin_iframe__', type: '', id: n.id||'', name: '', cls: '', placeholder: '', x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2), w: Math.round(r.width), h: Math.round(r.height), isBox: false, value: '', src: (n.getAttribute('src')||'').slice(0,70) });
      }
    }
  }

  walk(document, '');
  return out;
})()`;

async function findTarget() {
  const list = await httpJson('/json/list');
  const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pages.length) throw new Error('没有找到可用的页面。请确认 Edge 是用调试参数启动的。');
  return pages;
}

function pickPage(pages, filter) {
  if (!filter) return pages[0];
  const hit = pages.find((p) => (p.url + ' ' + p.title).includes(filter));
  if (!hit) {
    console.error(`未找到匹配 "${filter}" 的页面，现有页面:`);
    for (const p of pages) console.error(`  - ${p.title} | ${p.url}`);
    throw new Error('页面匹配失败');
  }
  return hit;
}

export async function fillBox(ws, box, text) {
  // 点进去，确保焦点落在目标框
  const x = box.x;
  const y = box.y;
  await ws.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await ws.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(140);

  // 清空: 全选 + 删除
  await ws.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
  await ws.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
  await sleep(70);
  await ws.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await ws.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  await sleep(70);

  // 关键: insertText 像输入法一样直接写入，绕过一切粘贴拦截
  await ws.send('Input.insertText', { text: String(text) });

  return await evalExpr(
    ws,
    `(() => { const el = document.activeElement; if (!el) return -1; const v = el.value !== undefined && el.value !== null ? el.value : (el.innerText || ''); return String(v).length; })()`
  );
}

export async function main() {
  const parsed = parseArgs();
  PORT = parsed.port;
  CMD = parsed.cmd;
  const rest = parsed.rest;

  if (CMD === 'version') {
    const v = await httpJson('/json/version');
    console.log(`调试端口 ${PORT} 正常`);
    console.log(`浏览器: ${v.Browser}`);
    console.log(`协议版本: ${v['Protocol-Version']}`);
    return;
  }

  const pages = await findTarget();

  if (CMD === 'list') {
    console.log('可用页面:');
    pages.forEach((p, i) => console.log(`  [${i}] ${p.title}\n      ${p.url}`));
    return;
  }

  const filter = rest[0] && !rest[0].endsWith('.json') ? rest[0] : undefined;
  const page = pickPage(pages, filter);
  console.log(`已连接: ${page.title || '(无标题)'}\n         ${page.url}\n`);

  const ws = new WS(page.webSocketDebuggerUrl);
  await ws.connect();
  try {
    await ws.send('Runtime.enable');
    await ws.send('Page.enable');

    if (CMD === 'probe') {
      const title = await evalExpr(ws, 'document.title');
      const frames = await evalExpr(ws, 'window.frames.length');
      console.log(`document.title = ${title}`);
      console.log(`子框架数量 = ${frames}`);
    }

    if (CMD === 'scan') {
      const items = await evalExpr(ws, SCAN_FN);
      const boxes = items.filter((i) => i.isBox);
      console.log(`可交互元素 ${items.length} 个, 其中疑似答题框 ${boxes.length} 个\n`);
      let n = 0;
      for (const it of items) {
        const label = it.placeholder || it.name || it.id || it.cls || it.src;
        const tagTxt = `<${it.tag}${it.type ? ' type=' + it.type : ''}>`;
        if (it.isBox) {
          console.log(`  [${n}] ${tagTxt} ${it.w}x${it.h} @(${it.x},${it.y}) 框内已有 ${String(it.value).length} 字  ${label}`);
          n++;
        } else if (it.tag === '__crossorigin_iframe__') {
          console.log(`  [iframe-跨域] ${it.w}x${it.h} @(${it.x},${it.y}) ${it.src}`);
        } else {
          console.log(`  [非输入] ${tagTxt} ${it.w}x${it.h} @(${it.x},${it.y}) ${label}`);
        }
      }
      for (const b of boxes) {
        if (b.frame) console.log(`\n注意: 有答题框位于 iframe 内 (${b.frame})。`);
      }
      const xo = items.filter((i) => i.tag === '__crossorigin_iframe__');
      if (xo.length) {
        console.log(`\n注意: 有 ${xo.length} 个跨域 iframe，其内部答题框无法用脚本读取，需要单独处理。`);
      }
    }

    if (CMD === 'fill') {
      const jsonPath = rest.find((r) => r.endsWith('.json'));
      if (!jsonPath) throw new Error('用法: node cdp.mjs 9222 fill answers.json [页面关键词]');
      const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const answers = Array.isArray(raw) ? raw : raw.answers;
      console.log(`待录入 ${answers.length} 条\n`);

      const boxes = (await evalExpr(ws, SCAN_FN)).filter((b) => b.isBox);
      if (!boxes.length) throw new Error('当前页面没有找到可输入的答题框。');

      for (let i = 0; i < answers.length; i++) {
        const a = answers[i];
        const box = boxes[a.index ?? i];
        if (!box) {
          console.log(`  [${i}] 跳过: 页面只有 ${boxes.length} 个可输入框`);
          continue;
        }
        const preview = String(a.text).replace(/\n/g, '\\n').slice(0, 26);
        const len = await fillBox(ws, box, a.text);
        await sleep(160);
        const flag = len === String(a.text).length ? 'OK' : '请核对';
        console.log(`  [${i}] 第 ${(a.index ?? i) + 1} 个框 → 期望 ${String(a.text).length} 字 / 实际 ${len} 字  ${flag}  「${preview}...」`);
      }
      console.log('\n录入完成。请切到 Edge 窗口逐题核对，确认无误后再点提交。');
    }
  } finally {
    ws.close();
  }
}

export { WS, SCAN_FN };

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  // 直接运行时把可读的错误信息打出来, 而不是抛 Node 堆栈
  try {
    await main();
  } catch (e) {
    console.error('\n[X] ' + (e && e.message ? e.message : String(e)));
    process.exit(1);
  }
}
