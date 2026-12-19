const { randomUUID } = require("node:crypto");

const INITIAL_COIN_GRANT = 100;
const MAX_JOB_AUDIO_SECONDS = 4 * 60 * 60;
const QUOTE_LIFETIME_MS = 15 * 60 * 1000;
const SUPPORTED_USAGE_UNITS = new Set(["tokens", "characters", "audio_seconds", "unreported"]);
const SUPPORTED_PROVIDERS = new Set(["gemini", "openai", "deepl", "anthropic"]);
const SUPPORTED_STAGES = new Set(["speech", "translation"]);

function serviceError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function getCoinRate(value = process.env.SUBLY_COINS_PER_MINUTE) {
  if (value === undefined || value === "") {
    throw new Error("SUBLY_COINS_PER_MINUTE must be configured before creating charge quotes.");
  }
  const rate = Number(value);
  if (!Number.isSafeInteger(rate) || rate <= 0 || rate > 10000) {
    throw new Error("SUBLY_COINS_PER_MINUTE must be an integer from 1 to 10000.");
  }
  return rate;
}

function calculateCreditCost(audioSeconds, coinsPerMinute = getCoinRate()) {
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0 || audioSeconds > MAX_JOB_AUDIO_SECONDS) {
    throw new Error(`Audio duration must be greater than 0 and no more than ${MAX_JOB_AUDIO_SECONDS} seconds.`);
  }
  if (!Number.isSafeInteger(coinsPerMinute) || coinsPerMinute <= 0 || coinsPerMinute > 10000) {
    throw new Error("Coin rate must be a positive integer no greater than 10000.");
  }
  return Math.ceil(audioSeconds / 60) * coinsPerMinute;
}

function sanitizeRawUsage(value, depth = 0) {
  if (depth > 2 || !value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    const values = value.filter((item) => typeof item === "number" && Number.isFinite(item));
    return values.length ? values : undefined;
  }
  const sanitized = {};
  for (const [key, item] of Object.entries(value)) {
    if (/key|text|content|response|audio|subtitle/i.test(key)) continue;
    if (typeof item === "number" && Number.isFinite(item)) sanitized[key] = item;
    else if (item && typeof item === "object") {
      const nested = sanitizeRawUsage(item, depth + 1);
      if (nested !== undefined) sanitized[key] = nested;
    }
  }
  return Object.keys(sanitized).length ? sanitized : undefined;
}

function normalizeProviderUsage(usage) {
  const provider = typeof usage?.provider === "string" && SUPPORTED_PROVIDERS.has(usage.provider)
    ? usage.provider
    : null;
  const unit = typeof usage?.unit === "string" && SUPPORTED_USAGE_UNITS.has(usage.unit)
    ? usage.unit
    : "unreported";
  const normalized = {
    provider,
    model: typeof usage?.model === "string" ? usage.model.slice(0, 100) : null,
    unit,
    input: Number.isFinite(usage?.input) ? usage.input : null,
    output: Number.isFinite(usage?.output) ? usage.output : null,
    total: Number.isFinite(usage?.total) ? usage.total : null
  };
  const raw = sanitizeRawUsage(usage?.raw);
  if (raw !== undefined) normalized.raw = raw;
  return normalized;
}

function createUsageRequestId(uid, jobId, stage, provider, segmentIndex, attempt = 0) {
  if (!SUPPORTED_STAGES.has(stage) || !SUPPORTED_PROVIDERS.has(provider)
      || !Number.isSafeInteger(segmentIndex) || segmentIndex < 0
      || !Number.isSafeInteger(attempt) || attempt < 0) {
    throw new Error("Provider usage identity is invalid.");
  }
  return `${uid}_${jobId}_${stage}_${provider}_${segmentIndex}_${attempt}`;
}

async function recordProviderUsageOnce({ db, uid, jobId, segmentIndex, stage, usage, fieldValue }) {
  const normalizedUsage = normalizeProviderUsage(usage);
  if (!normalizedUsage.provider) throw new Error("Provider usage metadata is invalid.");
  const requestId = createUsageRequestId(uid, jobId, stage, normalizedUsage.provider, segmentIndex);
  const usageRef = db.collection("providerUsage").doc(requestId);
  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(usageRef);
    if (existing.exists) return false;
    transaction.create(usageRef, {
      uid,
      jobId,
      segmentIndex,
      stage,
      ...normalizedUsage,
      createdAt: fieldValue.serverTimestamp()
    });
    return true;
  });
}

