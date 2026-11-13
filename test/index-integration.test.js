const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");

test("the canonical page loads the tested game core", () => {
  assert.match(html, /<script src="assets\/cadavre-core\.js"><\/script>/);
  assert.match(html, /Core\.buildTurnPrompt/);
  assert.match(html, /Core\.validateContribution/);
  assert.match(html, /Core\.matchPhrase/);
});

test("the other hand is a menu when the host lists routes, one clean line otherwise", () => {
  assert.match(html, /function modelLabel\(model\)/);
  assert.match(html, /setSingleModelOption\(\);/);
  assert.match(html, /function renderModelOptions\(catalog\)/);
  assert.match(html, /async function loadModelOptions\(\)/);
  assert.match(html, /if \(!CFG\.modelsEndpoint \|\| custom\)/);
  assert.match(html, /el\("modelRoute"\)\.addEventListener\("change"/);
  assert.match(html, /warmSelectedModel\(\{ force: true \}\)/);
  assert.match(html, /loadModelOptions\(\);\n/);
});

test("the parlor takes a same-origin wall endpoint from config.local.js", () => {
  assert.match(html, /CFG\.wallEndpoint/);
  assert.match(html, /return REMOTE_API \+ "\/wall";/);
});

test("the stage carries the game's state and reflows the reveal on wide screens", () => {
  assert.match(html, /el\("stage"\)\.classList\.add\("is-playing"\)/);
  assert.match(html, /el\("stage"\)\.classList\.add\("is-revealed"\)/);
  assert.equal((html.match(/classList\.remove\("is-revealed"\)/g) || []).length, 3);
  assert.match(html, /\.stage\.is-playing \.intro, \.stage\.is-revealed \.intro \{ display: none; \}/);
  assert.match(html, /@media \(min-width: 60rem\) \{\s*\.revealed \{[^}]*grid-template-areas: "poem reading" "foot foot";/);
  assert.match(html, /\.poem \{[^}]*max-width: 36rem;/);
  assert.doesNotMatch(html, /game-shell|game-intro|game-stage|\.eyebrow|text-transform: uppercase/);
});

test("the table stays closed until a generated readiness check succeeds", () => {
  assert.match(html, /readyEndpoint: REMOTE_API \+ "\/ready"/);
  assert.match(html, /model: "ollama:deepseek-v4-flash"/);
  assert.match(html, /id="startBtn" class="primary" disabled>Connecting…<\/button>/);
  assert.match(html, /async function warmSelectedModel/);
  assert.match(html, /if \(!data\.ready \|\| !data\.model\)/);
  assert.match(html, /data\.failover \? "Using backup model"/);
  assert.doesNotMatch(html, /the model isn’t answering|is it running\?/);
});

test("openings, second lines, and redone turns are steered away from repetition", () => {
  assert.match(html, /const OPENING_FRAMES = \[/);
  assert.match(html, /const REPLY_FRAMES = \[/);
  assert.match(html, /const setAside = new Map\(\);/);
  assert.match(html, /if \(popped\.isModel\) setAside\.set\(popped\.turn/);
  assert.match(html, /SET ASIDE\\nThe table set these lines aside for this fold/);
  assert.match(html, /const warmth = tried\.length \|\| early \? 1\.05 : 0\.8;/);
  assert.match(html, /temperature: options\.temperature \?\? 0\.8/);
  assert.match(html, /VARIETY\n\nAvoid stock poetic vocabulary/);
  assert.equal((html.match(/setAside\.clear\(\);/g) || []).length, 3);
});

test("the canonical page never sends hidden folds to the model", () => {
  assert.doesNotMatch(html, /EARLIER FOLDS/);
  assert.doesNotMatch(html, /contributions\.slice\(-7, -1\)/);
});

test("the canonical page's inline scripts parse", () => {
  const scripts = Array.from(html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g), (match) => match[1]);
  scripts.filter((source) => source.trim()).forEach((source) => {
    assert.doesNotThrow(() => new vm.Script(source));
  });
});

test("the parlor previews the newest three pins whole, as wall.html sets them, and sends readers there", () => {
  assert.match(html, /const WALL_PREVIEW = 3;/);
  assert.doesNotMatch(html, /WALL_PREVIEW_LINES|pin-poem\.cut|continue reading on the wall/);
  assert.match(html, /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 2fr\); grid-template-areas: "poem reading" "meta meta"/);
  assert.match(html, /\.pin-reading-pane \{ grid-area: reading; border-left/);
  assert.match(html, /renderReadingLinked\(reading, item\.analysis, tokens\)/);
  assert.match(html, /No close reading was kept with this corpse\./);
  assert.match(html, /class="nav-link" href="wall\.html">View wall<\/a>/);
  assert.match(html, /class="solo-link" href="ui\/corpse\.html">Play solo<\/a>/);
  assert.match(html, /\.stage\.is-playing ~ \.solo, \.stage\.is-playing ~ \.wall \{ display: none; \}/);
  assert.match(html, /wall\.html#pin-\$\{encodeURIComponent\(item\.id\)\}/);
  assert.match(html, /wallTokens\[data\.item\.id\] = data\.deleteToken/);
  assert.match(html, /showPinned\(data\.item\)/);
  assert.doesNotMatch(html, /\/vote`|nextWallVote|paginateLines|loadWallMore|cadavreWallVoterToken|scrollIntoView\(\{ behavior: "smooth", block: "start" \}\);\n\s*\} catch/);
});

test("the finished poem can be edited and read again, and a pin carries a title", () => {
  assert.match(html, /Core\.readingMessages\(poemText\)/);
  assert.match(html, /Core\.stripPoemFromReading\(result\.content, poemText\)/);
  assert.match(html, /readingsLeft = Core\.READINGS_PER_POEM/);
  for (const id of ["editPoemBtn", "rereadBtn", "poemEdit", "pinTitle", "pinned"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /title: el\("pinTitle"\)\.value\.trim\(\)/);
  assert.match(html, /button\.quiet \{/);
  assert.doesNotMatch(html, /const readingPrompt = |button\.accent \{/);
});

test("a failed model turn is retried only as the shared policy allows, and never after the table moves on", () => {
  assert.match(html, /const plan = Core\.failurePlan\(e, retryAttempt\);/);
  assert.match(html, /turnRetry = setTimeout\(\(\) => \{ if \(id === gameId && gameActive\) modelTurn\(retryAttempt \+ 1\); \}, plan\.delayMs\);/);
  assert.doesNotMatch(html, /retryAttempt < 3/);
  assert.match(html, /async function modelTurn\(retryAttempt = 0\) \{\n      if \(!gameActive\) return;/);
  // revealing, redoing, clearing and beginning all cancel the turn in flight
  assert.equal((html.match(/cancelTurn\(\);/g) || []).length, 5);
  assert.match(html, /throw Core\.modelError\(res\.status, \{ detail \}\);/);
});

test("a late close reading cannot land on the next poem", () => {
  assert.match(html, /if \(token !== readingToken\) return;/);
  assert.equal((html.match(/cancelReading\(\);/g) || []).length, 3);
});

test("the page says in words who wrote the visible line, each revealed line, and the reading", () => {
  assert.match(html, /"Model’s line"/);
  assert.match(html, /Player \$\{entry\.seat\}’s line/);
  assert.match(html, /who\.textContent = " \(written by the model\)";/);
  assert.match(html, /Model: \$\{modelName\(result\.model\)\}/);
  assert.match(html, /<div class="fold-count" id="foldCount"><\/div>/);
  assert.match(html, /<p class="seat-key" id="seatKey"><\/p>/);
});

test("a sheet in progress is kept for the tab and offered back after a refresh", () => {
  assert.match(html, /sessionStorage\.setItem\(DRAFT_KEY, Core\.draftOf\(/);
  assert.match(html, /Core\.restoreDraft\(sessionStorage\.getItem\(DRAFT_KEY\) \|\| "", Date\.now\(\)\)/);
  assert.match(html, /id="resumeBtn" class="quiet" type="button" hidden>/);
  assert.doesNotMatch(html, /localStorage\.setItem\(DRAFT_KEY/);
});

test("each table setting's accessible name contains its visible label", () => {
  assert.match(html, /<span class="setting-label">Model<\/span>\s*<select id="modelRoute" aria-label="Model">/);
  assert.match(html, /<span class="setting-label">Word limit<\/span>\s*<select id="maxWords" aria-label="Word limit per turn">/);
  assert.match(html, /<span class="setting-label">Players <span class="setting-hint">[^<]+<\/span><\/span>\s*<select id="playerCount" aria-label="Players including the model">/);
  assert.match(html, /<span class="setting-label">Model turn<\/span>\s*<select id="modelSlot" aria-label="Model turn">/);
});

test("the table says what to do before anything is asked of the player", () => {
  assert.match(html, /<section class="intro"[^>]*>[\s\S]*?Only the latest line shows until you reveal the poem\.[\s\S]*?<\/section>/);
  assert.match(html, /start\.textContent = ready \? "Begin" : "Connecting…";/);
  assert.doesNotMatch(html, /ready before the first fold/);
});

test("the warm-up stops asking after five failed checks and hands the choice to the table", () => {
  assert.match(html, /if \(modelReadyAttempt >= 5\) \{[\s\S]{0,400}start\.textContent = "Retry";/);
  assert.match(html, /if \(el\("startBtn"\)\.dataset\.check\) \{[\s\S]{0,200}warmSelectedModel\(\{ force: true \}\);\s*return;/);
  assert.match(html, /if \(ready\) delete start\.dataset\.check;/);
});
