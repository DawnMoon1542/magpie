// Run with Node's test runner and Playwright on the module path; see README.md.
// The WebDAV backup's folder under the address: a folder of its own, named
// magpie unless another name is typed, or none at all when the tick is off.
// - A setup from before the choice has the tick on and the folder named
//   magpie; the address says where the file goes.
// - The tick off hides the name and posts subfolder: false, the file going
//   directly in the address.
// - Opened again, the tick is off; on again, the name shows magpie. S3
//   picked hides the tick and the name without losing what was typed.
// - A name with / or \ (or . or ..) is refused in the form, as is an empty
//   one, and nothing is posted; a name given is posted with the tick on.
// - A named folder turned off keeps its name, and turning it on again finds
//   it there, posted again.
// In all five languages, at 900 and 420px, Chromium and WebKit, nothing
// wider than the window. The API is faked; nothing is synced.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");
const { reach, openPart } = require("./reader.cjs");
const { strings } = require("./strings.cjs");

const assets = path.resolve(__dirname, "../assets");
const { I18N } = strings();
const tr = (lang, k, vars = {}) => {
  const s = lang === "en" ? k : I18N[lang][k];
  assert.equal(typeof s, "string", `${lang} has ${JSON.stringify(k)}`);
  return s.replace(/\{(\w+)\}/g, (_, v) => vars[v]);
};