function timestampToMillis(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return Number.NaN;
}

function readSafeBalance(userData) {
  const balance = userData && userData.balance;
  if (!Number.isSafeInteger(balance) || balance < 0) throw serviceError("internal", "Account balance is invalid.");
  return balance;
}

async function ensureUserAccount({ db, uid, fieldValue }) {
  const userRef = db.collection("users").doc(uid);
  return db.runTransaction(async (transaction) => {
    const userSnapshot = await transaction.get(userRef);
    const data = userSnapshot.exists ? userSnapshot.data() : {};
    const existingBalance = Number.isSafeInteger(data.balance) && data.balance >= 0 ? data.balance : 0;
    if (data.starterCoinsGranted) return { balance: readSafeBalance(data), starterCoinsGranted: true };
    const balance = existingBalance + INITIAL_COIN_GRANT;
    const update = {
      balance,
      starterCoinsGranted: true,
      starterCoinsGrantedAt: fieldValue.serverTimestamp(),
      updatedAt: fieldValue.serverTimestamp()
    };
    if (userSnapshot.exists) transaction.update(userRef, update);
    else transaction.create(userRef, update);
    return { balance, starterCoinsGranted: true };
  });
}

function quoteResult(quoteId, quoteData, reused) {
  return {
    quoteId,
    jobId: quoteData.jobId,
    processedAudioSeconds: quoteData.processedAudioSeconds,
    coinsPerMinute: quoteData.coinsPerMinute,
    coinAmount: quoteData.coinAmount,
    expiresAt: new Date(timestampToMillis(quoteData.expiresAt)).toISOString(),
    reused
  };
}

async function createJobChargeQuote({ db, uid, jobId, now = Date.now(), coinsPerMinute = getCoinRate(), fieldValue }) {
  const userRef = db.collection("users").doc(uid);
  const jobRef = userRef.collection("jobs").doc(jobId);
  const quoteId = `quote_${randomUUID()}`;
  const quoteRef = userRef.collection("jobQuotes").doc(quoteId);
  const segmentsQuery = jobRef.collection("segments");
  return db.runTransaction(async (transaction) => {
    const [userSnapshot, jobSnapshot, quoteSnapshot, segmentsSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(jobRef),
      transaction.get(quoteRef),
      transaction.get(segmentsQuery)
    ]);
    if (!userSnapshot.exists || !userSnapshot.get("starterCoinsGranted")) {
      throw serviceError("failed-precondition", "Account has not received its starter coins.");
    }
    if (!jobSnapshot.exists || jobSnapshot.get("status") !== "completed") {
      throw serviceError("failed-precondition", "Job must be completed before creating a quote.");
    }
    if (jobSnapshot.get("chargeStatus") === "charged") {
      throw serviceError("already-exists", "Job charge has already been confirmed.");
    }
    if (quoteSnapshot.exists) throw serviceError("already-exists", "Quote identifier collision.");
    const previousQuoteId = jobSnapshot.get("activeQuoteId");
    const previousQuoteRef = typeof previousQuoteId === "string"
      ? userRef.collection("jobQuotes").doc(previousQuoteId)
      : null;
    const previousQuoteSnapshot = previousQuoteRef ? await transaction.get(previousQuoteRef) : null;

    const expectedSegmentCount = jobSnapshot.get("expectedSegmentCount");
    const segments = segmentsSnapshot.docs.map((document) => document.data());
    if (!Number.isSafeInteger(expectedSegmentCount) || expectedSegmentCount < 1
        || segments.length !== expectedSegmentCount
        || segments.some((segment) => segment.speechStatus !== "completed"
          || !["completed", "skipped"].includes(segment.translationStatus)
          || !Number.isFinite(segment.audioDurationSeconds) || segment.audioDurationSeconds <= 0)) {
      throw serviceError("failed-precondition", "Every audio segment must finish before creating a quote.");
    }
    const indexes = new Set(segments.map((segment) => segment.segmentIndex));
    if (indexes.size !== expectedSegmentCount
        || Array.from({ length: expectedSegmentCount }, (_, index) => index).some((index) => !indexes.has(index))) {
      throw serviceError("failed-precondition", "Job audio segments are incomplete.");
    }
    const processedAudioSeconds = segments.reduce((total, segment) => total + segment.audioDurationSeconds, 0);
    const coinAmount = calculateCreditCost(processedAudioSeconds, coinsPerMinute);
    const expiresAt = new Date(now + QUOTE_LIFETIME_MS);
    const quoteData = {
      jobId,
      status: "pending",
      processedAudioSeconds,
      coinsPerMinute,
      coinAmount,
      expiresAt,
      expireAt: new Date(now + 30 * 24 * 60 * 60 * 1000),
      createdAt: fieldValue.serverTimestamp(),
      updatedAt: fieldValue.serverTimestamp()
    };
    transaction.create(quoteRef, quoteData);
    transaction.update(jobRef, {
      activeQuoteId: quoteId,
      chargeStatus: "quoted",
      updatedAt: fieldValue.serverTimestamp()
    });
    if (previousQuoteRef && previousQuoteSnapshot?.exists && previousQuoteSnapshot.get("status") === "pending") {
      transaction.update(previousQuoteRef, { status: "cancelled", updatedAt: fieldValue.serverTimestamp() });
    }
    return quoteResult(quoteId, { ...quoteData, expiresAt }, false);
  });
}

