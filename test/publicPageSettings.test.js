const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const vm = require("vm");
const Handlebars = require("handlebars");
const mongoose = require("mongoose");

require("../src/models/MainSettings");
require("../src/models/GeneralCounters");
const MainSettings = mongoose.model("MainSettings");
const dbPath = require.resolve("../src/models/db");
const controllerPath = require.resolve("../src/controllers/MainSettingController");
const cachedDb = require.cache[dbPath];
const cachedController = require.cache[controllerPath];
const mockDb = new Module(dbPath);
mockDb.exports = {};
mockDb.loaded = true;
require.cache[dbPath] = mockDb;
let router;
try {
  ({ router } = require(controllerPath));
} finally {
  if (cachedDb) require.cache[dbPath] = cachedDb;
  else delete require.cache[dbPath];
  if (!cachedController) delete require.cache[controllerPath];
}

const route = router.stack.find(layer => layer.route && layer.route.path === "/publicPageSettings")
  .route.stack[0].handle;
const views = path.join(__dirname, "..", "src", "views");
const home = Handlebars.compile(fs.readFileSync(path.join(views, "home.hbs"), "utf8"));
const layout = Handlebars.compile(fs.readFileSync(path.join(views, "layouts", "main.hbs"), "utf8"));
const layoutHelpers = { eqref: (a, b) => a === b, or: (a, b) => a || b };
const settingsView = fs.readFileSync(path.join(views, "layouts", "editMainSettings.hbs"), "utf8");
const publicForm = Handlebars.compile(settingsView.match(/<form action="\/mainSettings\/publicPageSettings"[\s\S]*?<\/form>/)[0]);

describe("Header anniversary logo", function () {
  it("defaults to hidden for new and existing settings", function () {
    for (const settings of [new MainSettings(), MainSettings.hydrate({ publicPageOptions: { showLiveGame: true } })]) {
      assert.strictEqual(settings.publicPageOptions.showAnniversaryLogo, false);
      assert.doesNotMatch(layout({ showAnniversaryLogo: settings.publicPageOptions.showAnniversaryLogo }, { helpers: layoutHelpers }), /logo_40Jahre\.png/);
      assert.doesNotMatch(publicForm({ mainSettings: settings.toObject() }), /name="showAnniversaryLogo" checked/);
    }
  });

  it("saves the switch and updates the header and settings form", async function () {
    const settings = new MainSettings();
    const originalFindOne = MainSettings.findOne;
    const originalInvalidate = global.invalidateMainSettingsCache;
    let saves = 0;
    let invalidations = 0;
    settings.save = async () => { saves++; };
    MainSettings.findOne = async () => settings;
    global.invalidateMainSettingsCache = () => { invalidations++; };

    try {
      for (const enabled of [true, false]) {
        let redirect;
        await route(
          { body: { showAdvertisingPosters: "on", showLiveGame: "on", ...(enabled ? { showAnniversaryLogo: "on" } : {}) } },
          { redirect: url => { redirect = url; }, status: () => { throw new Error("Unexpected error response"); } }
        );
        assert.strictEqual(redirect, "/mainSettings");
        assert.strictEqual(settings.publicPageOptions.showAnniversaryLogo, enabled);
        assert.strictEqual(settings.publicPageOptions.showAdvertisingPosters, true);
        assert.strictEqual(settings.publicPageOptions.showLiveGame, true);
        assert.strictEqual(settings.publicPageOptions.showRankingTable, false);
        const form = publicForm({ mainSettings: settings.toObject() });
        for (const page of [{ path: "/" }, { path: "/mainSettings", username: "admin", userrole: "admin" }, { path: "/TV", userrole: "TV" }]) {
          const html = layout({ ...page, showAnniversaryLogo: settings.publicPageOptions.showAnniversaryLogo }, { helpers: layoutHelpers });
          const brand = html.match(/<a class="navbar-brand d-flex align-items-center"[\s\S]*?<\/a>/)[0];
          assert.strictEqual(brand.includes('src="/images/logo_40Jahre.png"'), enabled);
          assert.strictEqual(html.includes('class="align-middle ms-2" style="min-width: 190px; text-align: center;"'), enabled);
          assert.strictEqual(brand.includes('Budeturnier 2027'), !enabled);
        }
        assert.doesNotMatch(home({ publicPageOptions: { ...settings.publicPageOptions } }), /logo_40Jahre\.png/);
        assert.strictEqual(/name="showAnniversaryLogo" checked/.test(form), enabled);
      }
      assert.strictEqual(saves, 2);
      assert.strictEqual(invalidations, 2);
    } finally {
      MainSettings.findOne = originalFindOne;
      global.invalidateMainSettingsCache = originalInvalidate;
    }
  });

  it("provides the saved setting to every page and refreshes the cache after a change", async function () {
    const source = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
    const cacheCode = source.slice(source.indexOf("// Use a simple in-memory cache"), source.indexOf('app.use("/", PublicPageController)'));
    let middleware;
    let queries = 0;
    let settings = { publicPageOptions: { showAnniversaryLogo: true } };
    const globals = {};
    vm.runInNewContext(cacheCode, {
      global: globals,
      app: { use: fn => { middleware = fn; } },
      mongoose: { model: () => ({ findOne: async (filter, projection) => {
        assert.strictEqual(projection["publicPageOptions.showAnniversaryLogo"], 1);
        queries++;
        return settings;
      } }) },
      console
    });
    const request = async () => {
      const res = { locals: {} };
      await middleware({}, res, () => {});
      return res.locals.showAnniversaryLogo;
    };
    assert.strictEqual(await request(), true);
    settings = { publicPageOptions: { showAnniversaryLogo: false } };
    assert.strictEqual(await request(), true);
    assert.strictEqual(queries, 1);
    globals.invalidateMainSettingsCache();
    assert.strictEqual(await request(), false);
    assert.strictEqual(queries, 2);
    settings = null;
    globals.invalidateMainSettingsCache();
    assert.strictEqual(await request(), false);
  });

  it("creates settings when saving before any settings exist", async function () {
    const originalFindOne = MainSettings.findOne;
    const originalSave = MainSettings.prototype.save;
    let saved;
    let redirect;
    MainSettings.findOne = async () => null;
    MainSettings.prototype.save = async function () { saved = this; };
    try {
      await route(
        { body: { showAnniversaryLogo: "on" } },
        { redirect: url => { redirect = url; }, status: () => { throw new Error("Unexpected error response"); } }
      );
      assert.strictEqual(redirect, "/mainSettings");
      assert.strictEqual(saved.publicPageOptions.showAnniversaryLogo, true);
    } finally {
      MainSettings.findOne = originalFindOne;
      MainSettings.prototype.save = originalSave;
    }
  });
});
