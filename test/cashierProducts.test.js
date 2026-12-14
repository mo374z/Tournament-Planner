const assert = require("assert");
const express = require("express");
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const exphbs = require("express-handlebars");
const cookieParser = require("cookie-parser");
const env = require("./helpers/testEnv");
const { router } = require("../src/controllers/CashierController");
const OrderCounter = require("../src/models/OrderCounter");
const mongoose = require("mongoose");
const printerSocket = require("../src/services/receiptPrinterSocket");
const ReceiptPrinterJob = mongoose.model("ReceiptPrinterJob");

describe("Cashier product catalog", function () {
  this.timeout(15000);
  let server;
  let base;

  before(async function () {
    await env.connect();
    await Promise.all([
      env.Product.deleteMany({}),
      env.ProductSales.deleteMany({}),
      env.ProductSaleLog.deleteMany({}),
      ReceiptPrinterJob.deleteMany({}),
      OrderCounter.deleteOne({ _id: "orders" }),
      env.Team.deleteMany({})
    ]);

    const app = express();
    app.set("views", path.join(env.ROOT, "src", "views"));
    app.engine("hbs", exphbs.engine({
      extname: ".hbs",
      defaultLayout: false,
      helpers: {
        eqref: (left, right) => left === right,
        eq: (left, right) => left === right,
        stringeq: (left, right) => left === right,
        add: (left, right) => left + right
      }
    }));
    app.set("view engine", "hbs");
    app.use(cookieParser());
    app.use(express.urlencoded({ extended: false }));
    app.use(express.json());
    app.use("/cashier", router);
    server = await new Promise(resolve => {
      const instance = app.listen(0, () => resolve(instance));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async function () {
    if (server) await new Promise(resolve => server.close(resolve));
    await Promise.all([
      env.Product.deleteMany({}),
      env.ProductSales.deleteMany({}),
      env.ProductSaleLog.deleteMany({}),
      ReceiptPrinterJob.deleteMany({}),
      OrderCounter.deleteOne({ _id: "orders" }),
      env.Team.deleteMany({})
    ]);
    await env.disconnect();
  });

  function post(path, body, json = false) {
    return fetch(base + path, {
      method: "POST",
      headers: {
        Cookie: env.adminCookie(),
        "Content-Type": json ? "application/json" : "application/x-www-form-urlencoded"
      },
      redirect: "manual",
      body: json ? JSON.stringify(body) : new URLSearchParams(body)
    });
  }

  it("loads the default catalog into the management and cashier pages", async function () {
    const managementResponse = await fetch(base + "/cashier/products", {
      headers: { Cookie: env.adminCookie() }
    });
    assert.strictEqual(managementResponse.status, 200);
    const managementPage = await managementResponse.text();
    assert.match(managementPage, /Wasser/);
    assert.ok(managementPage.indexOf("🍺 Getränke") < managementPage.indexOf("🍴 Essen"));
    assert.ok(managementPage.indexOf("Wasser") < managementPage.indexOf("🍴 Essen"));
    assert.ok(managementPage.indexOf("Butterbrezel") > managementPage.indexOf("🍴 Essen"));
    assert.match(managementPage, /id="newProductSendToKitchen"/);
    assert.match(managementPage, /name="sendToKitchen"/);
    assert.match(managementPage, /<option value="yes"/);
    assert.match(managementPage, /<option value="no"/);

    const orderResponse = await fetch(base + "/cashier/order", {
      headers: { Cookie: env.adminCookie() }
    });
    assert.strictEqual(orderResponse.status, 200);
    const orderPage = await orderResponse.text();
    assert.match(orderPage, /Wasser/);
    assert.match(orderPage, /Grillfleischwecken/);
  });

  it("defaults kitchen routing to food and not drinks, including existing products", async function () {
    await env.Product.collection.insertOne({
      productId: "legacy-food",
      name: "Altes Essen",
      category: "food",
      price: 3,
      points: 0,
      active: true
    });

    await fetch(base + "/cashier/products", {
      headers: { Cookie: env.adminCookie() }
    });

    const food = await env.Product.findOne({ productId: "butterbrezel" }).lean();
    const drink = await env.Product.findOne({ productId: "wasser" }).lean();
    const legacyFood = await env.Product.findOne({ productId: "legacy-food" }).lean();
    assert.strictEqual(food.sendToKitchen, true);
    assert.strictEqual(drink.sendToKitchen, false);
    assert.strictEqual(legacyFood.sendToKitchen, true);
  });

  it("shows the live kitchen page only to cashiers and admins", async function () {
    const cashierResponse = await fetch(base + "/cashier/kitchen", {
      headers: { Cookie: env.adminCookie("cashier") }
    });
    assert.strictEqual(cashierResponse.status, 200);
    assert.match(await cashierResponse.text(), /Küchenbestellungen/);

    const unauthorizedResponse = await fetch(base + "/cashier/kitchen", {
      headers: { Cookie: env.adminCookie("TV") }
    });
    assert.strictEqual(unauthorizedResponse.status, 403);
  });

  it("renders the order number above the escaped team name on the kitchen display", function () {
    const page = fs.readFileSync(path.join(env.ROOT, "src", "views", "layouts", "kitchenPage.hbs"), "utf8");
    const script = page.slice(page.indexOf("    function escapeHtml"), page.indexOf("    async function loadOrders"));
    const ordersContainer = { innerHTML: "" };
    const context = {
      kitchenOrders: new Map([["id", {
        id: "id", orderNumber: 42, teamName: "<Team>", teamGroup: "A",
        createdAt: "2026-01-01T10:00:00Z", items: []
      }]]),
      ordersContainer,
      emptyState: { classList: { toggle() {} } },
      orderCount: {}
    };
    vm.runInNewContext(`${script}\nrenderOrders();`, context);
    assert.match(ordersContainer.innerHTML, /<h2[^>]*>Bestellung #42<\/h2>\s*<div[^>]*>&lt;Team&gt;/);
    assert.match(ordersContainer.innerHTML, /Gruppe A/);
  });

  it("shows the returned order number in the success message", async function () {
    const page = fs.readFileSync(path.join(env.ROOT, "src", "views", "layouts", "cashierPage.hbs"), "utf8");
    const modalScript = page.slice(page.indexOf("    function showSuccessModal"), page.indexOf("    function changeTeamAfterOrder"));
    const purchaseScript = page.slice(page.indexOf("    async function completePurchase()"), page.indexOf("</script>"));
    const elements = new Map();
    const context = {
      currentTeam: { id: "no_team", name: "Kein Team" },
      cart: [{ id: "wasser", quantity: 1 }],
      totalPrice: 1.5,
      document: { getElementById(id) {
        if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} } });
        return elements.get(id);
      } },
      fetch: async url => url === "/cashier/update-beer"
        ? { json: async () => ({ success: true, orderNumber: 42, total: 1.5, saleId: "sale-id" }) }
        : { ok: true, json: async () => ({ online: false }) },
      updateCartDisplay() {},
      alert(message) { throw new Error(message); },
      setInterval() { return 1; },
      clearInterval() {},
      console
    };
    await vm.runInNewContext(`let receiptState = null, receiptConnectionTimer = null;\n${modalScript}\n${purchaseScript}\ncompletePurchase();`, context);
    assert.strictEqual(elements.get("modalOrderNumber").textContent, "Bestellnummer: #42");
    assert.strictEqual(elements.get("modalTotal").textContent, "Gesamt: 1.50 €");
    assert.strictEqual(elements.get("printReceiptButton").hidden, true);
    assert.strictEqual(context.cart.length, 0);
  });

  it("only shows the receipt button when connected and reports queued printing", async function () {
    const page = fs.readFileSync(path.join(env.ROOT, "src", "views", "layouts", "cashierPage.hbs"), "utf8");
    const script = page.slice(page.indexOf("    function showSuccessModal"), page.indexOf("    function changeTeamAfterOrder"));
    const elements = new Map();
    let online = false;
    const calls = [];
    const context = {
      currentTeam: { name: "Team" },
      document: { getElementById(id) {
        if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} } });
        return elements.get(id);
      } },
      fetch: async (url, options) => {
        calls.push([url, options]);
        return url.endsWith("/connection")
          ? { ok: true, json: async () => ({ online }) }
          : { ok: true, json: async () => ({ status: "queued" }) };
      },
      setInterval() { return 1; },
      clearInterval() {},
      console
    };
    vm.runInNewContext(`let receiptState = null, receiptConnectionTimer = null;\n${script}`, context);
    context.showSuccessModal({ orderNumber: 12, total: 8, saleId: "sale-id" });
    await context.updateReceiptConnection(vm.runInNewContext("receiptState", context));
    assert.strictEqual(elements.get("printReceiptButton").hidden, true);
    online = true;
    await context.updateReceiptConnection(vm.runInNewContext("receiptState", context));
    assert.strictEqual(elements.get("printReceiptButton").hidden, false);
    await context.printReceipt();
    assert.ok(calls.some(([url, options]) => url === "/cashier/orders/sale-id/receipt" && options.method === "POST"));
    assert.strictEqual(elements.get("receiptStatus").textContent, "Druckauftrag wurde eingereiht.");
    context.hideSuccessModal();
  });

  it("aligns item names and prices across different amounts and underlines the total", async function () {
    const orderId = "receipt-alignment-test";
    const originalConnection = printerSocket.getPrinterConnection;
    try {
      await env.ProductSaleLog.insertMany([
        { orderId, orderNumber: 42, productId: "a", productName: "A & B", price: 9.99, quantity: 1 },
        { orderId, orderNumber: 42, productId: "b", productName: "Langes Produkt", price: 10, quantity: 1 },
        { orderId, orderNumber: 42, productId: "c", productName: "C", price: 100, quantity: 1 }
      ]);
      printerSocket.getPrinterConnection = async () => ({ online: true, ready: false });
      const response = await post(`/cashier/orders/${orderId}/receipt`, {}, true);
      assert.strictEqual(response.status, 201);
      const receipt = await ReceiptPrinterJob.findById((await response.json()).id).lean();
      assert.strictEqual(receipt.payload.blocks[0].type, "logo");
      assert.strictEqual(receipt.payload.blocks[0].id, "&#");
      const blocks = receipt.payload.blocks.filter(block => block.type === "text");
      assert.deepStrictEqual(blocks.map(block => block.text), [
        "Bestellung #42",
        "--------------------------------------",
        "1 x A & B        9.99 EUR",
        "1 x Langes Produkt       10.00 EUR",
        "1 x C      100.00 EUR",
        "--------------------------------------",
        "Gesamt: 119.99 EUR"
      ]);
      const itemBlocks = blocks.slice(2, 5);
      assert.ok(itemBlocks.every(block => block.align === "right"));
      assert.deepStrictEqual(itemBlocks.map(block => block.text.match(/ +\d+\.\d{2} EUR$/)[0].length), [16, 16, 16]);
      assert.strictEqual(blocks[6].align, "right");
      assert.strictEqual(blocks[6].underline, true);
    } finally {
      printerSocket.getPrinterConnection = originalConnection;
      await env.ProductSaleLog.deleteMany({ orderId });
      await ReceiptPrinterJob.deleteMany({});
    }
  });

  it("creates and updates products with category, price, points and active state", async function () {
    const createResponse = await post("/cashier/products", {
      name: "Hausgemachte Limo",
      category: "drinks",
      price: "4.25",
      points: "5",
      active: "on",
      sendToKitchen: "yes"
    }, true);
    assert.strictEqual(createResponse.status, 302, await createResponse.text());

    const created = await env.Product.findOne({ name: "Hausgemachte Limo" });
    assert.ok(created);
    assert.strictEqual(created.category, "drinks");
    assert.strictEqual(created.price, 4.25);
    assert.strictEqual(created.points, 5);
    assert.strictEqual(created.active, true);
    assert.strictEqual(created.sendToKitchen, true);

    const updateResponse = await post("/cashier/products", {
      productId: created.productId,
      name: "Limo",
      category: "food",
      price: "4.50",
      points: "0",
      sendToKitchen: "no"
    }, true);
    assert.strictEqual(updateResponse.status, 302);

    const updated = await env.Product.findOne({ productId: created.productId });
    assert.strictEqual(updated.name, "Limo");
    assert.strictEqual(updated.category, "food");
    assert.strictEqual(updated.price, 4.5);
    assert.strictEqual(updated.active, false);
    assert.strictEqual(updated.sendToKitchen, false);
  });

  it("uses database prices and points when recording a sale and rejects inactive products", async function () {
    await fetch(base + "/cashier/products", { headers: { Cookie: env.adminCookie() } });
    const product = await env.Product.findOne({ productId: "weizen" });
    const team = await env.Team.create({ name: "Testteam", group: "A" });

    const foodProduct = await env.Product.findOne({ productId: "butterbrezel" });
    const saleResponse = await post("/cashier/update-beer", {
      teamId: String(team._id),
      items: [
        { id: product.productId, quantity: 2, price: 0, points: 0 },
        { id: foodProduct.productId, quantity: 1, price: 100, points: 100 }
      ]
    }, true);
    assert.strictEqual(saleResponse.status, 200);
    const saleData = await saleResponse.json();
    assert.strictEqual(saleData.success, true);
    assert.strictEqual(saleData.orderNumber, 1);
    assert.strictEqual(saleData.total, 9);
    assert.ok(saleData.saleId);

    const sale = await env.ProductSales.findOne({ productId: product.productId });
    assert.strictEqual(sale.totalQuantitySold, 2);
    assert.strictEqual(sale.totalRevenue, 7);
    const saleLogs = await env.ProductSaleLog.find().lean();
    assert.strictEqual(saleLogs.length, 2);
    assert.ok(saleLogs.every(log => log.orderId === saleLogs[0].orderId));
    assert.ok(saleLogs.every(log => log.orderNumber === saleData.orderNumber));
    assert.ok(saleLogs.every(log => log.orderId === saleData.saleId && Number.isFinite(log.price)));

    const originalConnection = printerSocket.getPrinterConnection;
    try {
      printerSocket.getPrinterConnection = async () => ({ online: false, ready: false });
      assert.strictEqual((await post(`/cashier/orders/${saleData.saleId}/receipt`, {}, true)).status, 409);
      assert.strictEqual(await ReceiptPrinterJob.countDocuments(), 0);

      printerSocket.getPrinterConnection = async () => ({ online: true, ready: false });
      const connection = await fetch(base + "/cashier/receipt-printer/connection", {
        headers: { Cookie: env.adminCookie("cashier") }
      });
      assert.strictEqual((await connection.json()).online, true);
      const forbidden = await fetch(base + `/cashier/orders/${saleData.saleId}/receipt`, {
        method: "POST", headers: { Cookie: env.adminCookie("TV") }
      });
      assert.strictEqual(forbidden.status, 403);
      assert.strictEqual((await post("/cashier/orders/missing/receipt", {}, true)).status, 404);
      await env.Product.updateOne({ productId: product.productId }, { $set: { price: 99, name: "Geändert" } });
      const receiptResponse = await fetch(base + `/cashier/orders/${saleData.saleId}/receipt`, {
        method: "POST", headers: { Cookie: env.adminCookie("cashier") }
      });
      assert.strictEqual(receiptResponse.status, 201);
      const receipt = await ReceiptPrinterJob.findById((await receiptResponse.json()).id).lean();
      assert.strictEqual(receipt.status, "queued");
      const text = receipt.payload.blocks.filter(block => block.type === "text");
      assert.deepStrictEqual(text.map(block => block.text), ["Bestellung #1", "--------------------------------------", "2 x Weizen (0,5l)       7.00 EUR", "1 x Butterbrezel       2.00 EUR", "--------------------------------------", "Gesamt: 9.00 EUR"]);
      assert.deepStrictEqual(text.map(block => block.align), ["center", "right", "right", "right", "right", "right"]);
      assert.strictEqual(text[5].underline, true);
    } finally {
      printerSocket.getPrinterConnection = originalConnection;
      await env.Product.updateOne({ productId: product.productId }, { $set: { price: product.price, name: product.name } });
    }
    const updatedTeam = await env.Team.findById(team._id);
    assert.strictEqual(updatedTeam.drinksCount.points, 6);
    assert.strictEqual(updatedTeam.drinksCount.weizen, 2);

    const kitchenResponse = await fetch(base + "/cashier/kitchen/orders", {
      headers: { Cookie: env.adminCookie() }
    });
    const kitchenData = await kitchenResponse.json();
    assert.strictEqual(kitchenData.orders.length, 1);
    const [kitchenOrder] = kitchenData.orders;
    assert.strictEqual(kitchenOrder.orderNumber, saleData.orderNumber);
    assert.strictEqual(kitchenOrder.teamName, "Testteam");
    assert.ok(Number.isFinite(Date.parse(kitchenOrder.createdAt)));
    assert.deepStrictEqual(kitchenOrder.items, [{
      name: "Butterbrezel",
      category: "food",
      quantity: 1
    }]);

    const completeResponse = await post(`/cashier/kitchen/orders/${kitchenOrder.id}/complete`, {}, true);
    assert.strictEqual(completeResponse.status, 200);
    assert.strictEqual((await completeResponse.json()).success, true);
    const remainingOrders = await (await fetch(base + "/cashier/kitchen/orders", {
      headers: { Cookie: env.adminCookie() }
    })).json();
    assert.deepStrictEqual(remainingOrders.orders, []);

    const statisticsResponse = await fetch(base + "/cashier/statistics", {
      headers: { Cookie: env.adminCookie() }
    });
    assert.strictEqual(statisticsResponse.status, 200);
    const statisticsPage = await statisticsResponse.text();
    assert.match(statisticsPage, /<div class="stat-value">3<\/div>\s*<div class="stat-label">Verkaufte Produkte insgesamt/);
    assert.match(statisticsPage, /<div class="stat-value">1<\/div>\s*<div class="stat-label">Anzahl Bestellungen/);

    const secondSaleResponse = await post("/cashier/update-beer", {
      teamId: "no_team",
      items: [{ id: product.productId, quantity: 1 }]
    }, true);
    assert.strictEqual(secondSaleResponse.status, 200);
    const secondSaleData = await secondSaleResponse.json();
    assert.strictEqual(secondSaleData.orderNumber, 2);
    assert.strictEqual(secondSaleData.orderId, null);
    assert.ok(secondSaleData.saleId);
    const updatedStatisticsResponse = await fetch(base + "/cashier/statistics", {
      headers: { Cookie: env.adminCookie() }
    });
    assert.strictEqual(updatedStatisticsResponse.status, 200);
    const updatedStatisticsPage = await updatedStatisticsResponse.text();
    assert.match(updatedStatisticsPage, /<div class="stat-value">4<\/div>\s*<div class="stat-label">Verkaufte Produkte insgesamt/);
    assert.match(updatedStatisticsPage, /<div class="stat-value">2<\/div>\s*<div class="stat-label">Anzahl Bestellungen/);

    product.active = false;
    await product.save();
    const rejectedResponse = await post("/cashier/update-beer", {
      teamId: String(team._id),
      items: [{ id: product.productId, quantity: 1 }]
    }, true);
    assert.strictEqual(rejectedResponse.status, 400);

    const deleteResponse = await post(`/cashier/products/${product.productId}/delete`, {}, true);
    assert.strictEqual(deleteResponse.status, 302);
    const deletedProduct = await env.Product.findOne({ productId: product.productId });
    assert.strictEqual(deletedProduct.deleted, true);
    assert.strictEqual(deletedProduct.active, false);
    assert.strictEqual((await env.ProductSales.findOne({ productId: product.productId })).totalQuantitySold, 3);

    const managementResponse = await fetch(base + "/cashier/products", {
      headers: { Cookie: env.adminCookie() }
    });
    assert.doesNotMatch(await managementResponse.text(), /Weizen \(0,5l\)/);

    const orderResponse = await fetch(base + "/cashier/order", {
      headers: { Cookie: env.adminCookie() }
    });
    assert.doesNotMatch(await orderResponse.text(), /Weizen \(0,5l\)/);
  });

  it("allocates distinct order numbers for simultaneous sales and resets numbering with sales", async function () {
    const sale = () => post("/cashier/update-beer", {
      teamId: "no_team",
      items: [{ id: "wasser", quantity: 1 }]
    }, true);
    const responses = await Promise.all(Array.from({ length: 8 }, sale));
    assert.ok(responses.every(response => response.status === 200));
    const numbers = (await Promise.all(responses.map(response => response.json())))
      .map(data => data.orderNumber).sort((a, b) => a - b);
    assert.deepStrictEqual(numbers, [3, 4, 5, 6, 7, 8, 9, 10]);

    const kitchenSale = await post("/cashier/update-beer", {
      teamId: "no_team",
      items: [{ id: "butterbrezel", quantity: 1 }]
    }, true);
    assert.strictEqual(kitchenSale.status, 200);
    const kitchenSaleData = await kitchenSale.json();
    assert.strictEqual(kitchenSaleData.orderNumber, 11);

    const resetResponse = await post("/cashier/reset-products", {});
    assert.strictEqual(resetResponse.status, 302);
    const kitchenResponse = await fetch(base + "/cashier/kitchen/orders", {
      headers: { Cookie: env.adminCookie() }
    });
    const kitchenData = await kitchenResponse.json();
    assert.ok(kitchenData.orders.some(order =>
      order.id === kitchenSaleData.orderId && order.orderNumber === 11
    ));
    const nextResponse = await sale();
    assert.strictEqual(nextResponse.status, 200);
    assert.strictEqual((await nextResponse.json()).orderNumber, 1);
    const followingResponse = await sale();
    assert.strictEqual(followingResponse.status, 200);
    assert.strictEqual((await followingResponse.json()).orderNumber, 2);
    assert.strictEqual((await post(`/cashier/kitchen/orders/${kitchenSaleData.orderId}/complete`, {}, true)).status, 200);
  });
});
