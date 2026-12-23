const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../assets/cadavre-core.js");

function pageConnection(file, href, supplied, refusal) {
  const html = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const solo = file.startsWith("ui/");
  const start = html.indexOf("const LOCAL_PAGE =");
  const end = html.indexOf(solo ? "const BASE_GAME_PROMPT =" : "const Core =", start);
  const loadStart = html.indexOf("async function loadModelOptions()");
  const loadEnd = html.indexOf(solo ? 'modelRouteEl.addEventListener("change"' : 'el("modelRoute").addEventListener("change"', loadStart);
  const warmStart = html.indexOf("async function warmSelectedModel(");
  const warmEnd = html.indexOf(solo ? "function renderModelOptions(" : "function showRoute(", warmStart);
  const calls = { disconnected: 0, ready: 0, requests: [], labels: [], redirects: [], notices: [], retries: 0 };
  const location = new URL(href);
  location.replace = url => calls.redirects.push(url);
  const context = vm.createContext({
    location,
    window: { CORPSE_CONFIG: supplied },
    CadavreCore: Core, ...(solo ? {} : { Core }),
    el: () => ({ dataset: {} }),
    URL, URLSearchParams, AbortController,
    localStorage: { removeItem() {} },
    setTimeout: (_run, ms) => { if (ms < 32000) calls.retries++; return 1; }, clearTimeout() {},
    requireConnection: () => { calls.disconnected++; return null; },
    acceptReadyModel: (data) => { calls.ready++; return data || { ready: true }; },
    setSingleModelOption: (label) => calls.labels.push(label),
    setModelReadiness: message => calls.notices.push(message), askForCues() {}, note: message => calls.notices.push(message),
    modelRouteEl: { setAttribute() {} }, modelStatusEl: {}, entry: {},
    modelReadyFor: "", modelReadyPromise: null, modelReadyAttempt: 0, modelReadyRetry: null,
    fetch: async (url, options) => {
      calls.requests.push(url);
      if (refusal) return { ok: false, status: refusal.status, json: async () => ({ ready: false, error: refusal.error }) };
      return { ok: true, json: async () => ({ ready: true, model: JSON.parse(options.body).model }) };
    },
  });
  vm.runInContext(html.slice(start, end) + html.slice(loadStart, loadEnd) + html.slice(warmStart, warmEnd), context);
  return {
    calls,
    config: () => vm.runInContext("({...CFG})", context),
    load: () => vm.runInContext("loadModelOptions()", context),
    warm: () => vm.runInContext("warmSelectedModel()", context),
    soloHref: (href) => vm.runInContext(`soloHref(${JSON.stringify(href)})`, context),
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
  test(`${file}: unconfigured previews never select a local model; solo opens the hosted game`, async () => {
    for (const href of ["file:///preview/" + file, "http://localhost:8800/" + file, "http://127.0.0.1:8800/" + file]) {
      const page = pageConnection(file, href);
      assert.equal(page.config().endpoint, "");
      assert.equal(page.config().model, "");
      assert.equal(await page.load(), null);
      assert.equal(await page.warm(), null);
      assert.equal(page.calls.disconnected, file.startsWith("ui/") ? 1 : 2);
      assert.equal(page.calls.ready, 0);
      assert.deepEqual(page.calls.requests, []);
      assert.deepEqual(page.calls.redirects, file.startsWith("ui/") ? ["https://cadavre.ailab-452.workers.dev/play/"] : []);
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
        assert.deepEqual(page.calls.redirects, []);
        if (file.startsWith("ui/")) assert.equal(page.calls.labels[0], selected);
      }
    }
  });

  test(`${file}: incomplete local configuration never reports ready`, async () => {
    for (const supplied of [{ endpoint: "http://127.0.0.1:1234/v1/chat/completions" }, { model: "another-local-model" }, { endpoint: "" }]) {
      for (const page of [
        pageConnection(file, "http://localhost:8800/" + file, supplied),
        pageConnection(file, "http://localhost:8800/" + file + "?" + new URLSearchParams(supplied)),
      ]) {
        await page.load();
        assert.equal(page.calls.disconnected, 1);
        assert.equal(page.calls.ready, 0);
        assert.deepEqual(page.calls.requests, []);
        assert.deepEqual(page.calls.redirects, []);
      }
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
      assert.deepEqual(page.calls.redirects, []);
    }
  });
}

test("index.html: Play solo opens hosted defaults or preserves explicit local parameters", () => {
  const hosted = "https://cadavre.ailab-452.workers.dev/play/";
  for (const href of ["file:///preview/index.html", "http://localhost:8800/", "http://127.0.0.1:8800/"]) {
    assert.equal(pageConnection("index.html", href).soloHref("ui/corpse.html"), hosted);
    const query = new URLSearchParams({ endpoint: "http://localhost:1234/v1/chat/completions", model: "another-local-model" });
    const target = new URL(pageConnection("index.html", href + "?" + query).soloHref("ui/corpse.html"));
    assert.equal(target.search, "?" + query);
    assert.equal(target.pathname, new URL("ui/corpse.html", href).pathname);
    const partial = new URL(pageConnection("index.html", href + "?model=another-local-model").soloHref("ui/corpse.html"));
    assert.equal(partial.search, "?model=another-local-model");
    assert.equal(partial.origin, new URL(href).origin);
    const configured = pageConnection("index.html", href, { endpoint: "http://localhost:1234/v1/chat/completions", model: "another-local-model" });
    assert.equal(configured.soloHref("ui/corpse.html"), new URL("ui/corpse.html", href).href);
  }
  const remote = pageConnection("index.html", "https://inference-arcade.com/cadavre/");
  assert.equal(remote.soloHref("/play/"), "/play/", "preserve the server's hosted route");
});

for (const file of ["index.html", "ui/corpse.html"]) {
  const supplied = { endpoint: "/api/cadavre/chat", model: "m", modelsEndpoint: "/api/cadavre/models", readyEndpoint: "/api/cadavre/ready" };
  test(`${file}: a spent guest budget is named once, and an outage is asked again`, async () => {
    const spent = pageConnection(file, "https://cadavre.example/", supplied, { status: 429, error: "The lab's budget for guest play is used up for now." });
    await spent.warm();
    assert.match(spent.calls.notices.at(-1), /Sign in to use your own CAIL allowance/);
    assert.equal(spent.calls.retries, 0);
    const down = pageConnection(file, "https://cadavre.example/", supplied, { status: 503, error: "the other hand is unavailable" });
    await down.warm();
    assert.equal(down.calls.retries, 1);
  });
}
