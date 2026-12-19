const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parsePayPalConfig,
  parsePayPalMoney,
  createPayPalOrder,
  capturePayPalOrder,
  verifyPayPalWebhook
} = require("../src/paypal-service");

const baseEnvironment = {
  PAYPAL_MODE: "sandbox",
  PAYPAL_CURRENCY: "USD",
  PAYPAL_CLIENT_ID: "public-client-id",
  PAYPAL_COIN_PACKAGES: JSON.stringify([{ id: "bundle-100", label: "100 coins", amountMinor: 599, coins: 100 }])
};

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("payment configuration fails closed and currency precision is validated", () => {
  assert.equal(parsePayPalConfig({}).enabled, false);
  const config = parsePayPalConfig(baseEnvironment);
  assert.equal(config.enabled, true);
  assert.equal(parsePayPalMoney({ currency_code: "USD", value: "19.99" }, config), 1999);
  assert.equal(parsePayPalMoney({ currency_code: "USD", value: "19.999" }, config), null);
});

test("creates a PayPal order from a server-configured product and idempotency key", async () => {
  const config = parsePayPalConfig(baseEnvironment);
  const requests = [];
  const order = await createPayPalOrder({
    config,
    clientSecret: "server-secret",
    uid: "firebase-user",
    requestId: "3346d2ee-93ee-4ed8-bd2c-67078b0d7b1a",
    product: config.packages[0],
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith("/v1/oauth2/token")) return response({ access_token: "server-access-token" });
      return response({ id: "PAYPAL-ORDER", status: "CREATED" });
    }
  });
  assert.equal(order.id, "PAYPAL-ORDER");
  const createRequest = requests.find((request) => request.url.endsWith("/v2/checkout/orders"));
  const body = JSON.parse(createRequest.options.body);
  assert.equal(body.purchase_units[0].custom_id, "firebase-user");
  assert.deepEqual(body.purchase_units[0].amount, { currency_code: "USD", value: "5.99" });
  assert.equal("payment_source" in body, false);
  assert.equal(createRequest.options.headers["PayPal-Request-Id"], "3346d2ee-93ee-4ed8-bd2c-67078b0d7b1a");
  assert.equal(JSON.stringify(order).includes("server-secret"), false);
});

test("captures a payment only when PayPal reports completed amount and currency", async () => {
  const config = parsePayPalConfig(baseEnvironment);
  const result = await capturePayPalOrder({
    config,
    clientSecret: "server-secret",
    orderId: "PAYPAL-ORDER",
    requestId: "2346d2ee-93ee-4ed8-bd2c-67078b0d7b1a",
    fetchImpl: async (url) => url.endsWith("/v1/oauth2/token")
      ? response({ access_token: "server-access-token" })
      : response({
        id: "PAYPAL-ORDER",
        status: "COMPLETED",
        purchase_units: [{ payments: { captures: [{
          id: "CAPTURE-1",
          status: "COMPLETED",
          amount: { currency_code: "USD", value: "5.99" }
        }] } }]
      })
  });
  assert.equal(result.captureId, "CAPTURE-1");
  assert.equal(result.status, "COMPLETED");
  assert.equal(result.amountMinor, 599);
  await assert.rejects(capturePayPalOrder({
    config,
    clientSecret: "server-secret",
    orderId: "PAYPAL-ORDER",
    requestId: "2446d2ee-93ee-4ed8-bd2c-67078b0d7b1a",
    expectedAmountMinor: 699,
    fetchImpl: async (url) => url.endsWith("/v1/oauth2/token")
      ? response({ access_token: "server-access-token" })
      : response({
        id: "PAYPAL-ORDER",
        status: "COMPLETED",
        purchase_units: [{ payments: { captures: [{
          id: "CAPTURE-2",
          status: "COMPLETED",
          amount: { currency_code: "USD", value: "5.99" }
        }] } }]
      })
  }), /amount does not match/i);
});

test("validates PayPal webhook signatures through the official verification endpoint", async () => {
  const config = parsePayPalConfig(baseEnvironment);
  const result = await verifyPayPalWebhook({
    config,
    clientSecret: "server-secret",
    webhookId: "configured-webhook-id",
    headers: {
      "paypal-auth-algo": "SHA256withRSA",
      "paypal-cert-url": "https://api-m.sandbox.paypal.com/cert",
      "paypal-transmission-id": "transmission-id",
      "paypal-transmission-sig": "signature",
      "paypal-transmission-time": "2026-12-19T00:00:00Z"
    },
    event: { id: "EVENT-1", event_type: "PAYMENT.CAPTURE.COMPLETED" },
    fetchImpl: async (url, options) => {
      if (url.endsWith("/v1/oauth2/token")) return response({ access_token: "server-access-token" });
      assert.match(url, /verify-webhook-signature$/);
      assert.equal(JSON.parse(options.body).webhook_id, "configured-webhook-id");
      return response({ verification_status: "SUCCESS" });
    }
  });
  assert.equal(result, true);
});