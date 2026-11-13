const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../assets/cadavre-core.js");

function pageConnection(file, href, supplied) {
  const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const solo = file.startsWith("ui/");
  const start = html.indexOf("const LOCAL_PAGE =");
  const end = html.indexOf(solo ? "const BASE_GAME_PROMPT =" : "const Core =", start);
  const loadStart = html.indexOf("async function loadModelOptions()");
  const loadEnd = html.indexOf(solo ? 'modelRouteEl.addEventListener("change"' : 'el("modelRoute").addEventListener("change"', loadStart);
  const warmStart = html.indexOf("async function warmSelectedModel(");
  const warmEnd = html.indexOf(solo ? "function renderModelOptions(" : "function showRoute(", warmStart);
  const calls = { disconnected: 0, ready: 0, requests: [], labels: [] };
  const context = vm.createContext({
    location: new URL(href),
    window: { CORPSE_CONFIG: supplied },
    CadavreCore: Core,
    URL, URLSearchParams, AbortController,
    localStorage: { removeItem() {} },
    setTimeout: () => 1, clearTimeout() {},
    requireConnection: () => { calls.disconnected++; return null; },
    acceptReadyModel: (data) => { calls.ready++; return data || { ready: true }; },
    setSingleModelOption: (label) => calls.labels.push(label),
    setModelReadiness() {}, askForCues() {}, note() {},
    modelRouteEl: { setAttribute() {} }, modelStatusEl: {}, entry: {},
    modelReadyFor: "", modelReadyPromise: null, modelReadyAttempt: 0, modelReadyRetry: null,
    fetch: async (url, options) => {
      calls.requests.push(url);
      return { ok: true, json: async () => ({ ready: true, model: JSON.parse(options.body).model }) };
    },
  });
  vm.runInContext(html.slice(start, end) + html.slice(loadStart, loadEnd) + html.slice(warmStart, warmEnd), context);
  return {
    calls,
    config: () => vm.runInContext("({...CFG})", context),
    load: () => vm.runInContext("loadModelOptions()", context),
    warm: () => vm.runInContext("warmSelectedModel()", context),
  };
}

test("index.html: a disconnected preview preserves its draft without offering or starting resume", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const start = html.indexOf("function readDraft()");
  const end = html.indexOf('el("resumeBtn").addEventListener', start);
  const raw = Core.draftOf({
    players: 2, modelSeat: 2, maxWords: 3, model: "another-local-model", actorIndex: 1,
    contributions: [{ text: "A door opens", isModel: false, seat: 1, turn: 0 }],
  }, Date.now());
  for (const config of [{ endpoint: "", model: "" }, { endpoint: "", model: "another-local-model" }, { endpoint: "http://localhost:1234/v1/chat/completions", model: "" }]) {
    const stored = new Map([["cadavre.parlor.draft", raw]]);
    const button = { hidden: false, textContent: "" };
    const context = vm.createContext({
      Core, CFG: config, DRAFT_KEY: "cadavre.parlor.draft",
      sessionStorage: { getItem: (key) => stored.get(key), removeItem: (key) => stored.delete(key), setItem: (key, value) => stored.set(key, value) },
      el: (id) => { assert.equal(id, "resumeBtn"); return button; },
    });
    vm.runInContext(html.slice(start, end), context);
    vm.runInContext("offerDraft(); resumeDraft();", context);
    assert.equal(button.hidden, true);
    assert.equal(stored.get("cadavre.parlor.draft"), raw);
    config.endpoint = "http://localhost:1234/v1/chat/completions";
    config.model = "another-local-model";
    vm.runInContext("offerDraft()", context);
    assert.equal(button.hidden, false);
    assert.equal(button.textContent, "Resume (1 line)");
  }
});

for (const file of ["index.html", "ui/corpse.html"]) {
  test(`${file}: file and local previews have no implicit model or inference connection`, async () => {
    for (const href of ["file:///preview/" + file, "http://localhost:8800/" + file, "http://127.0.0.1:8800/" + file]) {
      const page = pageConnection(file, href);
      assert.equal(page.config().endpoint, "");
      assert.equal(page.config().model, "");
      assert.equal(await page.load(), null);
      assert.equal(await page.warm(), null);
      assert.equal(page.calls.disconnected, 2);
      assert.equal(page.calls.ready, 0);
      assert.deepEqual(page.calls.requests, []);
    }
  });

  test(`${file}: explicit local endpoint/model pairs retain their selected model`, async () => {
    const endpoint = "http://127.0.0.1:1234/v1/chat/completions";
    for (const selected of ["exquisite-corpse", "another-local-model"]) {
      for (const page of [
        pageConnection(file, "file:///preview/" + file, { endpoint, model: selected }),
        pageConnection(file, "http://localhost:8800/" + file + "?endpoint=" + encodeURIComponent(endpoint) + "&model=" + selected),
      ]) {
        assert.equal(page.config().endpoint, endpoint);
        assert.equal(page.config().model, selected);
        await page.load();
        assert.equal(page.calls.ready, 1);
        assert.equal(page.calls.disconnected, 0);
        assert.deepEqual(page.calls.requests, []);
        if (file.startsWith("ui/")) assert.equal(page.calls.labels[0], selected);
      }
    }
  });

  test(`${file}: incomplete local configuration never reports ready`, async () => {
    for (const supplied of [{ endpoint: "http://127.0.0.1:1234/v1/chat/completions" }, { model: "another-local-model" }]) {
      const page = pageConnection(file, "http://localhost:8800/" + file, supplied);
      await page.load();
      assert.equal(page.calls.disconnected, 1);
      assert.equal(page.calls.ready, 0);
      assert.deepEqual(page.calls.requests, []);
    }
  });

  test(`${file}: the hosted Worker keeps its supplied default and explicit model choice`, async () => {
    const supplied = { endpoint: "/api/cadavre/chat", modelsEndpoint: "/api/cadavre/models", readyEndpoint: "/api/cadavre/ready", wallEndpoint: "/api/cadavre/wall", workEndpoint: "", authenticated: false, apiKey: "", model: "deepseek-v4.1-flash-1017" };
    for (const selected of [null, "another-hosted-model"]) {
      const href = "https://cadavre.ailab-452.workers.dev/" + file + (selected ? "?model=" + selected : "");
      const page = pageConnection(file, href, supplied);
      assert.equal(page.config().model, selected || supplied.model);
      assert.equal(page.config().endpoint, supplied.endpoint);
      assert.equal((await page.warm()).model, selected || supplied.model);
      assert.equal(page.calls.ready, 1);
      assert.equal(page.calls.disconnected, 0);
      assert.deepEqual(page.calls.requests, ["/api/cadavre/ready"]);
    }
  });
}