function serve(lang, posts) {
  const settings = {
    theme: "light", lang, tray: "panel", version: "test", dir: "/tmp/magpie",
    gateway: "http://127.0.0.1:3425", visionModels: [], imageGenModels: [],
    fx: { rate: 7.2, stale: false },
  };
  let sync = { on: false, keys: true, agents: true, library: true };
  return async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const json = (data) => route.fulfill({ json: data });
    if (pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:"${lang}",theme:"light",web:false};` });
    if (pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (pathname === "/api/state") return json({ agents: [], profiles: [], settings });
    if (pathname === "/api/settings") return json(settings);
    if (pathname === "/api/usage/quotas") return json([]);
    if (pathname === "/api/groups") return json({ groups: [], models: [] });
    if (pathname === "/api/plugins") return json({ plugins: [] });
    if (pathname === "/api/davsync") return json(sync);
    if (pathname === "/api/davsync/save") {
      const b = request.postDataJSON();
      posts.push(b);
      // as the server keeps it: the folder on unless turned off, its name
      // the default when none was given
      sync = { on: true, kind: "webdav", url: b.url, user: b.user, passwordSet: true, passphraseSet: true,
        subfolder: b.subfolder !== false, subfolderName: b.subfolderName || "magpie",
        keys: b.keys, agents: b.agents, library: b.library, last: new Date().toISOString() };
      return json(sync);
    }
    // the setup another computer copied, opened with its passphrase
    if (pathname === "/api/davsync/setup-open") {
      request.postDataJSON();
      return json({ url: "https://other.example.com/dav/", user: "you", password: "pw2", subfolder: false, subfolderName: "team-backups" });
    }
    if (pathname.startsWith("/api/")) return json({});
    const file = path.join(assets, pathname === "/" ? "index.html" : pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    return route.fulfill({ body: await fs.readFile(file), contentType });
  };
}

async function noneWider(page) {
  const wide = await page.evaluate(() => {
    const out = [];
    if (document.scrollingElement.scrollWidth > innerWidth) out.push("page " + document.scrollingElement.scrollWidth);
    for (const r of document.querySelectorAll("#syncList .sync-form, #syncList .sync-form .bar > button")) {
      const b = r.getBoundingClientRect();
      if (b.right > innerWidth + 0.5) out.push((r.className || r.textContent) + " " + b.right);
    }
    return out;
  });
  assert.deepEqual(wide, [], "wider than the window");
}

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  for (const width of [900, 420]) {
    for (const lang of ["en", "zh", "zh-TW", "ja", "de"]) {
      const w = (k, vars) => tr(lang, k, vars);
      test(`${engine} ${width}px ${lang}: the WebDAV backup's folder and its name`, async (t) => {
        const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
        const page = await (await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: "reduce" })).newPage();
        const errors = [], posts = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", serve(lang, posts));
        t.after(async () => {
          if (process.env.ARTIFACT_DIR) {
            await fs.mkdir(process.env.ARTIFACT_DIR, { recursive: true });
            await page.screenshot({ path: path.join(process.env.ARTIFACT_DIR, `${engine}-${width}-${lang}-webdav-subfolder.png`), fullPage: true });
          }
          await browser.close();
        });
        page.setDefaultTimeout(5000);
        page.setDefaultNavigationTimeout(60000);
        const click = async (loc) => { await reach(page, loc); await loc.click(); };
        const exact = (s) => new RegExp("^" + s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
        const waitPosts = async (n) => {
          for (let i = 0; i < 250 && posts.length < n; i++) await page.waitForTimeout(20);
          assert.equal(posts.length, n, "saves posted");
          return posts[n - 1];
        };

        await page.goto("http://magpie.test/");
        await page.locator("#prefs").click();
        await openPart(page, "sync");
        const list = page.locator("#syncList");
        const first = list.locator(".row.pref").first();
        await first.waitFor({ state: "visible" });
        const edit = async () => {
          await click(first.locator("button", { hasText: exact(w("Edit")) }));
          const form = list.locator(".sync-form");
          await form.waitFor({ state: "visible" });
          return form;
        };
        const tickOf = (form) => form.locator("label.tick", { hasText: exact(w("Put the backup in a subfolder")) });
        // the name's field, read whether or not it is shown
        const nameField = (form) => form.locator(":scope > label", { hasText: exact(w("Folder name")) }).locator("xpath=following-sibling::div[1]").locator("input");
        const box = (form, label) => form.locator(":scope > label:visible", { hasText: exact(label) }).locator("xpath=following-sibling::div[1]").locator("input");
        const hint = (form, label) => form.locator(":scope > label:visible", { hasText: exact(label) }).locator("xpath=following-sibling::div[1]").locator(".hint");
        const save = (form) => form.locator(".bar .primary");
        const error = (form) => form.locator(".editor-error");
        const labels = async (form) => (await form.locator(":scope > label:visible").allTextContents()).filter(Boolean);

        // a setup from before the choice: the folder on, named magpie
        await click(first.locator(".val button"));
        let form = list.locator(".sync-form");
        await form.waitFor({ state: "visible" });
        assert.equal(await tickOf(form).isVisible(), true, "the folder's tick up front");
        assert.equal(await tickOf(form).locator("input").isChecked(), true, "a setup from before the choice has the folder on");
        assert.equal(await nameField(form).isVisible(), true, "the name with the folder on");
        assert.equal(await nameField(form).inputValue(), "magpie");
        assert.equal(await hint(form, w("Address")).textContent(), w("A folder inside it holds the backup, unless the subfolder below is turned off."));
        assert.deepEqual(await labels(form), [w("Sync to"), w("Address"), w("User"), w("Password"), w("Folder name"), w("Passphrase"), w("What syncs")]);
        await noneWider(page);
        for (const l of await form.locator(":scope > label:visible").all()) {
          assert.equal(await l.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true, await l.textContent());
        }

        // off: the name goes, and the file goes directly in the address
        await click(tickOf(form));
        assert.equal(await nameField(form).isVisible(), false, "the name with the folder off");
        assert.equal((await labels(form)).includes(w("Folder name")), false);
        await box(form, w("Address")).fill("https://dav.example.com/dav/");
        await box(form, w("User")).fill("me");
        await box(form, w("Password")).fill("pw");
        await box(form, w("Passphrase")).fill("correct horse");
        await click(save(form));
        const off = await waitPosts(1);
        assert.equal(off.url, "https://dav.example.com/dav/");
        assert.equal(off.subfolder, false);
        await form.waitFor({ state: "detached" });

        // opened again: off, its name hidden
        form = await edit();
        assert.equal(await tickOf(form).locator("input").isChecked(), false, "the folder kept off");
        assert.equal(await nameField(form).isVisible(), false);

        // on again, a name typed: picked away and back, both kept
        await click(tickOf(form));
        assert.equal(await nameField(form).isVisible(), true);
        assert.equal(await nameField(form).inputValue(), "magpie");
        await nameField(form).fill("team-backups");
        await reach(page, form.locator(".segs"));
        await form.locator(".segs .opt", { hasText: "S3" }).click();
        assert.equal(await tickOf(form).isVisible(), false, "the folder's tick with S3 picked");
        assert.equal(await nameField(form).isVisible(), false);
        await form.locator(".segs .opt", { hasText: "WebDAV" }).click();
        assert.equal(await tickOf(form).locator("input").isChecked(), true);
        assert.equal(await nameField(form).inputValue(), "team-backups");

        // a name that can't be a folder is refused, and nothing posted
        await nameField(form).fill("a/b");
        await click(save(form));
        assert.equal(await error(form).textContent(), w("The subfolder name can't have / or \\, or be . or .."));
        assert.equal(posts.length, 1, "a refused name is not posted");
        await nameField(form).fill("");
        await click(save(form));
        assert.equal(await error(form).textContent(), w("Name the subfolder, or turn the subfolder off"));
        assert.equal(posts.length, 1);
        await nameField(form).fill("team-backups");
        await click(save(form));
        const named = await waitPosts(2);
        assert.equal(named.subfolder, true);
        assert.equal(named.subfolderName, "team-backups");
        await form.waitFor({ state: "detached" });

        // the named folder turned off keeps its name for turning it on again
        form = await edit();
        assert.equal(await tickOf(form).locator("input").isChecked(), true);
        assert.equal(await nameField(form).inputValue(), "team-backups");
        await click(tickOf(form));
        assert.equal(await nameField(form).isVisible(), false);
        await click(save(form));
        const offNamed = await waitPosts(3);
        assert.equal(offNamed.subfolder, false);
        assert.equal(offNamed.subfolderName, "team-backups", "the name kept with the folder off");
        await form.waitFor({ state: "detached" });
        form = await edit();
        assert.equal(await tickOf(form).locator("input").isChecked(), false);
        await click(tickOf(form));
        assert.equal(await nameField(form).inputValue(), "team-backups", "the name there when the folder comes back");
        await click(save(form));
        const back = await waitPosts(4);
        assert.equal(back.subfolder, true);
        assert.equal(back.subfolderName, "team-backups");
        await form.waitFor({ state: "detached" });

        // a setup pasted from another computer carries the folder and its
        // name, here the folder off and the name kept for turning it on
        form = await edit();
        const address = box(form, w("Address"));
        const taken = await address.evaluate((i, s) => {
          i.focus();
          const dt = new DataTransfer();
          dt.setData("text/plain", s);
          const e = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
          i.dispatchEvent(e);
          return e.defaultPrevented;
        }, "on the other computer:\nmagpie-sync:{\"url\":\"https://other.example.com/dav/\"}");
        assert.equal(taken, true);
        assert.equal(await address.inputValue(), "https://dav.example.com/dav/", "the pasted text isn't typed into the address");
        const phrase = box(form, w("Passphrase"));
        await phrase.fill("correct horse");
        await phrase.press("Enter");
        await form.locator(".editor-error", { hasText: w("Filled in from the pasted setup.") }).waitFor();
        assert.equal(await address.inputValue(), "https://other.example.com/dav/", "the pasted setup's address");
        assert.equal(await tickOf(form).locator("input").isChecked(), false, "the pasted setup's folder off");
        assert.equal(await nameField(form).isVisible(), false);
        assert.equal(await nameField(form).inputValue(), "team-backups");
        await click(save(form));
        const pastedSave = await waitPosts(5);
        assert.equal(pastedSave.url, "https://other.example.com/dav/");
        assert.equal(pastedSave.user, "you");
        assert.equal(pastedSave.subfolder, false);
        assert.equal(pastedSave.subfolderName, "team-backups");
        await form.waitFor({ state: "detached" });

        assert.deepEqual(errors, []);
      });
    }
  }
}
