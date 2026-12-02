import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

const browserPath = [process.env.NOVA_BROWSER, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium"].find(path => path && existsSync(path));
assert.ok(browserPath, "请通过 NOVA_BROWSER 指定本机 Chromium");

async function until(read, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(80);
  }
  throw new Error("等待超时：" + label);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  child.kill();
  await Promise.race([exit, delay(2500, undefined, { ref: false })]);
}

/** Launch the built host, a new database and a disposable Chromium profile on random loopback ports. */
export async function withNovelBrowser(seed, scenario) {
  const dir = await mkdtemp(join(tmpdir(), "nova-chromium-"));
  const databasePath = join(dir, "novel.sqlite");
  const token = randomUUID();
  let service, chrome, socket, base;
  try {
    const fixture = await seed(databasePath);
    const childOptions = { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };
    service = spawn(process.execPath, ["packages/server/dist/index.js"], { ...childOptions,
      env: { ...process.env, NOVA_NOVEL_PORT: "0", NOVA_NOVEL_HOST: "127.0.0.1", NOVA_NOVEL_DATA_DIR: dir, NOVA_NOVEL_DB_PATH: databasePath,
        NOVA_NOVEL_PAIR_TOKEN: token, NOVA_NOVEL_WEB_ROOT: resolve("packages/web/dist") } });
    let serviceOutput = "";
    service.stdout.on("data", data => { serviceOutput += data; });
    service.stderr.on("data", data => { serviceOutput += data; });
    base = await until(() => {
      if (service.exitCode !== null) throw new Error("测试服务已退出：" + serviceOutput.slice(-1600));
      return serviceOutput.match(/Nova Novel ready at (http:\/\/[^\s]+)/)?.[1];
    }, "本机服务", 90000);
    const profile = join(dir, "chromium");
    chrome = spawn(browserPath, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--no-first-run",
      "--no-default-browser-check", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { windowsHide: true, stdio: "ignore" });
    const port = await until(async () => {
      if (chrome.exitCode !== null) throw new Error("Chromium 已退出：" + chrome.exitCode);
      try { return (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; }
      catch { return null; }
    }, "隔离浏览器");
    const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
    socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    const pending = new Map();
    const errors = [];
    const paths = [];
    socket.addEventListener("message", event => {
      const msg = JSON.parse(String(event.data));
      if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.text);
      if (msg.method === "Network.requestWillBeSent") paths.push(new URL(msg.params.request.url).pathname);
      if (!msg.id || !pending.has(msg.id)) return;
      const done = pending.get(msg.id); pending.delete(msg.id);
      clearTimeout(done.timer);
      if (msg.error) done.reject(new Error(msg.error.message));
      else done.resolve(msg.result);
    });
    const cdp = (method, params = {}) => new Promise((resolveResult, reject) => {
      const call = ++id;
      const timer = setTimeout(() => { pending.delete(call); reject(new Error("CDP 超时：" + method)); }, 12000);
      pending.set(call, { resolve: resolveResult, reject, timer });
      socket.send(JSON.stringify({ id: call, method, params }));
    });
    const evaluate = async expression => {
      const result = await cdp("Runtime.evaluate", { expression, userGesture: true, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const click = (selector, label = "") => until(() => evaluate(`(() => {
      const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length && !e.disabled && e.textContent.includes(${JSON.stringify(label)}));
      if (!node) return false;
      node.click(); return true;
    })()`), "点击 " + (label || selector));
    const selected = quote => until(() => evaluate(`getSelection().toString() === ${JSON.stringify(quote)} && !!getSelection().anchorNode?.parentElement.closest('.manuscript-editor')`), "编辑器选中原文 " + quote);
    await cdp("Runtime.enable");
    await cdp("Network.enable");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1450, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp("Page.navigate", { url: base + "/#pair=" + token });
    await scenario({ fixture, dir, base, token, cdp, evaluate, click, until, selected, errors, paths });
    await cdp("Browser.close").catch(() => {});
  } finally {
    socket?.close();
    await stop(chrome);
    await stop(service);
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(resolve(dir).startsWith(resolve(tmpdir(), "nova-chromium-")));
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  }
}