async function confirmJobCharge({ db, uid, jobId, quoteId, now = Date.now(), fieldValue }) {
  const userRef = db.collection("users").doc(uid);
  const jobRef = userRef.collection("jobs").doc(jobId);
  const quoteRef = userRef.collection("jobQuotes").doc(quoteId);
  const ledgerRef = userRef.collection("creditLedger").doc(`charge_${quoteId}`);
  return db.runTransaction(async (transaction) => {
    const [userSnapshot, jobSnapshot, quoteSnapshot, ledgerSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(jobRef),
      transaction.get(quoteRef),
      transaction.get(ledgerRef)
    ]);
    if (!userSnapshot.exists || !jobSnapshot.exists || !quoteSnapshot.exists) {
      throw serviceError("not-found", "Charge quote was not found for this account.");
    }
    const user = userSnapshot.data();
    const quote = quoteSnapshot.data();
    const job = jobSnapshot.data();
    if (ledgerSnapshot.exists) {
      return {
        charged: true,
        duplicate: true,
        coinAmount: ledgerSnapshot.get("coinAmount"),
        balance: readSafeBalance(user)
      };
    }
    if (quote.jobId !== jobId || quote.status !== "pending" || job.status !== "completed"
        || job.activeQuoteId !== quoteId) {
      throw serviceError("failed-precondition", "Charge quote is no longer active.");
    }
    if (timestampToMillis(quote.expiresAt) <= now) {
      throw serviceError("deadline-exceeded", "Charge quote has expired. Request a new quote.");
    }
    const balance = readSafeBalance(user);
    const coinAmount = quote.coinAmount;
    if (!Number.isSafeInteger(coinAmount) || coinAmount <= 0) {
      throw serviceError("internal", "Charge quote amount is invalid.");
    }
    if (balance < coinAmount) {
      throw serviceError("resource-exhausted", "Not enough coins to confirm this job.");
    }
    const newBalance = balance - coinAmount;
    const confirmedAt = fieldValue.serverTimestamp();
    transaction.update(userRef, { balance: newBalance, updatedAt: confirmedAt });
    transaction.update(quoteRef, { status: "confirmed", confirmedAt, updatedAt: confirmedAt });
    transaction.update(jobRef, { chargeStatus: "charged", chargedAt: confirmedAt, updatedAt: confirmedAt });
    transaction.create(ledgerRef, {
      type: "usage",
      uid,
      jobId,
      quoteId,
      idempotencyKey: quoteId,
      coinAmount,
      delta: -coinAmount,
      balanceAfter: newBalance,
      processedAudioSeconds: quote.processedAudioSeconds,
      createdAt: confirmedAt
    });
    return { charged: true, duplicate: false, coinAmount, balance: newBalance };
  });
}

module.exports = {
  INITIAL_COIN_GRANT,
  MAX_JOB_AUDIO_SECONDS,
  QUOTE_LIFETIME_MS,
  getCoinRate,
  calculateCreditCost,
  normalizeProviderUsage,
  createUsageRequestId,
  recordProviderUsageOnce,
  ensureUserAccount,
  createJobChargeQuote,
  confirmJobCharge
};