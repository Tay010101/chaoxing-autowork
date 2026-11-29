// 截图指定页面
// 用法: node chaoxing/shot.mjs <port> <页面关键词> <输出文件名> [是否整页]
import fs from 'node:fs';
import path from 'node:path';
import { listPages, fatal, WS } from './lib.mjs';

const [, , portArg, filter, outName, fullArg] = process.argv;
const PORT = String(portArg || 9222);

const list = await listPages(PORT).catch(fatal);
const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
const page = pages.find((p) => (p.url + ' ' + p.title).includes(filter)) || pages[0];
if (!page) fatal(new Error('没有可截图的标签页。'));
console.log(`截图: ${page.title}\n      ${page.url}`);

const ws = new WS(page.webSocketDebuggerUrl);
await ws.connect();
await ws.send('Page.enable');
const params = { format: 'png' };
if (fullArg === 'full') params.captureBeyondViewport = true;
const shot = await ws.send('Page.captureScreenshot', params);
const out = path.join(import.meta.dirname, outName || 'shot.png');
fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`已保存: ${out}`);
ws.close();
