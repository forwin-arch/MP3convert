const CURRENCY_EXPONENTS = new Map([
  ["USD", 2], ["CAD", 2], ["EUR", 2], ["GBP", 2], ["AUD", 2], ["SGD", 2], ["CHF", 2],
  ["JPY", 0], ["KRW", 0]
]);

function parseCoinPackages(value) {
  if (!value) return [];
  let packages;
  try {
    packages = JSON.parse(value);
  } catch (error) {
    throw new Error("PAYPAL_COIN_PACKAGES must contain a valid JSON array.");
  }
  if (!Array.isArray(packages)) throw new Error("PAYPAL_COIN_PACKAGES must be a JSON array.");
  if (packages.length > 8) throw new Error("At most 8 PayPal coin packages may be configured.");
  const seenIds = new Set();
  return packages.map((item) => {
    if (!item || typeof item.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(item.id)
        || seenIds.has(item.id)
        || typeof item.label !== "string" || item.label.trim().length < 1 || item.label.length > 60
        || !Number.isSafeInteger(item.amountMinor) || item.amountMinor <= 0
        || !Number.isSafeInteger(item.coins) || item.coins <= 0) {
      throw new Error("PayPal coin packages need unique IDs, labels, positive minor-unit amounts, and coin quantities.");
    }
    seenIds.add(item.id);
    return {
      id: item.id,
      label: item.label.trim(),
      amountMinor: item.amountMinor,
      coins: item.coins
    };
  });
}

function parsePayPalConfig(environment = process.env) {
  const mode = environment.PAYPAL_MODE === "sandbox" || environment.PAYPAL_MODE === "live"
    ? environment.PAYPAL_MODE
    : null;
  const currency = typeof environment.PAYPAL_CURRENCY === "string"
    ? environment.PAYPAL_CURRENCY.trim().toUpperCase()
    : "";
  const currencyExponent = CURRENCY_EXPONENTS.get(currency);
  const packages = parseCoinPackages(environment.PAYPAL_COIN_PACKAGES);
  const clientId = typeof environment.PAYPAL_CLIENT_ID === "string" ? environment.PAYPAL_CLIENT_ID.trim() : "";
  return {
    enabled: Boolean(mode && currencyExponent !== undefined && packages.length && clientId),
    mode,
    currency,
    currencyExponent,
    clientId,
    packages
  };
}

function formatPayPalAmount(amountMinor, currency, exponent = CURRENCY_EXPONENTS.get(currency)) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !Number.isInteger(exponent) || exponent < 0 || exponent > 3) {
    throw new Error("PayPal amount or currency precision is invalid.");
  }
  const divisor = 10 ** exponent;
  return exponent ? (amountMinor / divisor).toFixed(exponent) : String(amountMinor);
}

function getApiBaseUrl(mode) {
  if (mode === "sandbox") return "https://api-m.sandbox.paypal.com";
  if (mode === "live") return "https://api-m.paypal.com";
  throw new Error("PayPal mode is not configured.");
}

