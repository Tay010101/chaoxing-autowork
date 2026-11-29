// 学习通流程的共用小工具
//
// 依赖 ../cdp.mjs —— 通用 CDP 客户端。它刻意留在仓库根目录、不搬进本目录：
// 通用流程（run.cmd / selftest.mjs / citest.mjs）与学习通流程共用同一个客户端，
// 搬进来会让通用流程反向耦合到学习通模块上。边界说明见 README.md「依赖边界」。
import { WS } from '../cdp.mjs';

/**
 * 取调试端口的页面列表。
 * 连不上时给出可操作的中文提示 —— 这是本流程最常见的失败原因，不能甩 Node 堆栈。
 */
export async function listPages(port = '9222') {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/json/list`);
  } catch (e) {
    const err = new Error(
      `连不上调试端口 ${port} —— Edge 没有以调试模式运行。\n\n` +
        `  注意: Edge 无法在 DSH 受限沙箱里启动。沙箱禁止创建命名管道，而 Chromium 的\n` +
        `  Mojo 进程间通道就是命名管道，进程一起来就 FATAL 退出（错误码 0x5）。\n` +
        `  所以必须在普通终端 / 资源管理器中手动启动它:\n\n` +
        `    & "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" \`\n` +
        `        --remote-debugging-port=${port} \`\n` +
        `        --remote-allow-origins=* \`\n` +
        `        --user-data-dir="{{REPO_DIR}}/edge-profile" \`\n` +
        `        --no-first-run --no-default-browser-check\n\n` +
        `  或直接双击项目根目录的 run.cmd。详见 WORKFLOW.md 第 1 节。`
    );
    err.cause = e;
    throw err;
  }
  if (!res.ok) throw new Error(`调试端口返回 HTTP ${res.status}（/json/list）`);
  return res.json();
}

/** 统一的失败出口：一行可读错误 + 退出码 1 */
export function fatal(e) {
  console.error('\n[X] ' + (e && e.message ? e.message : String(e)));
  process.exit(1);
}

export { WS };