async function getAccessToken({ config, clientSecret, fetchImpl = fetch }) {
  if (!config.enabled || !clientSecret) throw new Error("PayPal credentials or package settings are not configured.");
  let response;
  try {
    response = await fetchImpl(`${getApiBaseUrl(config.mode)}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: "grant_type=client_credentials"
    });
  } catch (error) {
    throw new Error("PayPal authentication request failed.");
  }
  if (!response.ok) throw new Error(`PayPal authentication failed (HTTP ${response.status}).`);
  const payload = await response.json();
  if (typeof payload.access_token !== "string" || !payload.access_token) {
    throw new Error("PayPal did not return an access token.");
  }
  return payload.access_token;
}

async function callPayPalApi({ config, accessToken, path, method = "GET", body, requestId, fetchImpl = fetch }) {
  let response;
  try {
    response = await fetchImpl(`${getApiBaseUrl(config.mode)}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...(requestId ? { "PayPal-Request-Id": requestId } : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  } catch (error) {
    throw new Error("PayPal request failed.");
  }
  if (!response.ok) throw new Error(`PayPal request failed (HTTP ${response.status}).`);
  return response.json();
}

async function createPayPalOrder({
  config,
  clientSecret,
  uid,
  requestId,
  product,
  fetchImpl = fetch
}) {
  if (!config.enabled || !product || !config.packages.some((item) => item.id === product.id)) {
    throw new Error("PayPal payment product is not available.");
  }
  if (!isUuid(requestId)) {
    throw new Error("PayPal order request ID is invalid.");
  }
  const accessToken = await getAccessToken({ config, clientSecret, fetchImpl });
  const body = {
    intent: "CAPTURE",
    purchase_units: [{
      reference_id: product.id,
      custom_id: uid,
      description: product.label,
      amount: {
        currency_code: config.currency,
        value: formatPayPalAmount(product.amountMinor, config.currency, config.currencyExponent)
      }
    }]
  };
  const payload = await callPayPalApi({
    config,
    accessToken,
    path: "/v2/checkout/orders",
    method: "POST",
    body,
    requestId,
    fetchImpl
  });
  if (typeof payload.id !== "string" || payload.status !== "CREATED") {
    throw new Error("PayPal did not create an order that can be approved.");
  }
  return {
    id: payload.id,
    status: payload.status,
    approveUrl: payload.links?.find((link) => link.rel === "approve")?.href || null
  };
}

function parsePayPalMoney(value, config) {
  if (!value || value.currency_code !== config.currency || typeof value.value !== "string") return null;
  const multiplier = 10 ** config.currencyExponent;
  const match = value.value.match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const fraction = match[2] || "";
  if (fraction.length > config.currencyExponent && /[1-9]/.test(fraction.slice(config.currencyExponent))) return null;
  const minorFraction = config.currencyExponent
    ? Number(fraction.slice(0, config.currencyExponent).padEnd(config.currencyExponent, "0") || "0")
    : 0;
  const amount = Number(match[1]) * multiplier + minorFraction;
  return Number.isSafeInteger(amount) ? amount : null;
}

function isUuid(value) {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function capturePayPalOrder({ config, clientSecret, orderId, requestId, expectedAmountMinor, fetchImpl = fetch }) {
  if (!config.enabled || typeof orderId !== "string" || !/^[A-Z0-9-]{8,40}$/.test(orderId)) {
    throw new Error("PayPal order is invalid.");
  }
  if (!isUuid(requestId)) throw new Error("PayPal capture request ID is invalid.");
  const accessToken = await getAccessToken({ config, clientSecret, fetchImpl });
  const payload = await callPayPalApi({
    config,
    accessToken,
    path: `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`,
    method: "POST",
    body: {},
    requestId,
    fetchImpl
  });
  const capture = payload.purchase_units?.[0]?.payments?.captures?.[0];
  if (payload.status !== "COMPLETED" || !capture || capture.status !== "COMPLETED") {
    throw new Error("PayPal payment capture is not completed.");
  }
  const amountMinor = parsePayPalMoney(capture.amount, config);
  if (amountMinor === null || (expectedAmountMinor !== undefined && amountMinor !== expectedAmountMinor)) {
    throw new Error("PayPal captured amount does not match the configured product.");
  }
  return {
    orderId: payload.id,
    captureId: capture.id,
    status: capture.status,
    amountMinor,
    currency: config.currency
  };
}

async function verifyPayPalWebhook({ config, clientSecret, webhookId, headers, event, fetchImpl = fetch }) {
  const requiredHeaders = {
    auth_algo: headers["paypal-auth-algo"],
    cert_url: headers["paypal-cert-url"],
    transmission_id: headers["paypal-transmission-id"],
    transmission_sig: headers["paypal-transmission-sig"],
    transmission_time: headers["paypal-transmission-time"]
  };
  if (Object.values(requiredHeaders).some((value) => typeof value !== "string" || !value)
      || typeof webhookId !== "string" || !webhookId) return false;
  const accessToken = await getAccessToken({ config, clientSecret, fetchImpl });
  const payload = await callPayPalApi({
    config,
    accessToken,
    path: "/v1/notifications/verify-webhook-signature",
    method: "POST",
    body: { ...requiredHeaders, webhook_id: webhookId, webhook_event: event },
    fetchImpl
  });
  return payload.verification_status === "SUCCESS";
}

module.exports = {
  parsePayPalConfig,
  formatPayPalAmount,
  createPayPalOrder,
  capturePayPalOrder,
  verifyPayPalWebhook,
  parsePayPalMoney
};